"""Pure-Python 2D-to-3D object tag lifting from COLMAP sparse/dense outputs."""

from __future__ import annotations

import hashlib
import json
import math
import struct
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping, Sequence

import jsonschema
import numpy as np

SCHEMA_3D_PATH = Path(__file__).resolve().parents[1] / "contracts" / "object_tags_3d.schema.json"

_PLY_SCALARS: dict[str, tuple[str, int]] = {
    "char": ("b", 1),
    "int8": ("b", 1),
    "uchar": ("B", 1),
    "uint8": ("B", 1),
    "short": ("h", 2),
    "int16": ("h", 2),
    "ushort": ("H", 2),
    "uint16": ("H", 2),
    "int": ("i", 4),
    "int32": ("i", 4),
    "uint": ("I", 4),
    "uint32": ("I", 4),
    "float": ("f", 4),
    "float32": ("f", 4),
    "double": ("d", 8),
    "float64": ("d", 8),
}


@dataclass(frozen=True)
class ColmapCamera:
    camera_id: int
    model: str
    width: int
    height: int
    params: tuple[float, ...]


@dataclass(frozen=True)
class ColmapImage:
    image_id: int
    qvec: tuple[float, float, float, float]
    tvec: tuple[float, float, float]
    camera_id: int
    name: str
    tracked_point3d_ids: frozenset[int]


@dataclass(frozen=True)
class ColmapPoint3D:
    point3d_id: int
    xyz: tuple[float, float, float]


@dataclass
class ViewObservation:
    detection_id: str
    image_id: str
    canonical_label: str
    confidence_2d: float
    points_3d: np.ndarray  # (K, 3)
    centroid: np.ndarray  # (3,)
    box_min: np.ndarray  # (3,)
    box_max: np.ndarray  # (3,)


@lru_cache(maxsize=1)
def _load_3d_schema() -> dict[str, Any]:
    return json.loads(SCHEMA_3D_PATH.read_text(encoding="utf-8"))


def validate_object_tags_3d_document(document: Mapping[str, Any]) -> None:
    """Validate an object_tags_3d.json payload against object_tags_3d.schema.json."""
    jsonschema.validate(instance=dict(document), schema=_load_3d_schema())


def parse_colmap_cameras_txt(path: Path) -> dict[int, ColmapCamera]:
    """Parse COLMAP cameras.txt into {camera_id: ColmapCamera}."""
    cameras: dict[int, ColmapCamera] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        parts = stripped.split()
        if len(parts) < 5:
            raise ValueError(f"Malformed COLMAP camera line: {stripped}")
        cam_id = int(parts[0])
        model = parts[1]
        width = int(parts[2])
        height = int(parts[3])
        params = tuple(float(v) for v in parts[4:])
        cameras[cam_id] = ColmapCamera(cam_id, model, width, height, params)
    return cameras


def parse_colmap_images_txt(path: Path) -> dict[str, ColmapImage]:
    """Parse COLMAP images.txt into {image_name: ColmapImage}."""
    lines = path.read_text(encoding="utf-8").splitlines()
    images: dict[str, ColmapImage] = {}
    idx = 0
    while idx < len(lines):
        row = lines[idx].strip()
        idx += 1
        if not row or row.startswith("#"):
            continue
        fields = row.split(maxsplit=9)
        if len(fields) != 10:
            raise ValueError(f"Malformed COLMAP image line: {row}")
        if idx >= len(lines) or lines[idx].lstrip().startswith("#"):
            raise ValueError(f"Missing 2D points row for image {fields[9]}")
        obs_tokens = lines[idx].split()
        idx += 1
        if len(obs_tokens) % 3 != 0:
            raise ValueError(f"Malformed COLMAP observations row for image {fields[9]}")
        tracked: set[int] = set()
        for off in range(0, len(obs_tokens), 3):
            pid = int(obs_tokens[off + 2])
            if pid >= 0:
                tracked.add(pid)
        img = ColmapImage(
            image_id=int(fields[0]),
            qvec=(float(fields[1]), float(fields[2]), float(fields[3]), float(fields[4])),
            tvec=(float(fields[5]), float(fields[6]), float(fields[7])),
            camera_id=int(fields[8]),
            name=fields[9],
            tracked_point3d_ids=frozenset(tracked),
        )
        images[img.name] = img
    return images


def parse_colmap_points3d_txt(path: Path) -> tuple[np.ndarray, dict[int, int]]:
    """Parse COLMAP points3D.txt into (xyz (N,3), {point3D_id: row_index})."""
    coords: list[tuple[float, float, float]] = []
    id_to_index: dict[int, int] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        parts = stripped.split()
        if len(parts) < 8:
            raise ValueError(f"Malformed COLMAP point3D line: {stripped}")
        pid = int(parts[0])
        id_to_index[pid] = len(coords)
        coords.append((float(parts[1]), float(parts[2]), float(parts[3])))
    if not coords:
        return np.zeros((0, 3), dtype=np.float64), {}
    return np.asarray(coords, dtype=np.float64), id_to_index


def parse_ply_vertices(path: Path, *, max_points: int = 100_000) -> np.ndarray:
    """Parse XYZ vertices from an ASCII or binary_little_endian PLY file."""
    with path.open("rb") as stream:
        header_lines: list[str] = []
        while True:
            raw = stream.readline()
            if not raw:
                raise ValueError("Invalid PLY header: missing end_header")
            decoded = raw.decode("ascii", errors="strict").rstrip("\r\n")
            header_lines.append(decoded)
            if decoded == "end_header":
                break
        data_offset = stream.tell()

        fmt = None
        vertex_count = 0
        in_vertex = False
        props: list[tuple[str, str]] = []
        for line in header_lines:
            tokens = line.split()
            if not tokens:
                continue
            if tokens[0] == "format" and len(tokens) >= 2:
                fmt = tokens[1]
            elif tokens[0] == "element" and len(tokens) >= 3:
                in_vertex = tokens[1] == "vertex"
                if in_vertex:
                    vertex_count = int(tokens[2])
            elif tokens[0] == "property" and in_vertex and len(tokens) == 3:
                props.append((tokens[1], tokens[2]))

        if vertex_count <= 0 or not props:
            return np.zeros((0, 3), dtype=np.float64)
        prop_names = [name for _, name in props]
        if not all(axis in prop_names for axis in ("x", "y", "z")):
            return np.zeros((0, 3), dtype=np.float64)
        ix, iy, iz = prop_names.index("x"), prop_names.index("y"), prop_names.index("z")
        stride_step = max(1, math.ceil(vertex_count / max(1, max_points)))

        if fmt == "ascii":
            stream.seek(data_offset)
            pts: list[tuple[float, float, float]] = []
            for idx in range(vertex_count):
                row = stream.readline().decode("ascii", errors="strict").strip().split()
                if idx % stride_step == 0 and len(row) >= len(props):
                    pts.append((float(row[ix]), float(row[iy]), float(row[iz])))
            return np.asarray(pts, dtype=np.float64) if pts else np.zeros((0, 3), dtype=np.float64)

        if fmt == "binary_little_endian":
            fmt_chars = "<" + "".join(_PLY_SCALARS[ptype][0] for ptype, _ in props)
            row_struct = struct.Struct(fmt_chars)
            row_bytes = row_struct.size
            stream.seek(data_offset)
            raw_bytes = stream.read(vertex_count * row_bytes)
            if len(raw_bytes) < vertex_count * row_bytes:
                raise ValueError("Truncated binary PLY vertex block")
            pts = []
            for idx in range(0, vertex_count, stride_step):
                values = row_struct.unpack_from(raw_bytes, idx * row_bytes)
                pts.append((float(values[ix]), float(values[iy]), float(values[iz])))
            return np.asarray(pts, dtype=np.float64) if pts else np.zeros((0, 3), dtype=np.float64)

    raise ValueError(f"Unsupported PLY format: {fmt!r}")


def qvec_to_rotmat(qvec: Sequence[float]) -> np.ndarray:
    """Convert COLMAP world-to-camera unit quaternion (qw, qx, qy, qz) to 3x3 R."""
    qw, qx, qy, qz = (float(v) for v in qvec)
    norm = math.sqrt(qw * qw + qx * qx + qy * qy + qz * qz)
    if norm <= 1e-12:
        raise ValueError("Zero-norm quaternion in COLMAP pose")
    qw, qx, qy, qz = qw / norm, qx / norm, qy / norm, qz / norm
    return np.array(
        [
            [1.0 - 2.0 * (qy * qy + qz * qz), 2.0 * (qx * qy - qz * qw), 2.0 * (qx * qz + qy * qw)],
            [2.0 * (qx * qy + qz * qw), 1.0 - 2.0 * (qx * qx + qz * qz), 2.0 * (qy * qz - qx * qw)],
            [2.0 * (qx * qz - qy * qw), 2.0 * (qy * qz + qx * qw), 1.0 - 2.0 * (qx * qx + qy * qy)],
        ],
        dtype=np.float64,
    )


def world_to_camera_center(qvec: Sequence[float], tvec: Sequence[float]) -> np.ndarray:
    """Convert COLMAP world-to-camera (qvec, tvec) to world camera center C = -R^T t."""
    rot = qvec_to_rotmat(qvec)
    t = np.asarray(tvec, dtype=np.float64)
    return -rot.T @ t


def project_world_points(
    points_world: np.ndarray,
    camera: ColmapCamera,
    qvec: Sequence[float],
    tvec: Sequence[float],
) -> tuple[np.ndarray, np.ndarray, np.ndarray, str | None]:
    """Project (N,3) world points into COLMAP pixel coords.

    Returns `(uv_pixels (M,2), depths (M,), valid_indices (M,), warning_or_none)`.
    """
    if len(points_world) == 0:
        return np.zeros((0, 2), dtype=np.float64), np.zeros((0,), dtype=np.float64), np.zeros((0,), dtype=np.int64), None

    rot = qvec_to_rotmat(qvec)
    t = np.asarray(tvec, dtype=np.float64)
    cam_pts = (points_world @ rot.T) + t
    depths = cam_pts[:, 2]
    valid_mask = depths > 1e-6
    if not np.any(valid_mask):
        return np.zeros((0, 2), dtype=np.float64), np.zeros((0,), dtype=np.float64), np.zeros((0,), dtype=np.int64), None

    valid_idx = np.flatnonzero(valid_mask)
    z = depths[valid_idx]
    xn = cam_pts[valid_idx, 0] / z
    yn = cam_pts[valid_idx, 1] / z
    r2 = xn * xn + yn * yn
    warning: str | None = None

    model = camera.model.upper()
    params = camera.params
    if model == "SIMPLE_PINHOLE" and len(params) >= 3:
        f, cx, cy = params[0], params[1], params[2]
        u = f * xn + cx
        v = f * yn + cy
    elif model == "PINHOLE" and len(params) >= 4:
        fx, fy, cx, cy = params[0], params[1], params[2], params[3]
        u = fx * xn + cx
        v = fy * yn + cy
    elif model == "SIMPLE_RADIAL" and len(params) >= 4:
        f, cx, cy, k1 = params[0], params[1], params[2], params[3]
        dist = 1.0 + k1 * r2
        u = f * (xn * dist) + cx
        v = f * (yn * dist) + cy
    elif model == "RADIAL" and len(params) >= 5:
        f, cx, cy, k1, k2 = params[0], params[1], params[2], params[3], params[4]
        dist = 1.0 + k1 * r2 + k2 * (r2 * r2)
        u = f * (xn * dist) + cx
        v = f * (yn * dist) + cy
    elif model == "OPENCV" and len(params) >= 8:
        fx, fy, cx, cy, k1, k2, p1, p2 = params[:8]
        dist = 1.0 + k1 * r2 + k2 * (r2 * r2)
        xd = xn * dist + 2.0 * p1 * xn * yn + p2 * (r2 + 2.0 * xn * xn)
        yd = yn * dist + p1 * (r2 + 2.0 * yn * yn) + 2.0 * p2 * xn * yn
        u = fx * xd + cx
        v = fy * yd + cy
    else:
        warning = f"Unsupported COLMAP camera model {camera.model!r}; using pinhole approximation."
        fx = params[0] if params else float(max(camera.width, camera.height))
        fy = params[1] if len(params) > 3 and "PINHOLE" in model else fx
        cx = params[1] if len(params) == 3 else (params[2] if len(params) >= 4 else camera.width / 2.0)
        cy = params[2] if len(params) == 3 else (params[3] if len(params) >= 4 else camera.height / 2.0)
        u = fx * xn + cx
        v = fy * yn + cy

    uv = np.column_stack((u, v))
    return uv, z, valid_idx, warning


def colmap_pixels_to_tag_norm(
    uv_pixels: np.ndarray,
    *,
    colmap_width: int,
    colmap_height: int,
    tag_width: int,
    tag_height: int,
    center_cropped: bool | None = None,
) -> np.ndarray:
    """Convert COLMAP pixel coords to [0, 1] coordinates in object_tags.json frame.

    `reconstruction/ingest.py` center-crops EXIF-corrected images to the common
    (min_width, min_height) before running COLMAP, whereas `object_tags.json`
    `bbox_norm` is relative to the uncropped EXIF-corrected `(tag_width, tag_height)`.
    """
    if len(uv_pixels) == 0:
        return uv_pixels.copy()
    if colmap_width <= 0 or colmap_height <= 0 or tag_width <= 0 or tag_height <= 0:
        raise ValueError("Image dimensions must be positive")

    use_crop = center_cropped
    if use_crop is None:
        # If tag image is at least as large as COLMAP image and aspect ratios differ,
        # infer center crop (matching ingest.py). If aspect ratios match cleanly, scale directly.
        same_size = tag_width == colmap_width and tag_height == colmap_height
        aspect_diff = abs((tag_width / float(tag_height)) - (colmap_width / float(colmap_height)))
        use_crop = (not same_size) and tag_width >= colmap_width and tag_height >= colmap_height and aspect_diff > 1e-3

    if use_crop:
        crop_left = (tag_width - colmap_width) / 2.0
        crop_top = (tag_height - colmap_height) / 2.0
        u_norm = (uv_pixels[:, 0] + crop_left) / float(tag_width)
        v_norm = (uv_pixels[:, 1] + crop_top) / float(tag_height)
    else:
        u_norm = uv_pixels[:, 0] / float(colmap_width)
        v_norm = uv_pixels[:, 1] / float(colmap_height)
    return np.column_stack((u_norm, v_norm))


def _points_in_polygon(points_xy: np.ndarray, polygon: Sequence[Sequence[float]]) -> np.ndarray:
    """Vectorized ray-casting point-in-polygon mask for (M,2) normalized coords."""
    n = len(polygon)
    inside = np.zeros(len(points_xy), dtype=bool)
    if n < 3 or len(points_xy) == 0:
        return inside
    px = points_xy[:, 0]
    py = points_xy[:, 1]
    j = n - 1
    for i in range(n):
        xi, yi = float(polygon[i][0]), float(polygon[i][1])
        xj, yj = float(polygon[j][0]), float(polygon[j][1])
        intersects = ((yi > py) != (yj > py)) & (
            px < (xj - xi) * (py - yi) / ((yj - yi) if abs(yj - yi) > 1e-12 else 1e-12) + xi
        )
        inside ^= intersects
        j = i
    return inside


def filter_foreground_depth_cluster(
    points_3d: np.ndarray,
    depths: np.ndarray,
    *,
    min_points: int = 8,
    mad_multiplier: float = 2.5,
) -> tuple[np.ndarray, np.ndarray]:
    """Select the nearest dominant 1D depth cluster and reject MAD outliers."""
    if len(points_3d) < min_points:
        return np.zeros((0, 3), dtype=np.float64), np.zeros((0,), dtype=np.float64)

    order = np.argsort(depths)
    d_sorted = depths[order]
    clusters: list[np.ndarray] = []
    start = 0
    for i in range(1, len(d_sorted)):
        gap_thresh = max(0.18 * d_sorted[i - 1], 0.25)
        if d_sorted[i] - d_sorted[i - 1] > gap_thresh:
            clusters.append(order[start:i])
            start = i
    clusters.append(order[start:])

    viable = [c for c in clusters if len(c) >= min_points]
    if not viable:
        return np.zeros((0, 3), dtype=np.float64), np.zeros((0,), dtype=np.float64)

    max_size = max(len(c) for c in viable)
    strong = [c for c in viable if len(c) >= max(min_points, int(math.ceil(0.35 * max_size)))]
    # Prefer nearest strong cluster so foreground objects beat background walls.
    chosen = min(strong, key=lambda c: float(np.median(depths[c])))

    cluster_depths = depths[chosen]
    med = float(np.median(cluster_depths))
    mad = float(np.median(np.abs(cluster_depths - med)))
    sigma = max(1.4826 * mad, 0.08 * med, 0.05)
    inliers = chosen[np.abs(cluster_depths - med) <= mad_multiplier * sigma]
    if len(inliers) < min_points:
        return np.zeros((0, 3), dtype=np.float64), np.zeros((0,), dtype=np.float64)
    return points_3d[inliers], depths[inliers]


def _aabb_iou_3d(min_a: np.ndarray, max_a: np.ndarray, min_b: np.ndarray, max_b: np.ndarray) -> float:
    inter_min = np.maximum(min_a, min_b)
    inter_max = np.minimum(max_a, max_b)
    inter_dims = np.maximum(0.0, inter_max - inter_min)
    inter_vol = float(np.prod(inter_dims))
    if inter_vol <= 0.0:
        return 0.0
    vol_a = float(np.prod(np.maximum(1e-6, max_a - min_a)))
    vol_b = float(np.prod(np.maximum(1e-6, max_b - min_b)))
    union = vol_a + vol_b - inter_vol
    return inter_vol / union if union > 0.0 else 0.0


def _merge_observations(
    observations: Sequence[ViewObservation],
    *,
    min_merge_distance: float = 0.65,
) -> list[list[ViewObservation]]:
    """Group same-label observations across views by 3D centroid proximity or box overlap."""
    by_label: dict[str, list[ViewObservation]] = {}
    for obs in observations:
        by_label.setdefault(obs.canonical_label, []).append(obs)

    groups: list[list[ViewObservation]] = []
    for label in sorted(by_label):
        items = by_label[label]
        n = len(items)
        visited = [False] * n
        for i in range(n):
            if visited[i]:
                continue
            queue = [i]
            visited[i] = True
            comp: list[ViewObservation] = []
            while queue:
                cur = queue.pop()
                comp.append(items[cur])
                diag_cur = float(np.linalg.norm(items[cur].box_max - items[cur].box_min))
                for nxt in range(n):
                    if visited[nxt]:
                        continue
                    dist = float(np.linalg.norm(items[cur].centroid - items[nxt].centroid))
                    diag_nxt = float(np.linalg.norm(items[nxt].box_max - items[nxt].box_min))
                    thresh = max(min_merge_distance, 0.85 * 0.5 * (diag_cur + diag_nxt))
                    overlap = _aabb_iou_3d(items[cur].box_min, items[cur].box_max, items[nxt].box_min, items[nxt].box_max)
                    if dist <= thresh or overlap >= 0.05:
                        visited[nxt] = True
                        queue.append(nxt)
            groups.append(comp)
    return groups


def lift_object_tags_to_3d(
    *,
    project_id: str,
    object_tags_doc: Mapping[str, Any],
    cameras_txt: Path,
    images_txt: Path,
    points3d_txt: Path,
    capture_ingest: Mapping[str, Any] | None = None,
    dense_ply_path: Path | None = None,
    source_tags_revision: int = 0,
    reconstruction_job_id: str | None = None,
    metric_scale_registered: bool = False,
    meters_per_unit: float | None = None,
    min_points_per_view: int = 8,
    min_merge_distance: float = 0.65,
) -> dict[str, Any]:
    """Lift 2D reviewed/proposed object tags to 3D instances in COLMAP space."""
    cameras = parse_colmap_cameras_txt(cameras_txt)
    colmap_images = parse_colmap_images_txt(images_txt)
    sparse_xyz, pid_to_idx = parse_colmap_points3d_txt(points3d_txt)
    warnings: list[str] = []

    if len(sparse_xyz) == 0:
        warnings.append("Sparse COLMAP model contains zero 3D points.")

    dense_xyz = np.zeros((0, 3), dtype=np.float64)
    dense_refined = False
    if dense_ply_path is not None and dense_ply_path.is_file():
        try:
            dense_xyz = parse_ply_vertices(dense_ply_path)
            dense_refined = len(dense_xyz) > 0
        except Exception as exc:
            warnings.append(f"Could not read dense surface PLY for refinement: {exc}")

    ingest_by_name: dict[str, Mapping[str, Any]] = {}
    if capture_ingest:
        for entry in capture_ingest.get("images", []):
            name = entry.get("image_name")
            if name:
                ingest_by_name[str(name)] = entry

    observations: list[ViewObservation] = []
    seen_cam_warnings: set[str] = set()

    for img_entry in object_tags_doc.get("images", []):
        image_id = str(img_entry["image_id"])
        detections = img_entry.get("detections", [])
        if not detections:
            continue
        col_img = colmap_images.get(image_id)
        if col_img is None:
            warnings.append(f"Image {image_id!r} was not registered in COLMAP images.txt; skipped.")
            continue
        camera = cameras.get(col_img.camera_id)
        if camera is None:
            warnings.append(f"Missing COLMAP camera {col_img.camera_id} for {image_id!r}; skipped.")
            continue

        ingest_entry = ingest_by_name.get(image_id)
        crop_flag = bool(ingest_entry.get("common_center_crop_applied")) if ingest_entry is not None else None
        tag_w = int(img_entry["width"])
        tag_h = int(img_entry["height"])

        # Project all sparse points once per image
        uv_sparse_px, depth_sparse, valid_sparse_idx, cam_warn = project_world_points(
            sparse_xyz, camera, col_img.qvec, col_img.tvec
        )
        if cam_warn and cam_warn not in seen_cam_warnings:
            seen_cam_warnings.add(cam_warn)
            warnings.append(cam_warn)
        uv_sparse_norm = colmap_pixels_to_tag_norm(
            uv_sparse_px,
            colmap_width=camera.width,
            colmap_height=camera.height,
            tag_width=tag_w,
            tag_height=tag_h,
            center_cropped=crop_flag,
        )
        tracked_rows = {pid_to_idx[pid] for pid in col_img.tracked_point3d_ids if pid in pid_to_idx}
        is_tracked_mask = np.asarray([int(idx) in tracked_rows for idx in valid_sparse_idx], dtype=bool)

        uv_dense_norm = np.zeros((0, 2), dtype=np.float64)
        depth_dense = np.zeros((0,), dtype=np.float64)
        valid_dense_idx = np.zeros((0,), dtype=np.int64)
        if len(dense_xyz) > 0:
            uv_dense_px, depth_dense, valid_dense_idx, _ = project_world_points(
                dense_xyz, camera, col_img.qvec, col_img.tvec
            )
            uv_dense_norm = colmap_pixels_to_tag_norm(
                uv_dense_px,
                colmap_width=camera.width,
                colmap_height=camera.height,
                tag_width=tag_w,
                tag_height=tag_h,
                center_cropped=crop_flag,
            )

        for det in detections:
            det_id = str(det["id"])
            label = str(det["canonical_label"])
            x0, y0, x1, y1 = (float(v) for v in det["bbox_norm"])
            poly = det.get("polygon_norm")

            def _inside_mask(uv_norm: np.ndarray) -> np.ndarray:
                if len(uv_norm) == 0:
                    return np.zeros((0,), dtype=bool)
                mask = (
                    (uv_norm[:, 0] >= x0)
                    & (uv_norm[:, 0] <= x1)
                    & (uv_norm[:, 1] >= y0)
                    & (uv_norm[:, 1] <= y1)
                )
                if poly and len(poly) >= 3:
                    poly_mask = np.zeros(len(uv_norm), dtype=bool)
                    idx_box = np.flatnonzero(mask)
                    if len(idx_box) > 0:
                        poly_mask[idx_box] = _points_in_polygon(uv_norm[idx_box], poly)
                    return poly_mask
                return mask

            sparse_in_det = _inside_mask(uv_sparse_norm)
            tracked_in_det = sparse_in_det & is_tracked_mask
            chosen_pts = np.zeros((0, 3), dtype=np.float64)

            if int(np.sum(tracked_in_det)) >= min_points_per_view:
                pts_t, depths_t = filter_foreground_depth_cluster(
                    sparse_xyz[valid_sparse_idx[tracked_in_det]],
                    depth_sparse[tracked_in_det],
                    min_points=min_points_per_view,
                )
                chosen_pts = pts_t
                depth_band = (float(np.min(depths_t)), float(np.max(depths_t))) if len(depths_t) else None
            else:
                depth_band = None

            if len(chosen_pts) < min_points_per_view and int(np.sum(sparse_in_det)) >= min_points_per_view:
                pts_s, depths_s = filter_foreground_depth_cluster(
                    sparse_xyz[valid_sparse_idx[sparse_in_det]],
                    depth_sparse[sparse_in_det],
                    min_points=min_points_per_view,
                )
                chosen_pts = pts_s
                if len(depths_s):
                    depth_band = (float(np.min(depths_s)), float(np.max(depths_s)))

            if len(dense_xyz) > 0:
                dense_in_det = _inside_mask(uv_dense_norm)
                if int(np.sum(dense_in_det)) >= min_points_per_view:
                    d_pts = dense_xyz[valid_dense_idx[dense_in_det]]
                    d_depths = depth_dense[dense_in_det]
                    if depth_band is not None:
                        band_mask = (d_depths >= depth_band[0] * 0.85) & (d_depths <= depth_band[1] * 1.15)
                        if int(np.sum(band_mask)) >= min_points_per_view:
                            d_pts, d_depths = d_pts[band_mask], d_depths[band_mask]
                    pts_d, _ = filter_foreground_depth_cluster(d_pts, d_depths, min_points=min_points_per_view)
                    if len(pts_d) >= min_points_per_view:
                        chosen_pts = pts_d

            if len(chosen_pts) < min_points_per_view:
                warnings.append(
                    f"Insufficient 3D points (<{min_points_per_view}) for {label!r} ({det_id}) in {image_id}."
                )
                continue

            bmin = np.percentile(chosen_pts, 10, axis=0)
            bmax = np.percentile(chosen_pts, 90, axis=0)
            observations.append(
                ViewObservation(
                    detection_id=det_id,
                    image_id=image_id,
                    canonical_label=label,
                    confidence_2d=float(det.get("confidence", 0.5)),
                    points_3d=chosen_pts,
                    centroid=np.median(chosen_pts, axis=0),
                    box_min=bmin,
                    box_max=bmax,
                )
            )

    scale_factor = float(meters_per_unit) if (metric_scale_registered and meters_per_unit and meters_per_unit > 0) else 1.0
    is_metric = bool(metric_scale_registered and meters_per_unit and meters_per_unit > 0)

    merged_groups = _merge_observations(observations, min_merge_distance=min_merge_distance)
    instances: list[dict[str, Any]] = []
    for group in merged_groups:
        all_pts = np.vstack([obs.points_3d for obs in group]) * scale_factor
        center = np.median(all_pts, axis=0)
        box_min = np.percentile(all_pts, 10, axis=0)
        box_max = np.percentile(all_pts, 90, axis=0)
        # Ensure non-zero box extents on flat planar views
        for axis in range(3):
            if box_max[axis] <= box_min[axis]:
                pad = 0.02
                box_min[axis] -= pad
                box_max[axis] += pad

        view_ids = sorted({obs.image_id for obs in group})
        det_ids = sorted({obs.detection_id for obs in group})
        supporting_views = len(view_ids)
        single_view = supporting_views == 1
        mean_2d = sum(obs.confidence_2d for obs in group) / float(len(group))
        view_factor = min(1.0, supporting_views / 3.0)
        point_factor = min(1.0, len(all_pts) / 30.0)
        conf_3d = 0.5 * mean_2d + 0.3 * view_factor + 0.2 * point_factor
        if single_view:
            conf_3d = min(conf_3d, 0.45)
        conf_3d = round(max(0.05, min(0.99, conf_3d)), 3)

        label = group[0].canonical_label
        inst_hash = hashlib.sha256(f"{label}:{','.join(det_ids)}".encode("utf-8")).hexdigest()[:12]
        entry: dict[str, Any] = {
            "id": f"obj3d-{inst_hash}",
            "label": label,
            "center": [round(float(v), 5) for v in center],
            "box_min": [round(float(v), 5) for v in box_min],
            "box_max": [round(float(v), 5) for v in box_max],
            "confidence": conf_3d,
            "supporting_views": supporting_views,
            "single_view": single_view,
            "source_detection_ids": det_ids,
            "source_image_ids": view_ids,
            "point_count": int(len(all_pts)),
        }
        if is_metric:
            dims = box_max - box_min
            entry["dimensions"] = [round(float(v), 4) for v in dims]
        instances.append(entry)

    instances.sort(key=lambda item: (item["label"], -item["confidence"], item["id"]))
    document: dict[str, Any] = {
        "schema_version": "object-tags-3d.v1",
        "project_id": project_id,
        "source_tags_revision": int(source_tags_revision),
        "coordinate_frame": "metric_world_m" if is_metric else "colmap_sfm_relative",
        "metric": is_metric,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "reconstruction_job_id": reconstruction_job_id,
        "dense_refined": dense_refined,
        "instances": instances,
        "warnings": warnings,
    }
    validate_object_tags_3d_document(document)
    return document
