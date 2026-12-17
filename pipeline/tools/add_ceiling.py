"""Add the ceiling to a walkable map, so visitors cannot rise through it.

    python pipeline/tools/add_ceiling.py <scene folder> <splat.ply>

For every 25 cm square it finds the lowest solid thing overhead (ceiling, beam, hanging light)
and stores the heights in walkable.json as "ceiling". The viewer keeps the eyes below them.
"""
import argparse
import base64
import json
import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import distance_transform_edt, gaussian_filter, minimum_filter

sys.path.insert(0, str(Path(__file__).parent))
from build_walkable import load_splats  # noqa: E402

CELL_M = 0.25
HEAD_M = 1.75  # things lower than this above the floor are furniture or walls, not ceiling
DUST_M2 = 0.004  # less surface than this is dust
WALL_M2 = 0.03  # more surface than this at chest height is a wall or a curtain


def floor_heights(walkable: dict, x: np.ndarray, z: np.ndarray) -> np.ndarray:
    if "levels" not in walkable:
        a, b, c = walkable["floor"]
        return a * x + b * z + c
    levels = walkable["levels"]
    heights = np.frombuffer(base64.b64decode(levels["heights"]), "<i2").reshape(levels["rows"], levels["cols"]) / 100
    row = np.clip(((z - walkable["origin"][1]) / levels["cell"]).astype(int), 0, levels["rows"] - 1)
    col = np.clip(((x - walkable["origin"][0]) / levels["cell"]).astype(int), 0, levels["cols"] - 1)
    return heights[row, col]


def ceiling_heights(points: np.ndarray, surface: np.ndarray, walkable: dict) -> dict:
    """`points`: splats in viewer space, `surface`: their solid area. Returns the "ceiling" entry of walkable.json."""
    metre = walkable["unitsPerMetre"]
    cell = CELL_M * metre
    cols = int(np.ceil(walkable["cols"] * walkable["cell"] / cell))
    rows = int(np.ceil(walkable["rows"] * walkable["cell"] / cell))
    x, y, z = points.T
    col = np.floor((x - walkable["origin"][0]) / cell).astype(int)
    row = np.floor((z - walkable["origin"][1]) / cell).astype(int)
    inside = (col >= 0) & (row >= 0) & (col < cols) & (row < rows)
    square, y, surface = (row * cols + col)[inside], y[inside], surface[inside] / metre**2
    above = (y - floor_heights(walkable, x[inside], z[inside])) / metre

    # Walls and curtains fill the space at chest height: their squares say nothing about the ceiling
    at_chest = (above > 1.0) & (above < 1.6)
    chest = np.bincount(square[at_chest], surface[at_chest], minlength=rows * cols)
    heights = np.full(rows * cols, np.nan)
    over = above > HEAD_M
    order = np.lexsort((y[over], square[over]))
    squares, ys, areas = square[over][order], y[over][order], surface[over][order]
    starts = np.flatnonzero(np.r_[True, squares[1:] != squares[:-1]]) if len(squares) else []
    for start, end in zip(starts, np.r_[starts[1:], len(squares)].astype(int)):
        solid = np.flatnonzero(np.cumsum(areas[start:end]) > DUST_M2)
        if len(solid) and chest[squares[start]] < WALL_M2:
            heights[squares[start]] = ys[start + solid[0]]
    heights = heights.reshape(rows, cols)
    if np.isnan(heights).all():
        raise SystemExit("No ceiling found in this scene.")

    nearest = distance_transform_edt(np.isnan(heights), return_distances=False, return_indices=True)
    heights = heights[tuple(nearest)]
    # Reach one square further around anything that hangs down, then soften the edge
    heights = np.minimum(gaussian_filter(minimum_filter(heights, 3), 0.6), heights)
    data = np.round(heights * 100).clip(-32768, 32767).astype("<i2")
    return {"cell": cell, "cols": cols, "rows": rows, "heights": base64.b64encode(data.tobytes()).decode()}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("scene", type=Path, help="folder with scene.json and walkable.json")
    parser.add_argument("splat", type=Path, help="the scene's splat as .ply")
    args = parser.parse_args()
    transform = json.loads((args.scene / "scene.json").read_text(encoding="utf8"))["transform"]
    path = args.scene / "walkable.json"
    walkable = json.loads(path.read_text(encoding="utf8"))
    splats = load_splats(args.splat, transform["position"], transform["rotation"], transform["scale"][0])
    walkable["ceiling"] = ceiling_heights(splats["xyz"], splats["weight"], walkable)
    path.write_text(json.dumps(walkable), encoding="utf8")
    heights = np.frombuffer(base64.b64decode(walkable["ceiling"]["heights"]), "<i2") / 100
    print("ceiling height, lowest / middle / highest:", *np.percentile(heights, [0, 50, 100]).round(2))


if __name__ == "__main__":
    main()
