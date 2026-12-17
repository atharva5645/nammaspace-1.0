"""Phone video -> walkable NammaSpace scene, in one command.

Steps (each one is skipped if its output already exists, so a failed run can be resumed):

  1. frames  - pick sharp frames spaced by camera movement so neighbours overlap
               (frame_select.py, OpenCV, no ffmpeg needed)
  2. colmap  - estimate camera positions (COLMAP feature extraction, matching, mapping, undistortion)
  3. train   - train the Gaussian splat with gsplat (needs an NVIDIA GPU with CUDA)
  2b. dense  - only with --hybrid: photogrammetry depth maps + mesh (COLMAP dense, GPU)
  4. export  - with --hybrid, carve away blobs floating in front of measured surfaces
               (tools/carve_splat.py); then remove smoke/floaters (tools/clean_splat.py),
               compress to .sog plus LOD streaming files (splat-transform)
  5. publish - stand the scene upright, build its walkable map (tools/auto_scene.py), copy it
               into frontend/namma-space/public/scenes/<name>/ and add it to the viewer's scene list

Usage:
  python pipeline/video_to_scene.py --check
  python pipeline/video_to_scene.py --video room.mp4 --name my-room --preset draft
  python pipeline/video_to_scene.py --video room.mp4 --name my-room --preset final --gsplat-root external/gsplat

Presets:
  draft  - half resolution, 7k steps, 600k splats. Fits a 4 GB laptop GPU; good for checking a capture.
  final  - full resolution, 30k steps, 1.5M splats. Needs ~16-24 GB VRAM (use a cloud GPU).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
PUBLIC_DIR = REPO_ROOT / "frontend" / "namma-space" / "public"
SPLAT_TRANSFORM = "@playcanvas/splat-transform@3.10.1"

PRESETS = {
    # packed rasterization trades a little speed for less GPU memory (needed on 4 GB cards)
    "draft": {"data_factor": 2, "steps": 7000, "cap_max": 600_000, "packed": True},
    "final": {"data_factor": 1, "steps": 30000, "cap_max": 1_500_000, "packed": False},
}


def default_colmap() -> str:
    """COLMAP on PATH, else the copy unpacked under tools/colmap-*/ by the setup steps."""
    if shutil.which("colmap"):
        return "colmap"
    for candidate in sorted(REPO_ROOT.glob("tools/colmap-*/**/colmap.exe"), reverse=True):
        return str(candidate)
    return "colmap"


def training_python() -> str:
    """The repo's .venv Python (where torch+gsplat are installed), else the current one."""
    venv = REPO_ROOT / ".venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    return str(venv) if venv.exists() else sys.executable


# --------------------------------------------------------------------------- helpers

def log(msg: str) -> None:
    print(f"[video_to_scene] {msg}", flush=True)


def run(cmd: list[str], cwd: Path | None = None, check: bool = True) -> int:
    log("$ " + " ".join(str(c) for c in cmd))
    started = time.time()
    result = subprocess.run([str(c) for c in cmd], cwd=cwd)
    if result.returncode != 0:
        if check:
            sys.exit(f"Command failed (exit {result.returncode}): {cmd[0]}")
        return result.returncode
    log(f"  done in {time.time() - started:.0f}s")
    return 0


def run_colmap_threaded(cmd: list[str], gpu_flag: str, use_gpu: bool, threads_flag: str, threads: int) -> None:
    """Runs a COLMAP step, retrying with fewer threads if it crashes.

    The COLMAP 4.2.1 Windows build crashes intermittently (0xC0000409) when several
    threads run at once. Feature extraction and matching store finished work in the
    database and skip it on the next run, so a retry continues where the crash happened.
    """
    if use_gpu:
        if run(cmd + [gpu_flag, "1"], check=False) == 0:
            return
        log("  COLMAP failed on the GPU; continuing on the CPU (slower)")
    while True:
        if run(cmd + [gpu_flag, "0", threads_flag, str(threads)], check=False) == 0:
            return
        if threads == 1:
            sys.exit(f"COLMAP {cmd[1]} kept crashing even on a single thread.")
        threads = max(1, threads // 2)
        log(f"  COLMAP crashed; resuming with {threads} thread(s)")


def npx() -> str:
    return "npx.cmd" if sys.platform == "win32" else "npx"


def count_registered_images(model_dir: Path) -> int:
    """Number of images COLMAP placed in a sparse model (first 8 bytes of images.bin)."""
    images_bin = model_dir / "images.bin"
    if images_bin.exists():
        with images_bin.open("rb") as f:
            return struct.unpack("<Q", f.read(8))[0]
    images_txt = model_dir / "images.txt"
    if images_txt.exists():
        # Two lines per image; the second (2D points) can be empty, so count only the
        # first lines, which start with the numeric IMAGE_ID followed by 9 more fields.
        lines = [l for l in images_txt.read_text().splitlines() if l and not l.startswith("#")]
        return sum(1 for l in lines if len(l.split()) == 10)
    return 0


# --------------------------------------------------------------------------- tool check

def check_tools(colmap: str, gsplat_root: Path | None) -> bool:
    ok = True

    def report(name: str, good: bool, detail: str, fix: str = "") -> None:
        nonlocal ok
        ok = ok and good
        print(f"  [{'OK ' if good else 'MISSING'}] {name:<14} {detail}")
        if not good and fix:
            print(f"                     fix: {fix}")

    print("Tool check")
    try:
        import cv2  # noqa: F401
        report("opencv", True, "frame extraction")
    except ImportError:
        report("opencv", False, "frame extraction", "pip install opencv-python numpy")

    colmap_path = shutil.which(colmap) or (colmap if Path(colmap).exists() else None)
    report("colmap", bool(colmap_path), colmap_path or "camera pose estimation",
           "download COLMAP 4.x (CUDA build) from https://github.com/colmap/colmap/releases "
           "and pass --colmap <path-to-colmap.exe> or add it to PATH")

    # Training libraries are checked inside the training interpreter (usually .venv)
    py = training_python()
    probe = (
        "import torch, gsplat\n"
        "c = torch.cuda.is_available()\n"
        "d = torch.cuda.get_device_properties(0) if c else None\n"
        "print(torch.__version__, gsplat.__version__, c, d.name if d else '', round(d.total_memory / 2**30, 1) if d else 0)\n"
    )
    setup_hint = "see tools/requirements-gsplat-windows.txt for the install commands"
    result = subprocess.run([py, "-c", probe], capture_output=True, text=True)
    if result.returncode == 0:
        torch_v, gsplat_v, cuda, *gpu = result.stdout.strip().split(" ")
        report("pytorch+cuda", cuda == "True", f"torch {torch_v}, CUDA {cuda}, {' '.join(gpu)} GB ({py})", setup_hint)
        report("gsplat", True, f"gsplat {gsplat_v}")
    else:
        report("pytorch+gsplat", False, f"not importable in {py}", setup_hint)

    result = subprocess.run([py, "-c", "import fused_ssim, pycolmap, viser, nerfview, tyro"], capture_output=True)
    report("trainer deps", result.returncode == 0, "fused_ssim, pycolmap, viser, nerfview, tyro", setup_hint)
    if sys.platform == "win32" and result.returncode == 0:
        probe = ("import inspect, pycolmap.scene_manager as m; "
                 "print(\"struct.unpack('L',\" not in inspect.getsource(m))")
        patched = subprocess.run([py, "-c", probe], capture_output=True, text=True).stdout.strip() == "True"
        report("pycolmap fix", patched, "reads COLMAP .bin files on Windows",
               f"{py} tools/patch_pycolmap_windows.py")

    trainer = gsplat_root / "examples" / "simple_trainer.py" if gsplat_root else None
    report("gsplat repo", bool(trainer and trainer.exists()),
           str(trainer) if trainer else "examples/simple_trainer.py",
           "git clone --depth 1 --branch v1.5.3 https://github.com/nerfstudio-project/gsplat external/gsplat")

    report("node/npx", bool(shutil.which(npx())), "splat-transform (compression + LOD)",
           "install Node.js 20+ from https://nodejs.org")
    return ok


# --------------------------------------------------------------------------- step 1: frames

def extract_frames(video: Path, out_dir: Path, fps: float, max_frames: int,
                   min_sharpness: float, max_width: int) -> int:
    import cv2

    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        sys.exit(f"Could not open video: {video}")
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration = total / src_fps if total else 0
    # Never ask for more frames than max_frames over the whole video
    if duration:
        fps = min(fps, max_frames / duration)
    window = max(1, round(src_fps / fps))
    log(f"video: {total} frames @ {src_fps:.1f} fps ({duration:.0f}s); keeping the sharpest of every {window} frames")

    out_dir.mkdir(parents=True, exist_ok=True)
    kept = rejected = 0
    best = None  # (sharpness, frame)
    index = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        small = frame
        if frame.shape[1] > 960:
            scale = 960 / frame.shape[1]
            small = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        sharpness = cv2.Laplacian(gray, cv2.CV_64F).var()
        if best is None or sharpness > best[0]:
            best = (sharpness, frame)
        index += 1
        if index % window == 0 and best is not None:
            if best[0] >= min_sharpness and 15 < gray.mean() < 240:
                img = best[1]
                if img.shape[1] > max_width:
                    scale = max_width / img.shape[1]
                    img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
                cv2.imwrite(str(out_dir / f"frame_{kept:05d}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 95])
                kept += 1
            else:
                rejected += 1
            best = None
    cap.release()
    log(f"kept {kept} frames, rejected {rejected} as blurry/too dark")
    if kept < 50:
        log("WARNING: fewer than 50 usable frames. Recapture more slowly, with better light, for good results.")
    return kept


def extract_overlapping_frames(video: Path, out_dir: Path, max_frames: int,
                               min_sharpness: float, max_width: int) -> int:
    sys.path.insert(0, str(Path(__file__).parent))
    from frame_select import extract

    try:
        picked = extract(video, out_dir, max_frames, min_sharpness, max_width)
    except ValueError as error:
        sys.exit(str(error))
    kept = len(picked.indices)
    log(f"kept {kept} of {picked.candidates} analysed frames, spaced by camera movement")
    if picked.forced_gaps:
        log(f"WARNING: the camera moved too fast in {picked.forced_gaps} place(s); blurred frames were used there.")
    if kept < 50:
        log("WARNING: fewer than 50 usable frames. Recapture more slowly, with better light, for good results.")
    return kept


# --------------------------------------------------------------------------- step 2: colmap

# A few hundred points place a camera well. Without a limit, 4,400 frames gave 2 million point tracks
# and ran out of memory on a 16 GB laptop.
GLOBAL_SOLVER_LIMITS = ("--GlobalMapper.track_required_tracks_per_view", "300")


def count_rows(db: Path, query: str) -> int:
    """First value of a query on COLMAP's database; -1 when the database is damaged or incomplete."""
    import sqlite3
    connection = sqlite3.connect(db)
    try:
        return int(connection.execute(query).fetchone()[0])
    except sqlite3.Error:
        return -1
    finally:
        connection.close()


def read_camera_centres(model: Path) -> dict[str, tuple[float, float, float]]:
    """Image name -> camera position, from a sparse model's images.bin."""
    data = (model / "images.bin").read_bytes()
    centres, at = {}, 8
    for _ in range(struct.unpack_from("<Q", data)[0]):
        w, x, y, z, tx, ty, tz = struct.unpack_from("<7d", data, at + 4)
        at += 64
        end = data.index(0, at)
        name = data[at:end].decode()
        at = end + 1
        at += 8 + 24 * struct.unpack_from("<Q", data, at)[0]
        # centre = -R^T t, with R from the (w, x, y, z) quaternion
        rot = ((1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)),
               (2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)),
               (2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)))
        centres[name] = tuple(-(rot[0][i] * tx + rot[1][i] * ty + rot[2][i] * tz) for i in range(3))
    return centres


def stray_cameras(model: Path) -> list[str]:
    """Cameras placed far away from all the others, which means they were solved wrongly."""
    import numpy as np
    centres = read_camera_centres(model)
    xyz = np.array(list(centres.values()))
    distance = np.linalg.norm(xyz - np.median(xyz, axis=0), axis=1)
    return [name for name, d in zip(centres, distance) if d > 4 * np.percentile(distance, 90)]


def sharpest_frames(images: Path, names: list[str], keep: int) -> list[str]:
    """The sharpest frame of each of `keep` equal groups along the video."""
    from concurrent.futures import ThreadPoolExecutor
    import cv2

    def sharpness(name: str) -> float:
        gray = cv2.imread(str(images / name), cv2.IMREAD_REDUCED_GRAYSCALE_2)
        return float(cv2.Laplacian(gray, cv2.CV_64F).var())

    names = sorted(names)
    with ThreadPoolExecutor(8) as pool:
        score = dict(zip(names, pool.map(sharpness, names)))
    edges = [round(len(names) * i / keep) for i in range(keep + 1)]
    return [max(names[a:b], key=score.__getitem__) for a, b in zip(edges, edges[1:]) if b > a]


def run_colmap(colmap: str, images: Path, work: Path, frame_count: int, use_gpu: bool, train_frames: int) -> Path:
    """Returns a folder laid out as gsplat expects: images/ + sparse/0/."""
    db = work / "database.db"
    sparse = work / "sparse"
    dataset = work / "dataset"
    sparse.mkdir(parents=True, exist_ok=True)
    if db.exists() and count_rows(db, "select count(*) from keypoints") < 1:
        db.unlink()  # a crashed earlier run can leave a half-written database

    threads = min(6, os.cpu_count() or 4)
    run_colmap_threaded([colmap, "feature_extractor", "--database_path", db, "--image_path", images,
                         "--ImageReader.single_camera", "1", "--ImageReader.camera_model", "OPENCV",
                         "--SiftExtraction.max_num_features", "4096"],
                        "--FeatureExtraction.use_gpu", use_gpu, "--FeatureExtraction.num_threads", threads)
    if frame_count <= (400 if use_gpu else 250):
        match_cmd = [colmap, "exhaustive_matcher", "--database_path", db]
    else:
        # Video frames are in order: match each frame with its neighbours, plus the frames that
        # look most alike, so places filmed twice are joined (much faster than all pairs)
        match_cmd = [colmap, "sequential_matcher", "--database_path", db,
                     "--SequentialMatching.overlap", "8", "--SequentialMatching.quadratic_overlap", "1",
                     "--SequentialMatching.loop_detection", "1", "--SequentialMatching.loop_detection_period", "10",
                     "--SequentialMatching.loop_detection_num_images", "25",
                     "--SequentialMatching.loop_detection_max_num_features", "1000"]
    # Guided matching finds many more matches on repetitive surfaces. Its GPU memory grows with the
    # allowed number of features per photo, and the default (32768) does not fit on a 4 GB card.
    match_cmd += ["--FeatureMatching.guided_matching", "1", "--FeatureMatching.max_num_matches", "8192"]
    matched = "select count(*) from two_view_geometries where rows > 0"
    run_colmap_threaded(match_cmd, "--FeatureMatching.use_gpu", use_gpu, "--FeatureMatching.num_threads", threads)
    if use_gpu and count_rows(db, matched) < 1:  # COLMAP reports success even when the GPU matcher never started
        log("  no matches from the GPU; matching on the CPU (slower)")
        run_colmap_threaded(match_cmd, "--FeatureMatching.use_gpu", False, "--FeatureMatching.num_threads", threads)
    log(f"  {count_rows(db, matched)} overlapping frame pairs found")

    def solve(command: str, target: Path, *options: str) -> tuple[int, Path | None]:
        target.mkdir(parents=True, exist_ok=True)
        run([colmap, command, "--database_path", db, "--image_path", images, "--output_path", target, *options],
            check=False)
        best = max((d for d in target.iterdir() if d.is_dir()), key=count_registered_images, default=None)
        if best is None or count_registered_images(best) == 0:
            return 0, None
        strays = stray_cameras(best)
        if strays:
            log(f"  {len(strays)} camera(s) were placed far outside the scene and are ignored")
            best = without_images(best, strays, target / "trusted")
        return count_registered_images(best), best

    def without_images(model: Path, names: list[str], target: Path) -> Path:
        target.mkdir(parents=True, exist_ok=True)
        listing = target / "removed_images.txt"
        listing.write_text("\n".join(names) + "\n", encoding="utf-8")
        run([colmap, "image_deleter", "--input_path", model, "--output_path", target, "--image_names_path", listing])
        return target

    # The global solver places all cameras at once, in minutes instead of hours on long videos.
    # The step-by-step one is slower but copes better when it leaves many frames out.
    best_count, best = 0, None
    if frame_count > 400:
        # It needs a good estimate of the lens first
        run([colmap, "view_graph_calibrator", "--database_path", db], check=False)
        best_count, best = solve("global_mapper", sparse / "global", *GLOBAL_SOLVER_LIMITS)
    if best_count < 0.7 * frame_count:
        if best:
            log(f"  the fast solver placed only {best_count}/{frame_count} frames; trying the slower one")
        count, model = solve("mapper", sparse / "incremental")
        if count > best_count:
            best = model
    if best is None:
        sys.exit("COLMAP could not reconstruct any cameras. The capture needs more overlap/texture.")
    registered = count_registered_images(best)
    ratio = registered / max(1, frame_count)
    log(f"COLMAP registered {registered}/{frame_count} frames ({ratio:.0%}) in model {best.name}")
    if ratio < 0.7:
        log("WARNING: under 70% of frames registered. Expect holes; consider recapturing more slowly.")

    if registered > train_frames:
        names = list(read_camera_centres(best))
        chosen = set(sharpest_frames(images, names, train_frames))
        log(f"training will use the sharpest {len(chosen)} of them")
        best = without_images(best, [n for n in names if n not in chosen], sparse / "train")

    solved = work / "solved"  # the final cameras, before lens correction; photogrammetry starts from these
    shutil.copytree(best, solved, dirs_exist_ok=True)
    run([colmap, "image_undistorter", "--image_path", images, "--input_path", solved,
         "--output_path", dataset, "--output_type", "COLMAP"])
    # image_undistorter writes sparse/*.bin; gsplat wants sparse/0/*.bin.
    # (on Windows, gsplat's pycolmap needs tools/patch_pycolmap_windows.py to read them)
    target = dataset / "sparse" / "0"
    target.mkdir(parents=True, exist_ok=True)
    for f in (dataset / "sparse").glob("*.bin"):
        shutil.copy2(f, target / f.name)
    return dataset


# --------------------------------------------------------------------------- step 2b: photogrammetry

def find_gpu_colmap(preferred: str) -> str | None:
    """A COLMAP whose CUDA actually runs here, or None. Photogrammetry has no CPU fallback.

    COLMAP 4.2.1 is built with CUDA 13 and aborts (0xC0000409) on NVIDIA drivers older
    than 580; the 4.0.4 build (CUDA 12.9) runs on driver 566. Each candidate is tested
    with a GPU feature extraction on one small image.
    """
    import cv2
    import numpy as np
    import tempfile
    candidates = [preferred] + [str(p) for p in sorted(REPO_ROOT.glob("tools/colmap-*/bin/colmap.exe"))]
    with tempfile.TemporaryDirectory() as tmp:
        img_dir = Path(tmp) / "img"
        img_dir.mkdir()
        rng = np.random.default_rng(0)
        cv2.imwrite(str(img_dir / "a.png"), (rng.random((256, 256)) * 255).astype("uint8"))
        for i, exe in enumerate(dict.fromkeys(candidates)):
            db = Path(tmp) / f"t{i}.db"
            ok = subprocess.run([exe, "feature_extractor", "--database_path", str(db),
                                 "--image_path", str(img_dir), "--FeatureExtraction.use_gpu", "1"],
                                capture_output=True).returncode == 0
            log(f"  GPU test {'passed' if ok else 'failed'}: {exe}")
            if ok:
                return exe
    return None


def run_dense(colmap: str, dataset: Path, images: Path, dense: Path, max_size: int) -> bool:
    """Photogrammetry: per-photo depth maps, a dense point cloud and a mesh (all on the GPU).

    The depth maps let carve_splat.py delete splat blobs floating in front of real
    surfaces; the mesh is the base for collision and navigation.
    """
    gpu_colmap = find_gpu_colmap(colmap)
    if gpu_colmap is None:
        log("WARNING: no COLMAP with working CUDA found, so smoke is not removed. Update the NVIDIA "
            "driver, or unpack a build made with an older CUDA (4.0.4) into tools/colmap-4.0.4/.")
        return False
    colmap = gpu_colmap
    # A copy of the photos at the size used for measuring, so the training photos stay sharp
    if not (dense / "sparse" / "images.bin").exists():
        run([colmap, "image_undistorter", "--image_path", images, "--input_path", dataset.parent / "solved",
             "--output_path", dense, "--output_type", "COLMAP", "--max_image_size", str(max_size)])
    run([colmap, "patch_match_stereo", "--workspace_path", dense, "--workspace_format", "COLMAP",
         "--PatchMatchStereo.geom_consistency", "true"])
    run([colmap, "stereo_fusion", "--workspace_path", dense, "--workspace_format", "COLMAP",
         "--input_type", "geometric", "--output_path", dense / "fused.ply"])
    run([colmap, "poisson_mesher", "--input_path", dense / "fused.ply",
         "--output_path", dense / "mesh.ply"])
    return True


# --------------------------------------------------------------------------- step 3: train

def train_gsplat(gsplat_root: Path, dataset: Path, out: Path, preset: dict, bilateral: bool) -> Path:
    trainer = gsplat_root / "examples" / "simple_trainer.py"
    if not trainer.exists():
        sys.exit(f"gsplat trainer not found at {trainer}. Run with --check for setup steps.")
    factor = preset["data_factor"]
    if factor > 1:
        # gsplat's loader requires images_<factor>/ to exist before it will train at reduced size
        import cv2
        small_dir = dataset / f"images_{factor}"
        if not small_dir.exists():
            small_dir.mkdir()
            for src in sorted((dataset / "images").iterdir()):
                img = cv2.imread(str(src))
                if img is None:
                    continue
                size = (round(img.shape[1] / factor), round(img.shape[0] / factor))
                cv2.imwrite(str(small_dir / src.name), cv2.resize(img, size, interpolation=cv2.INTER_AREA),
                            [cv2.IMWRITE_JPEG_QUALITY, 95])
    steps = preset["steps"]
    # gsplat_train.py runs the trainer unchanged but with fewer DataLoader processes (see its docstring)
    cmd = [training_python(), Path(__file__).with_name("gsplat_train.py"), trainer, "mcmc",
           "--data-dir", dataset, "--result-dir", out,
           "--data-factor", str(preset["data_factor"]),
           "--max-steps", str(steps),
           "--eval-steps", str(steps), "--save-steps", str(steps),
           "--save-ply", "--ply-steps", str(steps),
           "--strategy.cap-max", str(preset["cap_max"]),
           "--antialiased",          # removes shimmer/aliasing when viewed at other distances
           "--random-bkgd",          # discourages floaters baked against a fixed background
           "--depth-loss",           # pulls splats onto the COLMAP 3D points instead of mid-air
           "--disable-viewer", "--disable-video"]
    if preset.get("packed"):
        cmd.append("--packed")
    if bilateral:
        # evens out exposure changes between frames, which otherwise bake in as blotchy walls
        cmd.append("--use-bilateral-grid")
    run(cmd, cwd=gsplat_root / "examples")
    plys = sorted((out / "ply").glob("point_cloud_*.ply"), key=lambda p: p.stat().st_mtime)
    if not plys:
        sys.exit("Training finished but no point_cloud_*.ply was written.")
    return plys[-1]


# --------------------------------------------------------------------------- step 4: export

def export_web(ply: Path, out: Path, dataset: Path, dense: Path | None = None) -> None:
    out.mkdir(parents=True, exist_ok=True)
    st = [npx(), "-y", SPLAT_TRANSFORM, "-w"]
    clean = out / "clean.ply"
    half = out / "half.ply"
    sys.path.insert(0, str(Path(__file__).with_name("tools")))
    from clean_splat import SAFE, clean_any, print_report
    if dense is not None:
        # Hybrid: delete blobs floating in front of surfaces photogrammetry measured.
        # Blobs behind surfaces (reflections) and where there is no depth are kept.
        from carve_splat import carve, export_mesh
        log("carving smoke with photogrammetry depth maps")
        r = carve(ply, dataset, out / "carved.ply", depth_workspace=dense)
        log(f"  removed {r['removed_free_space']} floating blobs; "
            f"{r['never_checked_no_depth']} had no depth and were kept")
        ply = out / "carved.ply"
        export_mesh(dense / "mesh.ply", dataset, out / "mesh.ply")
        log(f"  mesh for collision/navigation (splat coordinates): {out / 'mesh.ply'}")
    # Safe cleanup only: broken blobs and ones far outside the scene. The aggressive
    # opacity/size rules punch holes in white walls of splats trained with depth loss
    # (see tools/clean_splat.py); run that tool by hand on badly trained splats instead.
    # This replaces splat-transform's -F filter, which took 20+ minutes on one CPU core.
    log("removing broken and far-away blobs")
    print_report(clean_any(ply, clean, **SAFE))
    # Single-file version for simple loading (-g 0: compress on the GPU)
    run(st + ["-g", "0", clean, out / "scene.sog"])
    # 50% version for the far-away LOD level
    run(st + [clean, "-d", "50%", half])
    # Streamed LOD bundle: full detail near the camera, half detail further away
    run(st + [clean, "-l", "0", half, "-l", "1", out / "lod" / "lod-meta.json"])
    half.unlink(missing_ok=True)


# --------------------------------------------------------------------------- step 5: publish

def scene_config(name: str, title: str, export_dir: Path, dataset: Path, preset_name: str, frames: int, base_url: str) -> dict:
    """Viewer settings for this scene: upright, in metres, with a walkable map when possible."""
    sys.path.insert(0, str(Path(__file__).with_name("tools")))
    from clean_splat import read_ply_count

    note = f"Phone video via video_to_scene.py ({preset_name}, {frames} frames)"
    clean = export_dir / "clean.ply"
    count = read_ply_count(clean)
    cameras = export_dir / "cameras.json"
    if not cameras.exists():
        run([training_python(), Path(__file__).with_name("tools") / "dump_cameras.py", dataset, cameras], check=False)
    try:
        from auto_scene import load_poses, make_scene
        config, notes = make_scene(clean, load_poses(cameras), export_dir, name, title, base_url, count, note)
        for line in notes:
            log(f"  scene: {line}")
        return config
    except (ImportError, OSError, ValueError) as error:
        log(f"WARNING: could not level the scene automatically ({error}). Adjust it with the Editor panel.")
    return {
        "id": name, "name": title, "asset": f"{base_url}/scene.sog", "useLod": False,
        "splatBudget": max(500_000, int(count * 1.05)), "splatBudgetMode": "limit",
        "transform": {"position": [0, 0, 0], "rotation": [180, 0, 0], "scale": [1, 1, 1]},
        "camera": {"position": [0, 0, 0], "lookAt": [0, 0, -1], "fov": 70, "clearColor": "#0c0d12"},
        "navigation": {"mode": "first-person", "eyeHeight": 0, "movementSpeed": 0.6, "fastMovementSpeed": 1.5,
                       "lookSensitivity": 0.12, "lookSmoothing": 20, "pitchRange": [-85, 85], "boundaryMargin": 0.2},
        "bounds": {"min": [-10, -10, -10], "max": [10, 10, 10]}, "waypoints": [],
        "metadata": {"splatFormat": "SOG", "gaussianCount": count, "captureSource": note},
    }


def publish(name: str, title: str, export_dir: Path, dataset: Path, preset_name: str, frames: int,
            output_dir: Path | None) -> None:
    """Copy the scene to the viewer and register it, or just collect its files in output_dir."""
    dest = output_dir or PUBLIC_DIR / "scenes" / name
    dest.mkdir(parents=True, exist_ok=True)
    # In output_dir mode the paths stay relative; whoever serves the files makes them absolute
    base_url = "." if output_dir else f"/scenes/{name}"
    config = scene_config(name, title, export_dir, dataset, preset_name, frames, base_url)
    shutil.copy2(export_dir / "scene.sog", dest / "scene.sog")
    for extra in ("walkable.json", "walkable.png"):
        if (export_dir / extra).exists() and "walkableMap" in config:
            shutil.copy2(export_dir / extra, dest / extra)
        else:
            (dest / extra).unlink(missing_ok=True)
    if output_dir is None:
        if (dest / "lod").exists():
            shutil.rmtree(dest / "lod")
        shutil.copytree(export_dir / "lod", dest / "lod")
        config["lodAsset"] = f"{base_url}/lod/lod-meta.json"
        config["useLod"] = True
    (dest / "scene.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    if output_dir is None:
        registry = PUBLIC_DIR / "scenes" / "published.json"
        entries = json.loads(registry.read_text(encoding="utf-8")) if registry.exists() else []
        registry.write_text(json.dumps(sorted({*entries, name}), indent=2) + "\n", encoding="utf-8")
        log(f"open it at http://localhost:5173/?scene={name}")
    log(f"published to {dest}")


# --------------------------------------------------------------------------- main

VIDEO_DIR = REPO_ROOT / "videos"
VIDEO_TYPES = {".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"}


def newest_video() -> Path | None:
    videos = [f for f in VIDEO_DIR.glob("*") if f.suffix.lower() in VIDEO_TYPES]
    return max(videos, key=lambda f: f.stat().st_mtime, default=None)


def use_training_python() -> None:
    """Restart inside .venv when started with another Python: smoke removal needs its PyTorch."""
    python = training_python()
    if Path(python).resolve() != Path(sys.executable).resolve() and Path(sys.prefix) != REPO_ROOT / ".venv":
        sys.exit(subprocess.run([python, "-u", str(Path(__file__).resolve()), *sys.argv[1:]]).returncode)


def keep_awake() -> None:
    """Stops Windows from going to sleep by itself until this program ends."""
    if sys.platform == "win32":
        import ctypes
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED


def main() -> None:
    use_training_python()
    keep_awake()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="only check which tools are installed")
    ap.add_argument("--video", type=Path, help="input video from the phone (default: the newest one in videos/)")
    ap.add_argument("--name", help="scene id, e.g. my-room (default: made from the video file name)")
    ap.add_argument("--title", help="name shown in the viewer (default: made from --name)")
    ap.add_argument("--preset", choices=PRESETS, default="draft")
    ap.add_argument("--work-dir", type=Path, help="working folder (default: data/scenes/<name>)")
    ap.add_argument("--output-dir", type=Path,
                    help="put the finished scene files here instead of the viewer's public folder")
    ap.add_argument("--colmap", default=default_colmap(), help="colmap executable (default: PATH or tools/colmap-*)")
    ap.add_argument("--colmap-gpu", action=argparse.BooleanOptionalAction, default=True,
                    help="run COLMAP on the GPU when an installed build works with the NVIDIA driver (on by default)")
    ap.add_argument("--gsplat-root", type=Path, default=REPO_ROOT / "external" / "gsplat")
    ap.add_argument("--frame-selection", choices=["overlap", "window"], default="overlap",
                    help="overlap: space frames by camera movement (default). window: sharpest per time window")
    ap.add_argument("--fps", type=float, default=3.0, help="frames kept per second of video (window selection)")
    ap.add_argument("--max-frames", type=int, default=5000,
                    help="most frames used to work out the camera path")
    ap.add_argument("--train-frames", type=int, default=900,
                    help="most frames used for training; the sharpest ones are chosen")
    ap.add_argument("--min-sharpness", type=float, default=60.0, help="Laplacian variance below this = blurry")
    ap.add_argument("--max-width", type=int, default=1920, help="downscale frames wider than this")
    ap.add_argument("--no-bilateral-grid", dest="bilateral_grid", action="store_false",
                    help="turn off exposure compensation between frames (on by default)")
    ap.add_argument("--steps", type=int, help="override the preset's training steps (e.g. 500 for a quick test)")
    ap.add_argument("--hybrid", action=argparse.BooleanOptionalAction, default=True,
                    help="measure real surfaces with photogrammetry (COLMAP dense) and delete smoke "
                         "floating in front of them (on by default; needs a CUDA COLMAP)")
    ap.add_argument("--dense-size", type=int, default=640,
                    help="max image size for photogrammetry depth maps (lower = faster, less VRAM)")
    ap.add_argument("--stop-after", choices=["frames", "colmap", "dense", "train", "export", "publish"],
                    default="publish")
    args = ap.parse_args()

    if args.check:
        sys.exit(0 if check_tools(args.colmap, args.gsplat_root) else 1)
    args.video = args.video or newest_video()
    if not args.video:
        ap.error(f"no video found: put one in {VIDEO_DIR} or use --video")
    if not args.video.is_file():
        ap.error(f"video not found: {args.video}")
    args.video = args.video.resolve()
    args.name = args.name or re.sub(r"[^a-z0-9]+", "-", args.video.stem.lower()).strip("-")[:64] or "scene"
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", args.name):
        ap.error("--name may only use letters, digits, - and _")

    work = args.work_dir or REPO_ROOT / "data" / "scenes" / args.name
    work.mkdir(parents=True, exist_ok=True)
    free_gb = shutil.disk_usage(work).free / 2**30
    if free_gb < 10:
        # COLMAP crashed repeatedly (0xC0000409, then "SQLite disk I/O error") on a 99% full drive
        log(f"WARNING: only {free_gb:.1f} GB free on the drive holding {work}. COLMAP and training "
            "need ~10 GB of room and crash on a nearly full disk; use --work-dir on another drive.")
    preset = dict(PRESETS[args.preset])
    if args.steps:
        preset["steps"] = args.steps
    frames_dir = work / "frames"
    log(f"working folder: {work}  preset: {args.preset} {preset}")

    # 1. frames
    frames = sorted(frames_dir.glob("*.jpg")) if frames_dir.exists() else []
    if frames:
        log(f"step 1 skipped: {len(frames)} frames already extracted")
        frame_count = len(frames)
    else:
        log("step 1/5: extracting sharp frames")
        if args.frame_selection == "overlap":
            frame_count = extract_overlapping_frames(args.video, frames_dir, args.max_frames,
                                                     args.min_sharpness, args.max_width)
        else:
            frame_count = extract_frames(args.video, frames_dir, args.fps, args.max_frames,
                                         args.min_sharpness, args.max_width)
    if frame_count < 8:
        shutil.rmtree(frames_dir, ignore_errors=True)
        sys.exit(f"Too few usable frames ({frame_count}): the video is too short, dark or blurry.")
    if args.stop_after == "frames":
        return

    # 2. colmap
    dataset = work / "colmap" / "dataset"
    if (dataset / "sparse" / "0" / "images.bin").exists():
        log("step 2 skipped: camera poses already computed")
    else:
        log("step 2/5: estimating camera poses with COLMAP")
        gpu_colmap = find_gpu_colmap(args.colmap) if args.colmap_gpu else None
        dataset = run_colmap(gpu_colmap or args.colmap, frames_dir, work / "colmap", frame_count, bool(gpu_colmap),
                             args.train_frames)
    if args.stop_after == "colmap":
        return

    # 2b. photogrammetry (only with --hybrid)
    dense = work / "colmap" / "dense"
    if args.hybrid:
        if (dense / "mesh.ply").exists():
            log("step 2b skipped: photogrammetry already done")
        else:
            log("step 2b: photogrammetry depth maps + mesh (COLMAP dense, GPU)")
            args.hybrid = run_dense(args.colmap, dataset, frames_dir, dense, args.dense_size)
    if args.stop_after == "dense":
        return

    # 3. train
    train_dir = work / f"train_{args.preset}"
    existing = sorted((train_dir / "ply").glob("point_cloud_*.ply")) if train_dir.exists() else []
    if existing:
        ply = existing[-1]
        log(f"step 3 skipped: using {ply}")
    else:
        log("step 3/5: training the Gaussian splat (this is the long step)")
        ply = train_gsplat(args.gsplat_root, dataset, train_dir, preset, args.bilateral_grid)
    if args.stop_after == "train":
        return

    # 4. export
    export_dir = work / f"web_{args.preset}"
    if (export_dir / "lod" / "lod-meta.json").exists():
        log("step 4 skipped: web files already exported")
    else:
        log("step 4/5: cleaning and compressing for the web")
        export_web(ply, export_dir, dataset, dense if args.hybrid else None)
    if args.stop_after == "export":
        return

    # 5. publish
    log("step 5/5: publishing to the viewer")
    title = args.title or args.name.replace("-", " ").replace("_", " ").strip().title()
    publish(args.name, title, export_dir, dataset, args.preset, frame_count, args.output_dir)
    log("finished. Start the viewer with: cd frontend/namma-space && npm run dev")


if __name__ == "__main__":
    main()
