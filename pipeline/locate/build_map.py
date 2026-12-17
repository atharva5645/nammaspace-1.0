"""Build the position map of a published scene, so that a laptop camera can find its place in it.

  .venv/Scripts/python pipeline/locate/build_map.py --scene auditorium

Renders the 3D scene from standing height all over its walkable map and keeps the image features of
those pictures with their 3D position. Everything comes from the published scene, so the map always
fits it. Run it again after publishing a new version. Needs the training environment (gsplat, CUDA)
and about 1 GB of GPU memory for a few minutes. The result goes to data/locator/<scene>.npz.
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from locator import WIDTH, make_sift, root_sift  # noqa: E402
from video_to_scene import SPLAT_TRANSFORM, npx  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]
MAPS = REPO_ROOT / "data" / "locator"
PUBLIC = REPO_ROOT / "frontend" / "namma-space" / "public"

HEIGHT = 540
FOV = 72  # horizontal, degrees
EYE_M = 1.35
PITCHES = (8, -8)  # degrees, alternating; up and down


def read_ply(path: Path) -> np.ndarray:
    data = path.read_bytes()
    end = data.index(b"end_header\n") + 11
    names = re.findall(rb"property float (\S+)", data[:end])
    return np.frombuffer(data, [(n.decode(), "<f4") for n in names], offset=end)


def viewer_matrix(transform: dict) -> tuple[np.ndarray, float, np.ndarray]:
    """Rotation, scale and position that PlayCanvas makes of a scene.json transform."""
    x, y, z = np.radians(transform["rotation"])
    rx = np.array([[1, 0, 0], [0, np.cos(x), -np.sin(x)], [0, np.sin(x), np.cos(x)]])
    ry = np.array([[np.cos(y), 0, np.sin(y)], [0, 1, 0], [-np.sin(y), 0, np.cos(y)]])
    rz = np.array([[np.cos(z), -np.sin(z), 0], [np.sin(z), np.cos(z), 0], [0, 0, 1]])
    scale = transform["scale"]
    if max(scale) - min(scale) > 1e-6:
        sys.exit("This scene is stretched unevenly, which is not supported.")
    return rz @ ry @ rx, float(scale[0]), np.array(transform["position"], float)


def standing_spots(walkable: dict, spacing_m: float) -> np.ndarray:
    """Eye positions spread evenly over the walkable floor."""
    unit, cell = walkable["unitsPerMetre"], walkable["cell"]
    bits = np.unpackbits(np.frombuffer(base64.b64decode(walkable["walkable"]), np.uint8))
    rows, cols = np.nonzero(bits[:walkable["rows"] * walkable["cols"]].reshape(walkable["rows"], walkable["cols"]))
    x, z = walkable["origin"][0] + (cols + 0.5) * cell, walkable["origin"][1] + (rows + 0.5) * cell
    square = np.stack([x, z], 1) // (spacing_m * unit)
    # Of the open cells in each square, take the one closest to their middle
    spots = []
    for key in np.unique(square, axis=0):
        mine = np.nonzero((square == key).all(axis=1))[0]
        if len(mine) * cell ** 2 < 0.1 * (spacing_m * unit) ** 2:
            continue
        spots.append(mine[np.argmin((x[mine] - x[mine].mean()) ** 2 + (z[mine] - z[mine].mean()) ** 2)])
    x, z = x[spots], z[spots]
    if "levels" in walkable:
        levels = walkable["levels"]
        heights = np.frombuffer(base64.b64decode(levels["heights"]), "<i2").reshape(levels["rows"], levels["cols"]) / 100
        row = np.clip(((z - walkable["origin"][1]) / levels["cell"]).astype(int), 0, levels["rows"] - 1)
        col = np.clip(((x - walkable["origin"][0]) / levels["cell"]).astype(int), 0, levels["cols"] - 1)
        floor = heights[row, col]
    else:
        a, b, c = walkable["floor"]
        floor = a * x + b * z + c
    return np.stack([x, floor + EYE_M * unit, z], 1)


def look(yaw: float, pitch: float) -> np.ndarray:
    """World to camera rotation (x right, y down, z forward) for a heading and an upward tilt."""
    forward = np.array([np.sin(yaw) * np.cos(pitch), np.sin(pitch), np.cos(yaw) * np.cos(pitch)])
    right = np.cross(forward, [0, 1, 0])
    right /= np.linalg.norm(right)
    return np.stack([right, np.cross(forward, right), forward])


class Renderer:
    """Renders a splat scene with gsplat, for cameras given in viewer world space."""

    def __init__(self, splat: np.ndarray, transform: dict):
        import torch

        self.torch = torch
        self.turn, self.scale, self.shift = viewer_matrix(transform)
        put = lambda *names: torch.tensor(np.stack([splat[n] for n in names], 1), device="cuda")  # noqa: E731
        rest = sorted((n for n in splat.dtype.names if n.startswith("f_rest_")), key=lambda n: int(n[7:]))
        colours = put("f_dc_0", "f_dc_1", "f_dc_2")[:, None]
        if rest:
            colours = torch.cat([colours, put(*rest).reshape(len(splat), 3, -1).transpose(1, 2)], 1)
        self.degree = int(np.sqrt(colours.shape[1])) - 1
        self.splat = {"means": put("x", "y", "z"), "quats": put("rot_0", "rot_1", "rot_2", "rot_3"), "colors": colours,
                      "scales": put("scale_0", "scale_1", "scale_2").exp(), "opacities": put("opacity")[:, 0].sigmoid()}

    def __call__(self, turn: np.ndarray, eye: np.ndarray, fov: float, width: int, height: int):
        """Picture (BGR), depth in world units, and coverage 0 to 1."""
        from gsplat import rasterization

        torch = self.torch
        focal = width / 2 / np.tan(np.radians(fov) / 2)
        view = np.eye(4)
        view[:3, :3] = turn @ self.turn
        view[:3, 3] = turn @ (self.shift - eye) / self.scale
        camera = [[focal, 0, width / 2], [0, focal, height / 2], [0, 0, 1]]
        with torch.no_grad():
            image, alpha, _ = rasterization(
                **self.splat, viewmats=torch.tensor(view[None], dtype=torch.float32, device="cuda"),
                Ks=torch.tensor([camera], dtype=torch.float32, device="cuda"), width=width, height=height,
                sh_degree=self.degree, render_mode="RGB+ED", near_plane=0.1 / self.scale)
        image, alpha = image[0].cpu().numpy(), alpha[0, ..., 0].cpu().numpy()
        return (np.clip(image[..., 2::-1], 0, 1) * 255).astype(np.uint8), image[..., 3] * self.scale, alpha


def load_renderer(config: dict) -> Renderer:
    asset = PUBLIC / config["asset"].lstrip("/")
    with tempfile.TemporaryDirectory() as folder:
        ply = Path(folder) / "scene.ply"
        subprocess.run([npx(), "-y", SPLAT_TRANSFORM, "-w", str(asset), str(ply)], check=True, stdout=subprocess.DEVNULL)
        return Renderer(read_ply(ply), config["transform"])


def features_of(picture: np.ndarray, depth: np.ndarray, alpha: np.ndarray, turn: np.ndarray, eye: np.ndarray, sift, unit: float):
    """Image features on solid surfaces, with their world positions."""
    keypoints, found = sift.detectAndCompute(cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY), None)
    if found is None:
        return None
    pixels = np.array([k.pt for k in keypoints])
    x, y = np.clip(np.round(pixels).astype(int), 0, [picture.shape[1] - 1, picture.shape[0] - 1]).T
    # Depth is unreliable at the edge of an object, where two distances mix
    kernel = np.ones((5, 5), np.uint8)
    step = cv2.dilate(depth, kernel) - cv2.erode(depth, kernel)
    far = depth[y, x]
    good = (alpha[y, x] > 0.95) & (far > 0.4 * unit) & (step[y, x] < 0.08 * far)
    focal = picture.shape[1] / 2 / np.tan(np.radians(FOV) / 2)
    rays = np.stack([(pixels[:, 0] - picture.shape[1] / 2) / focal, (pixels[:, 1] - picture.shape[0] / 2) / focal, np.ones(len(pixels))], 1)
    world = (rays * far[:, None]) @ turn + eye
    return world[good], np.round(root_sift(found[good]) * 255).astype(np.uint8)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--scene", required=True, help="id of a published scene")
    parser.add_argument("--spacing", type=float, default=1.1, help="metres between viewpoints (default 1.1)")
    parser.add_argument("--directions", type=int, default=10, help="pictures per viewpoint (default 10)")
    args = parser.parse_args()
    cv2.setNumThreads(4)

    folder = PUBLIC / "scenes" / args.scene
    if not (folder / "walkable.json").is_file():
        sys.exit(f"{args.scene} is not a published scene with a walkable map.")
    config = json.loads((folder / "scene.json").read_text(encoding="utf-8"))
    walkable = json.loads((folder / "walkable.json").read_text())
    unit = walkable["unitsPerMetre"]
    render = load_renderer(config)
    spots = standing_spots(walkable, args.spacing)
    print(f"rendering {len(spots)} viewpoints in {args.directions} directions", flush=True)

    sift = make_sift(900)
    points, features, photo_of = [], [], []
    for number, eye in enumerate(spots):
        for k in range(args.directions):
            turn = look(2 * np.pi * (k + (number % 2) / 2) / args.directions, np.radians(PITCHES[k % 2]))
            result = features_of(*render(turn, eye, FOV, WIDTH, HEIGHT), turn, eye, sift, unit)
            if result is None or len(result[0]) < 20:
                continue
            points.append(result[0])
            features.append(result[1])
            photo_of.append(np.full(len(result[0]), len(photo_of), np.int32))
        if number % 20 == 0:
            print(f"  {number + 1}/{len(spots)}", flush=True)
    MAPS.mkdir(parents=True, exist_ok=True)
    out = MAPS / f"{args.scene}.npz"
    np.savez(out, points=np.concatenate(points).astype(np.float32), features=np.concatenate(features),
             photo_of=np.concatenate(photo_of), units_per_metre=unit)
    print(f"saved {out}: {len(photo_of)} pictures, {sum(map(len, points))} features, {out.stat().st_size / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
