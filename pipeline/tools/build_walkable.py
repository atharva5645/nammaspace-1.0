"""Work out where a visitor can walk in a Gaussian splat, and write walkable.json.

The viewer uses the result for wall collision, click-to-walk and routes to POIs.

How it works, all in the viewer's world space (Y up, after the scene transform):
  1. Floor:   fit the lowest well-supported plane below the camera. It may slope.
  2. Scale:   the camera is taken to be 1.6 m above the floor, unless that would make the
              ceiling lower than 2.4 m. Pass --units-per-metre when you know the scale.
  3. Grid:    10 cm cells. A cell is blocked when enough splat surface lies between
              ankle and head height, and floor when surface lies at floor level.
  4. Steps:   in rooms with stairs, tiers or a stage, the floor is followed outward from the
              camera, one climbable step at a time, and its height is stored per 25 cm square.
  5. Gaps:    where no floor was scanned, open space that can be seen from the camera and
              ends at an obstacle is assumed to be floor, and reported as assumed.
  6. Result:  floor minus obstacles (grown by a body radius), keeping the part the
              camera stands in.

Splats are weighted by opacity x area, not filtered by opacity: MCMC training paints solid
walls with many faint splats, so an "opacity > 0.5" rule would discard most of the room.

This is an estimate from a scan. Glass, mirrors and unscanned floor are not detected
reliably, so check the preview image before relying on a map.

  python pipeline/tools/build_walkable.py scene.sog walkable.json --camera 0,1.62,0 \
      --position 0.28,0.02,0 --rotation 0,0,10 --preview walkable.png
"""
from __future__ import annotations

import argparse
import base64
import heapq
import json
import sys
import tempfile
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).resolve().parent))
from clean_splat import _splat_transform, read_ply  # noqa: E402

CELL_M = 0.1
EYE_M = 1.6
MIN_CEILING_M = 2.4
BODY_RADIUS_M = 0.2
ANKLE_M, HEAD_M = 0.25, 1.7
FLOOR_BAND_M = 0.2
MAX_TILT_DEG = 25
TILE_M = 0.25          # floor heights are measured per square of this size
STEP_M = 0.25          # highest step a visitor climbs; seats and stage edges are higher
MIN_STEPPED_M = 0.25   # a floor varying less than this is stored as one plane


def load_splats(path: Path, position, rotation_deg, scale: float) -> dict:
    """World-space centres, flat-side normals and surface weight of every finite splat."""
    if path.suffix.lower() == ".ply":
        _, names, d = read_ply(path)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            ply = Path(tmp) / "scene.ply"
            _splat_transform([path, ply])
            _, names, d = read_ply(ply)
    col = {n: i for i, n in enumerate(names)}
    d = d[np.isfinite(d).all(axis=1)]
    # PlayCanvas Euler angles are X, then Y, then Z about fixed axes
    rot = Rotation.from_euler("xyz", rotation_deg, degrees=True)
    xyz = rot.apply(d[:, [col["x"], col["y"], col["z"]]] * scale) + np.asarray(position, float)
    size = np.exp(d[:, [col["scale_0"], col["scale_1"], col["scale_2"]]].astype(float)) * scale
    quat = d[:, [col["rot_1"], col["rot_2"], col["rot_3"], col["rot_0"]]].astype(float)
    quat[np.linalg.norm(quat, axis=1) < 1e-9] = [0, 0, 0, 1]
    axes = (rot * Rotation.from_quat(quat)).as_matrix()
    normal = axes[np.arange(len(d)), :, size.argmin(axis=1)]
    s = np.sort(size, axis=1)
    area = np.pi * s[:, 1] * s[:, 2]
    alpha = 1 / (1 + np.exp(-np.clip(d[:, col["opacity"]], -50, 50)))
    return {"xyz": xyz, "normal": normal, "flat": s[:, 0] < 0.5 * s[:, 1],
            # a few huge splats must not outvote thousands of normal ones
            "weight": alpha * np.minimum(area, np.percentile(area, 95))}


def fit_floor(s: dict, camera: np.ndarray, seed: int = 0) -> tuple[np.ndarray, float]:
    """Floor as y = a*x + b*z + c, and the share of upward-facing surface below eye level on it."""
    xyz, up = s["xyz"], np.abs(s["normal"][:, 1])
    lo, hi = np.percentile(xyz, [2, 98], axis=0)
    inside = ((xyz >= lo) & (xyz <= hi)).all(axis=1)
    pick = inside & s["flat"] & (up > np.cos(np.radians(MAX_TILT_DEG + 10))) & (xyz[:, 1] < camera[1])
    every = pts, w, normals = xyz[pick], s["weight"][pick], s["normal"][pick]
    if len(pts) < 200:
        raise ValueError("No floor found below the camera. Check the scene transform and camera.")
    tol = 0.012 * float(np.linalg.norm(hi - lo))
    rng = np.random.default_rng(seed)
    if len(pts) > 30000:
        idx = rng.choice(len(pts), 30000, replace=False)
        pts, w, normals = pts[idx], w[idx], normals[idx]

    def lying_on(plane):  # splats whose flat side faces the same way as the plane
        n = np.array([-plane[0], 1.0, -plane[1]])
        return np.abs(normals @ (n / np.linalg.norm(n))) > np.cos(np.radians(10))

    p = w / w.sum()
    best, plane = -np.inf, None
    for tri in pts[rng.choice(len(pts), (2500, 3), p=p)]:
        n = np.cross(tri[1] - tri[0], tri[2] - tri[0])
        length = np.linalg.norm(n)
        if length < 1e-9 or abs(n[1]) / length < np.cos(np.radians(MAX_TILT_DEG)):
            continue
        a, b = -n[0] / n[1], -n[2] / n[1]
        c = tri[0, 1] - a * tri[0, 0] - b * tri[0, 2]
        h = pts[:, 1] - (a * pts[:, 0] + b * pts[:, 2] + c)
        score = w[lying_on((a, b)) & (np.abs(h) < tol)].sum()
        if score > best and a * camera[0] + b * camera[2] + c < camera[1]:
            best, plane = score, np.array([a, b, c])
    if plane is None:
        raise ValueError("No level surface found below the camera.")
    for _ in range(3):  # refine on the inliers
        h = pts[:, 1] - (pts[:, [0, 2]] @ plane[:2] + plane[2])
        k = (np.abs(h) < tol) & lying_on(plane)
        A = np.column_stack([pts[k][:, [0, 2]], np.ones(k.sum())]) * np.sqrt(w[k])[:, None]
        plane = np.linalg.lstsq(A, pts[k, 1] * np.sqrt(w[k]), rcond=None)[0]

    # The strongest plane gives the slope, but may be a table top: those scan better than the
    # floor under them. Surfaces parallel to it are compared by how widely they spread, and
    # the lowest one that spreads at least half as far as the widest is the floor.
    # Splats are counted here rather than weighted: a shiny or plain floor is scanned faintly.
    pts, w, normals = every
    lying = lying_on(plane)
    q, qw = pts[lying], w[lying]
    h = q[:, 1] - q[:, [0, 2]] @ plane[:2]
    tile = 4 * tol
    key = np.floor((q[:, 0] - lo[0]) / tile).astype(int) * 10_000 + np.floor((q[:, 2] - lo[2]) / tile).astype(int)
    key = np.unique(key, return_inverse=True)[1].ravel()
    eye = camera[1] - camera[[0, 2]] @ plane[:2]
    offsets = np.arange(h.min(), eye - 2 * tol, tol / 2)
    if not len(offsets):
        raise ValueError("No level surface found below the camera.")
    spread = np.array([(np.bincount(key[np.abs(h - c) < tol]) >= 3).sum() for c in offsets], float)
    spread = ndimage.uniform_filter1d(spread, 3)
    if spread.max() == 0:
        raise ValueError("No level surface found below the camera.")
    i = int(np.argmax(spread >= 0.5 * spread.max()))
    while i + 1 < len(spread) and spread[i + 1] > spread[i]:
        i += 1
    near = np.abs(h - offsets[i]) < tol
    order = np.argsort(h[near])
    cum = np.cumsum(qw[near][order])
    plane[2] = h[near][order][np.searchsorted(cum, cum[-1] / 2)]
    return plane, float(qw[np.abs(h - plane[2]) < tol].sum() / w.sum())


def climb_floor(xyz: np.ndarray, h: np.ndarray, level: np.ndarray, weight: np.ndarray, unit: float,
                camera: np.ndarray, start_h: float, path: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray] | None:
    """Floor height per tile (metres above the fitted plane) and the grid's corner, or None when flat.

    Spreads out from below the camera over level surfaces, gentlest steps first, and never
    climbs more than one step at a time. Tiles it cannot reach take the nearest floor's height.
    `path` holds the filming positions (x, height in metres above the plane, z): someone stood
    there, so the level surface 1-2 m below each of them is floor too.
    """
    tile, bin_m, low, bins = TILE_M * unit, 0.05, -5.0, 200
    near = level & (np.abs(h - start_h) < 4)
    if near.sum() < 200:
        return None
    lo, hi = np.percentile(xyz[near][:, [0, 2]], [0.5, 99.5], axis=0)
    lo, hi = np.minimum(lo, camera[[0, 2]]) - 2 * tile, np.maximum(hi, camera[[0, 2]]) + 2 * tile
    cols, rows = np.ceil((hi - lo) / tile).astype(int).tolist()
    if cols * rows > 200_000:
        return None
    ix = np.floor((xyz[:, 0] - lo[0]) / tile).astype(int)
    iz = np.floor((xyz[:, 2] - lo[1]) / tile).astype(int)
    ih = np.floor((h - low) / bin_m).astype(int)
    k = level & (ix >= 0) & (ix < cols) & (iz >= 0) & (iz < rows) & (ih >= 0) & (ih < bins)
    cover = np.bincount((iz[k] * cols + ix[k]) * bins + ih[k], weight[k], rows * cols * bins)
    cover = ndimage.uniform_filter1d(cover.reshape(rows, cols, bins) / tile ** 2, 3, axis=2) * 3
    surface = (cover > 0.1) & (cover >= ndimage.maximum_filter1d(cover, 5, axis=2))
    heights = low + (np.arange(bins) + 0.5) * bin_m

    def follow(z, x, from_h):  # the level surface in this tile closest to the height we come from
        options = heights[surface[z, x]]
        options = options[np.abs(options - from_h) <= STEP_M]
        return options[np.argmin(np.abs(options - from_h))] if len(options) else None

    floor = np.full((rows, cols), np.nan)
    cz, cx = int((camera[2] - lo[1]) / tile), int((camera[0] - lo[0]) / tile)
    queue = [(0.0, z, x, start_h) for z in range(cz - 4, cz + 5) for x in range(cx - 4, cx + 5)
             if 0 <= z < rows and 0 <= x < cols]
    for px, ph, pz in (path if path is not None else ()):
        z, x = int((pz - lo[1]) / tile), int((px - lo[0]) / tile)
        if 0 <= z < rows and 0 <= x < cols:
            below = surface[z, x] & (heights < ph - 1.0) & (heights > ph - 2.0)
            if below.any():  # the strongest one, as steps and rails nearby are scanned less well
                queue.append((0.0, z, x, float(heights[np.argmax(np.where(below, cover[z, x], 0))])))
    heapq.heapify(queue)
    while queue:
        _, z, x, from_h = heapq.heappop(queue)
        if not np.isnan(floor[z, x]):
            continue
        here = follow(z, x, from_h)
        if here is None:
            continue
        floor[z, x] = here
        for dz, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            a, b = z + dz, x + dx
            if 0 <= a < rows and 0 <= b < cols and np.isnan(floor[a, b]):
                ahead = follow(a, b, here)
                if ahead is not None:
                    heapq.heappush(queue, (abs(ahead - here), a, b, here))
    reached = ~np.isnan(floor)
    if reached.sum() < 20 or np.ptp(np.percentile(floor[reached], [5, 95])) < MIN_STEPPED_M:
        return None
    nearest = ndimage.distance_transform_edt(~reached, return_distances=False, return_indices=True)
    return ndimage.median_filter(floor[tuple(nearest)], 3), lo


def estimate_scale(heights: np.ndarray, weight: np.ndarray, camera_height: float) -> tuple[float, str]:
    """Scene units per metre."""
    above = heights > 0
    order = np.argsort(heights[above])
    cum = np.cumsum(weight[above][order])
    ceiling = float(heights[above][order][np.searchsorted(cum, 0.97 * cum[-1])])
    by_eye, by_ceiling = camera_height / EYE_M, ceiling / MIN_CEILING_M
    return (by_eye, "camera at 1.6 m") if by_eye <= by_ceiling else (by_ceiling, "ceiling at 2.4 m")


def visible_space(obstacle: np.ndarray, cz: int, cx: int, max_m: float = 40.0) -> np.ndarray:
    """Cells crossed by sight lines from the camera that end at an obstacle.

    Sight lines that leave the scan without hitting anything are ignored, so a missing
    wall does not turn the outside into floor.
    """
    rows, cols = obstacle.shape
    angles = np.linspace(0, 2 * np.pi, 2880, endpoint=False)
    steps = np.arange(0, max_m / CELL_M, 0.5)
    z = np.floor(cz + 0.5 + np.outer(np.sin(angles), steps)).astype(int)
    x = np.floor(cx + 0.5 + np.outer(np.cos(angles), steps)).astype(int)
    inside = (z >= 0) & (z < rows) & (x >= 0) & (x < cols)
    hit = np.zeros(z.shape, bool)
    hit[inside] = obstacle[z[inside], x[inside]]
    ends = hit.any(axis=1)
    before = np.cumsum(hit, axis=1) == 0
    keep = before & inside & ends[:, None]
    seen = np.zeros_like(obstacle)
    seen[z[keep], x[keep]] = True
    return seen


def build(s: dict, camera, units_per_metre: float | None = None, obstacle_cover: float = 0.12,
          floor_cover: float = 0.08, max_assumed: float = 0.6, path: np.ndarray | None = None) -> dict:
    """`path`: filming positions in viewer space. Whoever filmed walked there, so it counts as open floor."""
    camera = np.asarray(camera, float)
    plane, support = fit_floor(s, camera)
    xyz, w = s["xyz"], s["weight"]
    height = xyz[:, 1] - (xyz[:, [0, 2]] @ plane[:2] + plane[2])
    cam_h = float(camera[1] - (camera[[0, 2]] @ plane[:2] + plane[2]))
    unit, source = (units_per_metre, "given") if units_per_metre else estimate_scale(height, w, cam_h)
    cell = CELL_M * unit
    h = height / unit

    level = np.abs(s["normal"][:, 1]) > np.cos(np.radians(30))
    # Stairs and tiers look like one slope to the plane fit, so steps are measured from true level
    base = np.array([0.0, 0.0, camera[1] - cam_h])
    level_h = (xyz[:, 1] - base[2]) / unit
    walked = None
    if path is not None and len(path):
        path = np.asarray(path, float)
        walked = np.column_stack([path[:, 0], (path[:, 1] - base[2]) / unit, path[:, 2]])
    stepped = climb_floor(xyz, level_h, level, w, unit, camera, cam_h / unit - EYE_M, walked)
    if stepped:
        tiles, corner = stepped
        h, plane = level_h, base

        def step_height(x, z):
            col = np.clip(np.floor((x - corner[0]) / (TILE_M * unit)).astype(int), 0, tiles.shape[1] - 1)
            row = np.clip(np.floor((z - corner[1]) / (TILE_M * unit)).astype(int), 0, tiles.shape[0] - 1)
            return tiles[row, col]

        h = h - step_height(xyz[:, 0], xyz[:, 2])  # from here on, height above the local floor

    band = (h > -FLOOR_BAND_M) & (h < HEAD_M)
    lo, hi = np.percentile(xyz[band][:, [0, 2]], [0.5, 99.5], axis=0)
    lo, hi = np.minimum(lo, camera[[0, 2]]) - 2 * cell, np.maximum(hi, camera[[0, 2]]) + 2 * cell
    cols, rows = (np.ceil((hi - lo) / cell).astype(int)).tolist()
    if cols * rows > 4_000_000:
        raise ValueError(f"Map would be {cols} x {rows} cells. Pass --units-per-metre to set the scale.")
    ix = np.floor((xyz[:, 0] - lo[0]) / cell).astype(int)
    iz = np.floor((xyz[:, 2] - lo[1]) / cell).astype(int)
    on = (ix >= 0) & (ix < cols) & (iz >= 0) & (iz < rows)

    def cover(mask):  # surface area in each cell, as a multiple of the cell's own area
        k = on & mask
        grid = np.bincount(iz[k] * cols + ix[k], w[k], rows * cols).reshape(rows, cols)
        return ndimage.gaussian_filter(grid / cell ** 2, 0.6)

    solid = cover((h > ANKLE_M) & (h < HEAD_M))
    # Single faint cells are usually floaters; single strong ones are posts and table legs
    obstacle = ndimage.binary_opening(solid > obstacle_cover, np.ones((2, 2))) | (solid > 4 * obstacle_cover)
    floor = ndimage.binary_closing(np.pad(cover(np.abs(h) < FLOOR_BAND_M) > floor_cover, 4), iterations=3)[4:-4, 4:-4]

    if path is not None and len(path):
        # Haze or a misread seat must not block a spot someone stood on while filming
        trail = np.zeros((rows, cols), bool)
        tz, tx = np.floor((path[:, 2] - lo[1]) / cell).astype(int), np.floor((path[:, 0] - lo[0]) / cell).astype(int)
        ok = (tz >= 0) & (tz < rows) & (tx >= 0) & (tx < cols)
        trail[tz[ok], tx[ok]] = True
        trail = ndimage.binary_dilation(trail, iterations=3)
        obstacle, floor = obstacle & ~trail, floor | trail

    # Distance from every free cell to the nearest obstacle, in metres
    clear = ndimage.distance_transform_edt(~obstacle) * CELL_M if obstacle.any() else np.full(obstacle.shape, 9.0)
    cz, cx = int((camera[2] - lo[1]) / cell), int((camera[0] - lo[0]) / cell)
    assumed = visible_space(obstacle, cz, cx) & ~floor
    floor = floor | assumed
    walk = floor & (clear > BODY_RADIUS_M)
    walk = ndimage.binary_opening(walk, iterations=1)
    parts, n = ndimage.label(walk)
    if not n:
        raise ValueError("No walkable floor found.")
    zz, xx = np.nonzero(walk)
    sizes = np.bincount(parts.ravel())
    near = np.hypot(zz - cz, xx - cx) * CELL_M <= 1.0
    ids = np.unique(parts[zz[near], xx[near]]) if near.any() else np.arange(1, n + 1)
    walk = parts == ids[np.argmax(sizes[ids])]

    seen = float((floor & ~obstacle).sum())
    warnings = []
    if not near.any():
        warnings.append("The start camera is not over walkable floor; the largest area was used.")
    if support < 0.15:
        warnings.append("Little floor was captured, so the map may be incomplete.")
    if walk.sum() < 0.5 * seen:
        warnings.append("Part of the visible floor is cut off from the start point.")
    guessed = float((walk & assumed).sum()) / walk.sum()
    if guessed > max_assumed:
        raise ValueError(f"{guessed:.0%} of the map would be guesswork because the floor was not scanned. "
                         "Recapture with the floor in view, or raise --max-assumed to accept it.")
    if guessed > 0.1:
        warnings.append(f"{guessed:.0%} of the walkable area has no scanned floor and was assumed from line of sight.")
    tilt = float(np.degrees(np.arctan(np.hypot(plane[0], plane[1]))))
    if tilt > 3 and not stepped:
        warnings.append(f"The floor slopes {tilt:.1f} degrees. The scene transform is probably not level.")
    levels = {}
    if stepped:
        size = TILE_M * unit
        lc, lr = int(np.ceil(cols * cell / size)), int(np.ceil(rows * cell / size))
        gx, gz = np.meshgrid(lo[0] + (np.arange(lc) + 0.5) * size, lo[1] + (np.arange(lr) + 0.5) * size)
        y = gx * plane[0] + gz * plane[1] + plane[2] + step_height(gx, gz) * unit
        levels = {"levels": {"cell": round(float(size), 6), "cols": lc, "rows": lr,
                             "heights": base64.b64encode(np.round(y * 100).astype("<i2").tobytes()).decode()}}
    return {
        "version": 1,
        "origin": [round(float(lo[0]), 5), round(float(lo[1]), 5)],
        "cell": round(float(cell), 6), "cols": cols, "rows": rows,
        "floor": [round(float(v), 6) for v in plane], **levels,
        "unitsPerMetre": round(float(unit), 5),
        "walkable": base64.b64encode(np.packbits(walk.ravel()).tobytes()).decode(),
        "report": {"walkable_m2": round(float(walk.sum()) * CELL_M ** 2, 1),
                   "camera_height_m": round(cam_h / unit, 2), "scale_source": source,
                   "floor_support": round(support, 2), "assumed_share": round(guessed, 2), "floor_tilt_deg": round(tilt, 1), "stepped": bool(stepped),
                   "warnings": warnings},
        "_preview": (walk, floor, obstacle, (cz, cx)),
    }


def save(result: dict, out: Path, preview: Path | None = None) -> dict:
    result = dict(result)
    walk, floor, obstacle, (cz, cx) = result.pop("_preview")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result), encoding="utf-8")
    if preview:
        import cv2
        img = np.full(walk.shape + (3,), 30, np.uint8)
        img[floor], img[obstacle], img[walk] = (90, 90, 90), (60, 60, 200), (90, 190, 90)
        img = cv2.resize(img, None, fx=6, fy=6, interpolation=cv2.INTER_NEAREST)
        cv2.circle(img, (cx * 6 + 3, cz * 6 + 3), 7, (0, 220, 255), -1)
        cv2.imwrite(str(preview), img)
    return result


def vec3(text: str) -> list[float]:
    values = [float(v) for v in text.split(",")]
    if len(values) != 3:
        raise argparse.ArgumentTypeError("expected three numbers: x,y,z")
    return values


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src", type=Path, help="the splat the viewer loads (.sog or .ply)")
    ap.add_argument("out", type=Path, help="walkable.json to write")
    ap.add_argument("--camera", type=vec3, required=True, help="start camera x,y,z from the scene config")
    ap.add_argument("--position", type=vec3, default=[0, 0, 0], help="scene transform position")
    ap.add_argument("--rotation", type=vec3, default=[0, 0, 0], help="scene transform rotation, degrees")
    ap.add_argument("--scale", type=float, default=1.0, help="scene transform scale (uniform)")
    ap.add_argument("--units-per-metre", type=float, help="scene units in one metre, if known")
    ap.add_argument("--obstacle-cover", type=float, default=0.12, help="raise if open floor is blocked by haze")
    ap.add_argument("--floor-cover", type=float, default=0.08, help="lower if real floor is missing")
    ap.add_argument("--max-assumed", type=float, default=0.6, help="refuse maps with a larger unscanned share")
    ap.add_argument("--preview", type=Path, help="also write a top-down .png (green = walkable, red = obstacle)")
    a = ap.parse_args()
    try:
        result = build(load_splats(a.src, a.position, a.rotation, a.scale), a.camera,
                       a.units_per_metre, a.obstacle_cover, a.floor_cover, a.max_assumed)
    except ValueError as error:
        sys.exit(str(error))
    print(json.dumps(save(result, a.out, a.preview)["report"], indent=2))


if __name__ == "__main__":
    main()
