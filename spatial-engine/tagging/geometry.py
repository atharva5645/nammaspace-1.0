"""EXIF orientation normalization, downscaling, coordinate transforms, and NMS."""

from __future__ import annotations

import hashlib
import io
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

from .base import DetectionSource, RawDetection
from .vocabulary import DEFAULT_VOCABULARY, MatchKind, canonicalize_label

register_heif_opener()


@dataclass(frozen=True)
class PreparedTaggingImage:
    """EXIF-corrected original dimensions and downscaled JPEG bytes for tagging."""

    jpeg_bytes: bytes
    orig_width: int
    orig_height: int
    processed_width: int
    processed_height: int
    scale_x_to_orig: float
    scale_y_to_orig: float


def load_and_prepare_image(source: Path | bytes, *, max_side: int = 1536) -> PreparedTaggingImage:
    """Apply EXIF orientation (matching preflight.py) and downscale to max_side."""
    if max_side < 64:
        raise ValueError("max_side must be at least 64 pixels")

    opened = Image.open(source) if isinstance(source, Path) else Image.open(io.BytesIO(source))
    with opened as raw:
        image = ImageOps.exif_transpose(raw).convert("RGB")

    orig_width, orig_height = image.size
    if orig_width < 1 or orig_height < 1:
        raise ValueError("Image has empty dimensions")

    longest = max(orig_width, orig_height)
    if longest > max_side:
        scale = max_side / float(longest)
        proc_width = max(1, round(orig_width * scale))
        proc_height = max(1, round(orig_height * scale))
        resized = image.resize((proc_width, proc_height), Image.Resampling.LANCZOS)
    else:
        proc_width, proc_height = orig_width, orig_height
        resized = image

    buffer = io.BytesIO()
    resized.save(buffer, format="JPEG", quality=90, optimize=True)
    return PreparedTaggingImage(
        jpeg_bytes=buffer.getvalue(),
        orig_width=orig_width,
        orig_height=orig_height,
        processed_width=proc_width,
        processed_height=proc_height,
        scale_x_to_orig=orig_width / float(proc_width),
        scale_y_to_orig=orig_height / float(proc_height),
    )


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, value))


def convert_box_to_norm(
    box: Sequence[float],
    *,
    coords_normalized_01: bool = False,
) -> list[float] | None:
    """Convert `[ymin, xmin, ymax, xmax]` (0-1000) to `[x0, y0, x1, y1]` (0-1).

    If `coords_normalized_01` is True, expects `[x0, y0, x1, y1]` in `0..1`.
    Returns None for non-finite or degenerate boxes.
    """
    if len(box) != 4:
        return None
    if not all(isinstance(v, (int, float)) and math.isfinite(float(v)) for v in box):
        return None

    if coords_normalized_01:
        x0, y0, x1, y1 = (float(v) for v in box)
    else:
        ymin, xmin, ymax, xmax = (float(v) for v in box)
        x0 = xmin / 1000.0
        y0 = ymin / 1000.0
        x1 = xmax / 1000.0
        y1 = ymax / 1000.0

    x0, y0, x1, y1 = _clamp01(x0), _clamp01(y0), _clamp01(x1), _clamp01(y1)
    if x1 <= x0 or y1 <= y0:
        return None
    return [round(x0, 6), round(y0, 6), round(x1, 6), round(y1, 6)]


def convert_polygon_to_norm(
    polygon: Sequence[Sequence[float]] | None,
    *,
    coords_normalized_01: bool = False,
) -> list[list[float]] | None:
    """Convert optional `[[y, x], ...]` (0-1000) to normalized `[[x, y], ...]` (0-1)."""
    if not polygon:
        return None
    converted: list[list[float]] = []
    for pt in polygon:
        if len(pt) != 2:
            continue
        a, b = pt[0], pt[1]
        if not (isinstance(a, (int, float)) and isinstance(b, (int, float))):
            continue
        fa, fb = float(a), float(b)
        if not (math.isfinite(fa) and math.isfinite(fb)):
            continue
        if coords_normalized_01:
            x, y = _clamp01(fa), _clamp01(fb)
        else:
            y, x = _clamp01(fa / 1000.0), _clamp01(fb / 1000.0)
        converted.append([round(x, 6), round(y, 6)])

    if len(converted) < 3:
        return None
    xs = [p[0] for p in converted]
    ys = [p[1] for p in converted]
    if max(xs) <= min(xs) or max(ys) <= min(ys):
        return None
    return converted


def is_plausible_box(
    bbox_norm: Sequence[float],
    *,
    min_side: float = 0.01,
    min_area: float = 0.001,
    max_area: float = 0.95,
    max_full_side: float = 0.97,
) -> bool:
    """Reject tiny noise boxes and full-frame whole-room boxes."""
    w = bbox_norm[2] - bbox_norm[0]
    h = bbox_norm[3] - bbox_norm[1]
    area = w * h
    if w < min_side or h < min_side or area < min_area:
        return False
    if area > max_area:
        return False
    if w > max_full_side and h > max_full_side:
        return False
    return True


def compute_confidence(
    bbox_norm: Sequence[float],
    *,
    match_kind: MatchKind,
    model_confidence: float | None = None,
) -> float:
    """Compute an uncalibrated-model-safe sanity confidence score in `[0.05, 0.99]`."""
    w = max(1e-6, bbox_norm[2] - bbox_norm[0])
    h = max(1e-6, bbox_norm[3] - bbox_norm[1])
    area = w * h
    aspect = max(w / h, h / w)

    base = {"exact": 0.78, "synonym": 0.74, "other": 0.58}[match_kind]
    if 0.005 <= area <= 0.70:
        base += 0.08
    elif area < 0.003 or area > 0.85:
        base -= 0.12

    if aspect <= 6.0:
        base += 0.04
    elif aspect > 12.0:
        base -= 0.10

    if model_confidence is not None and math.isfinite(model_confidence):
        clamped_model = _clamp01(float(model_confidence))
        base += 0.15 * (clamped_model - 0.5)

    return round(max(0.05, min(0.99, base)), 3)


def box_iou(a: Sequence[float], b: Sequence[float]) -> float:
    """Intersection-over-Union for two `[x0, y0, x1, y1]` boxes."""
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    iw = max(0.0, ix1 - ix0)
    ih = max(0.0, iy1 - iy0)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    area_a = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
    area_b = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0.0 else 0.0


def postprocess_detections(
    raw_detections: Sequence[RawDetection],
    *,
    image_id: str,
    source: DetectionSource,
    vocabulary: Sequence[str] = DEFAULT_VOCABULARY,
    iou_threshold: float = 0.55,
) -> list[dict[str, Any]]:
    """Convert, filter, canonicalize, score, NMS-suppress, and ID-stamp detections."""
    candidates: list[dict[str, Any]] = []
    for raw in raw_detections:
        raw_label = (raw.label or "").strip()
        if not raw_label:
            continue
        bbox = convert_box_to_norm(raw.box_2d, coords_normalized_01=raw.coords_normalized_01)
        if bbox is None or not is_plausible_box(bbox):
            continue
        polygon = convert_polygon_to_norm(raw.polygon_2d, coords_normalized_01=raw.coords_normalized_01)
        canonical_label, match_kind = canonicalize_label(raw_label, vocabulary)
        model_conf = (
            round(_clamp01(float(raw.model_confidence)), 3)
            if raw.model_confidence is not None and math.isfinite(float(raw.model_confidence))
            else None
        )
        confidence = compute_confidence(bbox, match_kind=match_kind, model_confidence=model_conf)
        candidates.append({
            "canonical_label": canonical_label,
            "raw_label": raw_label,
            "bbox_norm": bbox,
            "polygon_norm": polygon,
            "model_confidence": model_conf,
            "confidence": confidence,
            "source": source,
            "status": "proposed",
        })

    # Per-canonical-label greedy NMS sorted by confidence then box area
    by_label: dict[str, list[dict[str, Any]]] = {}
    for item in candidates:
        by_label.setdefault(item["canonical_label"], []).append(item)

    kept: list[dict[str, Any]] = []
    for label in sorted(by_label):
        group = sorted(
            by_label[label],
            key=lambda d: (
                d["confidence"],
                (d["bbox_norm"][2] - d["bbox_norm"][0]) * (d["bbox_norm"][3] - d["bbox_norm"][1]),
            ),
            reverse=True,
        )
        accepted_group: list[dict[str, Any]] = []
        for candidate in group:
            if any(box_iou(candidate["bbox_norm"], existing["bbox_norm"]) >= iou_threshold for existing in accepted_group):
                continue
            accepted_group.append(candidate)
        kept.extend(accepted_group)

    # Sort deterministically by top-left coordinate and assign stable IDs
    kept.sort(key=lambda d: (d["bbox_norm"][1], d["bbox_norm"][0], d["canonical_label"], d["raw_label"]))
    seen_ids: set[str] = set()
    for idx, det in enumerate(kept):
        key = f"{image_id}:{idx}:{det['canonical_label']}:{det['bbox_norm']}"
        det_id = f"det-{hashlib.sha256(key.encode('utf-8')).hexdigest()[:12]}"
        while det_id in seen_ids:
            det_id = f"{det_id}-{idx}"
        seen_ids.add(det_id)
        det["id"] = det_id
        if det["polygon_norm"] is None:
            del det["polygon_norm"]
        if det["model_confidence"] is None:
            del det["model_confidence"]

    return kept
