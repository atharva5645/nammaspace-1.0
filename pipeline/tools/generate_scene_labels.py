"""Generate public/scenes/<id>/labels.json offline from COLMAP outputs and keyframes.

Uses the same spatial-engine/tagging 2D tagger (MockTagger or GeminiTagger) and
lift_object_tags_to_3d pipeline used by the Workbench. If a scene has no COLMAP
output available, reports that cleanly and skips without fabricating labels.

Example:
  python pipeline/tools/generate_scene_labels.py \
      --scene-id playroom \
      --colmap-dir data/playroom/sparse/0 \
      --images-dir data/playroom/images \
      --out frontend/namma-space/public/scenes/playroom/labels.json \
      --tagger mock
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
ENGINE_ROOT = REPO_ROOT / "spatial-engine"
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

from tagging import (  # noqa: E402
    DEFAULT_VOCABULARY,
    GeminiTagger,
    MockTagger,
    TaggingImageInput,
    lift_object_tags_to_3d,
    parse_colmap_images_txt,
    run_object_tagging,
    validate_object_tags_3d_document,
)

SPECIFIC_SCENE_VOCABULARY: tuple[str, ...] = (
    "cupboard",
    "table",
    "chair",
    "sofa",
    "bed",
    "window",
    "door",
    "tv",
    "monitor",
    "fridge",
    "shelf",
    "bookshelf",
    "desk",
    "cabinet",
    "mirror",
    "lamp",
    "plant",
    "rug",
    "curtain",
    "beanbag",
    "cushion",
    "pillow",
    "toy_box",
    "toy",
    "abacus",
    "keyboard",
)

_SEMANTIC_FAMILIES: dict[str, str] = {
    "shelf": "storage",
    "bookshelf": "storage",
    "cabinet": "storage",
    "cupboard": "storage",
    "desk": "surface",
    "table": "surface",
    "tv": "display",
    "monitor": "display",
    "pillow": "cushioning",
    "cushion": "cushioning",
}


def _semantic_family(label: str) -> str:
    return _SEMANTIC_FAMILIES.get(label, label)


def _aabb_iou(a_min: list[float], a_max: list[float], b_min: list[float], b_max: list[float]) -> float:
    inter = [max(0.0, min(a_max[i], b_max[i]) - max(a_min[i], b_min[i])) for i in range(3)]
    iv = inter[0] * inter[1] * inter[2]
    if iv <= 0.0:
        return 0.0
    va = max(1e-6, (a_max[0] - a_min[0]) * (a_max[1] - a_min[1]) * (a_max[2] - a_min[2]))
    vb = max(1e-6, (b_max[0] - b_min[0]) * (b_max[1] - b_min[1]) * (b_max[2] - b_min[2]))
    return iv / max(1e-6, va + vb - iv)


def _dedupe_instances(instances: list[dict[str, Any]], max_dist: float) -> list[dict[str, Any]]:
    """Collapse duplicate or synonym-split detections at the same 3D location."""
    if max_dist <= 0 or len(instances) <= 1:
        return instances
    ranked = sorted(
        instances,
        key=lambda inst: (
            int(inst.get("supporting_views", 1)),
            int(inst.get("point_count", 0)),
            float(inst.get("confidence", 0.0)),
        ),
        reverse=True,
    )
    kept: list[dict[str, Any]] = []
    for cand in ranked:
        cand_fam = _semantic_family(str(cand["label"]))
        c_pos = np.asarray(cand["center"], dtype=np.float64)
        merged = False
        for host in kept:
            if _semantic_family(str(host["label"])) != cand_fam:
                continue
            h_pos = np.asarray(host["center"], dtype=np.float64)
            dist = float(np.linalg.norm(c_pos - h_pos))
            iou = _aabb_iou(cand["box_min"], cand["box_max"], host["box_min"], host["box_max"])
            if dist <= max_dist or iou >= 0.2:
                host["source_detection_ids"] = sorted(
                    set(host.get("source_detection_ids", [])) | set(cand.get("source_detection_ids", []))
                )
                imgs = sorted(set(host.get("source_image_ids", [])) | set(cand.get("source_image_ids", [])))
                if imgs:
                    host["source_image_ids"] = imgs
                    host["supporting_views"] = max(int(host.get("supporting_views", 1)), len(imgs))
                    host["single_view"] = host["supporting_views"] <= 1
                merged = True
                break
        if not merged:
            kept.append(cand)
    return kept


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _apply_matrix_to_instance(inst: dict[str, Any], mat: np.ndarray) -> None:
    def _xf(pt: list[float]) -> list[float]:
        v = mat @ np.array([pt[0], pt[1], pt[2], 1.0], dtype=np.float64)
        return [round(float(v[0]), 5), round(float(v[1]), 5), round(float(v[2]), 5)]

    inst["center"] = _xf(inst["center"])
    bmin = inst["box_min"]
    bmax = inst["box_max"]
    corners = np.array(
        [
            [x, y, z, 1.0]
            for x in (bmin[0], bmax[0])
            for y in (bmin[1], bmax[1])
            for z in (bmin[2], bmax[2])
        ],
        dtype=np.float64,
    )
    xf_corners = (mat @ corners.T).T[:, :3]
    inst["box_min"] = [round(float(v), 5) for v in np.min(xf_corners, axis=0)]
    inst["box_max"] = [round(float(v), 5) for v in np.max(xf_corners, axis=0)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate object-tags-3d.v1 labels.json from COLMAP + keyframes.")
    parser.add_argument("--scene-id", required=True, help="Scene identifier (matches sceneCatalog.ts id).")
    parser.add_argument("--colmap-dir", type=Path, required=True, help="Directory with cameras.txt, images.txt, points3D.txt.")
    parser.add_argument("--images-dir", type=Path, required=True, help="Directory containing source keyframes named as in images.txt.")
    parser.add_argument("--out", type=Path, required=True, help="Output labels.json path.")
    parser.add_argument("--tagger", choices=["mock", "gemini"], default="mock", help="2D object tagger backend.")
    parser.add_argument("--model", default=os.environ.get("GEMINI_MODEL", "gemini-3.8-flash"), help="Gemini model ID.")
    parser.add_argument("--dense-ply", type=Path, default=None, help="Optional dense surface PLY for refinement.")
    parser.add_argument("--level-json", type=Path, default=None, help="Optional level.json from level_splat.py containing a 4x4 matrix.")
    parser.add_argument("--specific-vocab", action="store_true", help="Use object-specific indoor labels without generic 'other'.")
    parser.add_argument("--exclude-other", action="store_true", help="Drop detections labeled 'other' from output.")
    parser.add_argument("--min-views", type=int, default=1, help="Minimum supporting views required to keep an instance.")
    parser.add_argument("--dedupe-distance", type=float, default=0.0, help="Merge same-family instances closer than this distance (meters).")
    parser.add_argument("--concurrency", type=int, default=2, help="Max concurrent tagger requests.")
    parser.add_argument("--request-delay", type=float, default=0.0, help="Optional pause (seconds) between image requests when concurrency=1.")
    parser.add_argument("--skip-missing", action="store_true", help="Exit 0 with a message if COLMAP inputs are absent.")
    args = parser.parse_args(argv)

    cameras_txt = args.colmap_dir / "cameras.txt"
    images_txt = args.colmap_dir / "images.txt"
    points3d_txt = args.colmap_dir / "points3D.txt"
    if not cameras_txt.is_file() or not images_txt.is_file() or not points3d_txt.is_file():
        print(f"Skipping {args.scene_id!r}: COLMAP text model not found in {args.colmap_dir}.")
        return 0 if args.skip_missing else 1

    colmap_images = parse_colmap_images_txt(images_txt)
    inputs: list[TaggingImageInput] = []
    for name in sorted(colmap_images):
        img_path = args.images_dir / name
        if not img_path.is_file():
            continue
        inputs.append(
            TaggingImageInput(
                image_id=name,
                upload_id=name,
                filename=name,
                side=None,
                sha256=_sha256_file(img_path),
                storage_path=img_path,
            )
        )
    if not inputs:
        print(f"Skipping {args.scene_id!r}: no keyframes matched COLMAP images.txt in {args.images_dir}.")
        return 0 if args.skip_missing else 1

    if args.tagger == "mock":
        tagger = MockTagger()
    else:
        api_key = os.environ.get("GEMINI_API_KEY", "")
        if os.environ.get("GEMINI_ALLOW_THIRD_PARTY_UPLOAD", "").lower() != "true":
            print("Error: set GEMINI_ALLOW_THIRD_PARTY_UPLOAD=true before sending images to Gemini.", file=sys.stderr)
            return 2
        tagger = GeminiTagger(api_key=api_key, model_name=args.model)

    vocab = SPECIFIC_SCENE_VOCABULARY if args.specific_vocab else DEFAULT_VOCABULARY

    if args.request_delay > 0 and args.concurrency == 1 and args.tagger == "gemini":
        merged_images: list[dict[str, Any]] = []
        merged_errors: list[dict[str, Any]] = []
        tags_2d: dict[str, Any] | None = None
        for idx, item in enumerate(inputs):
            if idx > 0:
                time.sleep(args.request_delay)
            part = run_object_tagging(
                project_id=args.scene_id,
                images=[item],
                tagger=tagger,
                vocabulary=vocab,
                concurrency=1,
            )
            if tags_2d is None:
                tags_2d = part
            merged_images.extend(part.get("images", []))
            merged_errors.extend(part.get("errors", []))
        assert tags_2d is not None
        tags_2d["images"] = merged_images
        tags_2d["errors"] = merged_errors
    else:
        tags_2d = run_object_tagging(
            project_id=args.scene_id,
            images=inputs,
            tagger=tagger,
            vocabulary=vocab,
            concurrency=max(1, args.concurrency),
        )

    if args.exclude_other:
        for img_entry in tags_2d.get("images", []):
            img_entry["detections"] = [
                det for det in img_entry.get("detections", []) if det.get("canonical_label") != "other"
            ]

    tags_3d = lift_object_tags_to_3d(
        project_id=args.scene_id,
        object_tags_doc=tags_2d,
        cameras_txt=cameras_txt,
        images_txt=images_txt,
        points3d_txt=points3d_txt,
        dense_ply_path=args.dense_ply,
    )

    if args.level_json and args.level_json.is_file():
        level_data = json.loads(args.level_json.read_text(encoding="utf-8"))
        matrix = level_data.get("matrix")
        if matrix:
            mat = np.asarray(matrix, dtype=np.float64)
            for inst in tags_3d["instances"]:
                _apply_matrix_to_instance(inst, mat)
            # Leveled coordinates already match the PlayCanvas splat before scene.transform;
            # ViewerCanvas applies scene.transform when coordinate_frame != "viewer_world".
            tags_3d["coordinate_frame"] = "colmap_leveled_splat_local"

    if args.exclude_other:
        tags_3d["instances"] = [inst for inst in tags_3d["instances"] if inst.get("label") != "other"]
    if args.min_views > 1:
        tags_3d["instances"] = [
            inst for inst in tags_3d["instances"] if int(inst.get("supporting_views", 1)) >= args.min_views
        ]
    if args.dedupe_distance > 0:
        tags_3d["instances"] = _dedupe_instances(tags_3d["instances"], args.dedupe_distance)

    validate_object_tags_3d_document(tags_3d)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(tags_3d, indent=2, allow_nan=False), encoding="utf-8")
    print(f"Wrote {len(tags_3d['instances'])} 3D object tag(s) to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
