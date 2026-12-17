"""Turn a trained splat plus its camera poses into a ready-to-open viewer scene.

Works out the scene transform so that the floor is level at Y = 0, one unit is about one
metre, and the visitor starts at eye height where the capture was filmed. Then builds the
walkable map for that transform. Returns a SceneConfig (see frontend src/types/scene.ts).
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_walkable import EYE_M, build, estimate_scale, fit_floor, load_splats, save  # noqa: E402


def _turn(a: np.ndarray, b: np.ndarray) -> Rotation:
    """Smallest rotation that takes direction a to direction b."""
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    axis, cos = np.cross(a, b), float(np.clip(a @ b, -1, 1))
    if np.linalg.norm(axis) < 1e-8:
        if cos > 0:
            return Rotation.identity()
        axis = np.cross(a, [1.0, 0, 0] if abs(a[0]) < 0.9 else [0, 1.0, 0])
    return Rotation.from_rotvec(axis / np.linalg.norm(axis) * np.arccos(cos))


def _up_from_walls(s: dict, up: np.ndarray) -> np.ndarray | None:
    """The direction all walls stand along, close to `up`; None when too few walls were captured."""
    n, w = s["normal"][s["flat"]], s["weight"][s["flat"]]
    total = w.sum()
    for spread in (20, 10, 5):  # walls only, ever more strictly
        k = np.abs(n @ up) < np.sin(np.radians(spread))
        if w[k].sum() < 0.1 * total:
            return None
        values, vectors = np.linalg.eigh((n[k] * w[k][:, None]).T @ n[k] / w[k].sum())
        if values[1] < 0.05:  # walls facing only one way say nothing about the other tilt
            return None
        up = vectors[:, 0] * np.sign(vectors[:, 0] @ up)
    return up


def level_transform(splat: Path, poses: np.ndarray) -> dict:
    """Viewer transform (position, rotation in degrees, scale) that stands the splat upright."""
    up = -poses[:, :3, 1].mean(axis=0)  # COLMAP cameras have +Y pointing down
    if np.linalg.norm(up) < 0.2:
        raise ValueError("The cameras do not agree on which way is up.")
    rot = _turn(up, np.array([0, 1.0, 0]))
    centres = poses[:, :3, 3]
    camera = np.median(centres, axis=0)
    # The average camera tilt is only a first guess; the floor itself gives the exact answer
    for _ in range(2):
        s = load_splats(splat, [0, 0, 0], rot.as_euler("xyz", degrees=True), 1.0)
        eye = rot.apply(camera)
        plane, support = fit_floor(s, eye)
        floor_up = np.array([-plane[0], 1.0, -plane[1]]) / np.linalg.norm([plane[0], 1.0, plane[1]])
        # Stairs and tiered seating look like a sloping floor; the walls tell true upright
        walls_up = _up_from_walls(s, np.array([0, 1.0, 0]))
        if walls_up is not None and walls_up @ floor_up < np.cos(np.radians(2)):
            floor_up = walls_up
        rot = _turn(floor_up, np.array([0, 1.0, 0])) * rot
    s = load_splats(splat, [0, 0, 0], rot.as_euler("xyz", degrees=True), 1.0)
    eye = rot.apply(camera)
    plane, support = fit_floor(s, eye)
    floor_at_eye = float(plane[0] * eye[0] + plane[1] * eye[2] + plane[2])
    unit, source = estimate_scale(s["xyz"][:, 1] - floor_at_eye, s["weight"], float(eye[1]) - floor_at_eye)
    scale = 1 / unit
    return {"position": [-float(eye[0]) * scale, -floor_at_eye * scale, -float(eye[2]) * scale],
            "rotation": rot.as_euler("xyz", degrees=True).tolist(), "scale": scale,
            "support": support, "scale_source": source}


def _open_cells(result: dict) -> np.ndarray:
    z, x = np.nonzero(result["_preview"][0])
    return np.column_stack([result["origin"][0] + (x + 0.5) * result["cell"],
                            result["origin"][1] + (z + 0.5) * result["cell"]])


def make_scene(splat: Path, poses: np.ndarray, out_dir: Path, scene_id: str, name: str,
               base_url: str, gaussians: int, note: str) -> tuple[dict, list[str]]:
    """Writes walkable.json and walkable.png when a map can be built; returns (scene config, notes)."""
    notes: list[str] = []
    t = level_transform(splat, poses)
    s = load_splats(splat, t["position"], t["rotation"], t["scale"])
    rot = Rotation.from_euler("xyz", t["rotation"], degrees=True)
    centres = rot.apply(poses[:, :3, 3] * t["scale"]) + t["position"]
    forward = rot.apply(poses[:, :3, 2])

    start = np.array([0.0, EYE_M, 0.0])
    walkable = None
    try:
        result = build(s, start, units_per_metre=1.0, path=centres)
        cells = _open_cells(result)
        start[[0, 2]] = cells[np.argmin(np.linalg.norm(cells - start[[0, 2]], axis=1))]
        report = save(result, out_dir / "walkable.json", out_dir / "walkable.png")["report"]
        walkable = f"{base_url}/walkable.json"
        notes += [f"walkable area {report['walkable_m2']} m2"] + report["warnings"]
    except ValueError as error:
        notes.append(f"no walkable map: {error}")

    # Look the way the nearest filming position looked, but level
    look = forward[np.argmin(np.linalg.norm(centres[:, [0, 2]] - start[[0, 2]], axis=1))].copy()
    look[1] = 0
    look = look / np.linalg.norm(look) if np.linalg.norm(look) > 1e-3 else np.array([0, 0, -1.0])
    near = s["xyz"][np.linalg.norm(s["xyz"][:, [0, 2]], axis=1) < 60]
    lo, hi = np.percentile(near, 1, axis=0), np.percentile(near, 99, axis=0)
    lo, hi = np.minimum(lo, centres.min(axis=0)), np.maximum(hi, centres.max(axis=0))
    r3 = lambda v: [round(float(x), 4) for x in v]  # noqa: E731
    config = {
        "id": scene_id, "name": name,
        "asset": f"{base_url}/scene.sog",
        "useLod": False,
        "splatBudget": max(500_000, int(gaussians * 1.05)), "splatBudgetMode": "limit",
        "transform": {"position": r3(t["position"]), "rotation": r3(t["rotation"]), "scale": [round(t["scale"], 5)] * 3},
        "camera": {"position": r3(start), "lookAt": r3(start + look), "fov": 70, "clearColor": "#0c0d12"},
        "navigation": {"mode": "first-person", "eyeHeight": EYE_M, "movementSpeed": 1.2, "fastMovementSpeed": 2.6,
                       "lookSensitivity": 0.12, "lookSmoothing": 20, "pitchRange": [-85, 85], "boundaryMargin": 0.2},
        "bounds": {"min": r3([lo[0], 0.0, lo[2]]), "max": r3([hi[0], max(hi[1], 2.2), hi[2]])},
        "waypoints": [],
        "metadata": {"splatFormat": "SOG", "gaussianCount": gaussians, "captureSource": note,
                     "scale": f"estimated ({t['scale_source']}), not measured"},
    }
    if walkable:
        config["walkableMap"] = walkable
    if t["support"] < 0.15:
        notes.append("little floor was captured, so check that the scene stands level")
    return config, notes


def load_poses(path: Path) -> np.ndarray:
    return np.array(json.loads(path.read_text()), dtype=float)
