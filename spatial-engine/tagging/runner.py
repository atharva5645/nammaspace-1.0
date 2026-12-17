"""End-to-end project image tagging runner with caching, concurrency, and schema validation."""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

import jsonschema

from .base import ObjectTagger, RawDetection
from .geometry import PreparedTaggingImage, load_and_prepare_image, postprocess_detections
from .vocabulary import DEFAULT_VOCABULARY, vocabulary_hash

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "contracts" / "object_tags.schema.json"
IMAGE_CATEGORIES = {"room_image", "extra_image"}


@dataclass(frozen=True)
class TaggingImageInput:
    image_id: str
    upload_id: str
    filename: str
    side: str | None
    sha256: str
    storage_path: Path


CacheLookup = Callable[[str, str, str, str], str | None]
CacheStore = Callable[[str, str, str, str, str, str], None]


@lru_cache(maxsize=1)
def _load_schema() -> dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def validate_object_tags_document(document: Mapping[str, Any]) -> None:
    """Validate an object_tags.json document against object_tags.schema.json."""
    jsonschema.validate(instance=dict(document), schema=_load_schema())


def build_image_inputs(
    assets: Sequence[Mapping[str, Any]],
    storage_root: Path,
) -> list[TaggingImageInput]:
    """Order still photos identically to reconstruction/ingest.py so image_id matches SfM names."""
    root = storage_root.resolve(strict=True)
    image_assets = sorted(
        (asset for asset in assets if asset.get("category") in IMAGE_CATEGORIES),
        key=lambda asset: (asset.get("side") or "side5", str(asset.get("upload_id", ""))),
    )
    if not image_assets:
        raise ValueError("No still images are available for object tagging")

    inputs: list[TaggingImageInput] = []
    for index, asset in enumerate(image_assets, start=1):
        relative_key = Path(str(asset.get("storage_key", "")))
        source = (root / relative_key).resolve(strict=True)
        if not source.is_relative_to(root) or not source.is_file():
            raise ValueError("Capture asset path escapes the configured storage root")
        inputs.append(
            TaggingImageInput(
                image_id=f"{index:04d}.jpg",
                upload_id=str(asset["upload_id"]),
                filename=str(asset.get("filename") or f"{index:04d}.jpg"),
                side=asset.get("side"),
                sha256=str(asset["sha256"]).lower(),
                storage_path=source,
            )
        )
    return inputs


def _serialize_raw_detections(detections: Sequence[RawDetection]) -> str:
    return json.dumps([asdict(item) for item in detections], separators=(",", ":"))


def _deserialize_raw_detections(raw_json: str) -> list[RawDetection]:
    items = json.loads(raw_json)
    restored: list[RawDetection] = []
    for item in items:
        poly = item.get("polygon_2d")
        restored.append(
            RawDetection(
                label=str(item["label"]),
                box_2d=tuple(float(v) for v in item["box_2d"]),  # type: ignore[arg-type]
                polygon_2d=tuple((float(p[0]), float(p[1])) for p in poly) if poly else None,
                model_confidence=float(item["model_confidence"]) if item.get("model_confidence") is not None else None,
                coords_normalized_01=bool(item.get("coords_normalized_01", False)),
            )
        )
    return restored


def run_object_tagging(
    *,
    project_id: str,
    images: Sequence[TaggingImageInput],
    tagger: ObjectTagger,
    vocabulary: Sequence[str] = DEFAULT_VOCABULARY,
    max_image_side: int = 1536,
    concurrency: int = 2,
    cache_get: CacheLookup | None = None,
    cache_put: CacheStore | None = None,
) -> dict[str, Any]:
    """Tag all images for a project, isolating per-image failures and caching by SHA-256."""
    vocab = tuple(vocabulary)
    vocab_digest = vocabulary_hash(vocab)
    prepared_by_id: dict[str, PreparedTaggingImage] = {}
    raw_by_id: dict[str, list[RawDetection]] = {}
    errors_by_id: dict[str, str] = {}
    misses: list[TaggingImageInput] = []

    for item in images:
        try:
            prepared = load_and_prepare_image(item.storage_path, max_side=max_image_side)
            prepared_by_id[item.image_id] = prepared
        except Exception as exc:
            errors_by_id[item.image_id] = f"Could not decode image: {exc}"
            continue

        cached_json = cache_get(item.sha256, tagger.model_name, tagger.prompt_version, vocab_digest) if cache_get else None
        if cached_json is not None:
            try:
                raw_by_id[item.image_id] = _deserialize_raw_detections(cached_json)
                continue
            except Exception:
                pass
        misses.append(item)

    if misses:
        worker_count = max(1, min(int(concurrency), len(misses)))
        with ThreadPoolExecutor(max_workers=worker_count) as pool:
            futures = {
                pool.submit(
                    tagger.tag_image,
                    prepared_by_id[item.image_id].jpeg_bytes,
                    vocab,
                    mime_type="image/jpeg",
                ): item
                for item in misses
            }
            for future in as_completed(futures):
                item = futures[future]
                try:
                    raw_detections = future.result()
                    raw_by_id[item.image_id] = raw_detections
                    if cache_put is not None:
                        cache_put(
                            item.sha256,
                            tagger.model_name,
                            tagger.prompt_version,
                            vocab_digest,
                            tagger.name,
                            _serialize_raw_detections(raw_detections),
                        )
                except Exception as exc:
                    errors_by_id[item.image_id] = str(exc) or "Object tagging failed for this image"

    image_entries: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    for item in images:
        prepared = prepared_by_id.get(item.image_id)
        if item.image_id in errors_by_id or prepared is None:
            errors.append({
                "image_id": item.image_id,
                "message": errors_by_id.get(item.image_id, "Image processing failed"),
            })
            if prepared is not None:
                image_entries.append({
                    "image_id": item.image_id,
                    "upload_id": item.upload_id,
                    "filename": item.filename,
                    "side": item.side,
                    "sha256": item.sha256,
                    "width": prepared.orig_width,
                    "height": prepared.orig_height,
                    "detections": [],
                })
            continue

        detections = postprocess_detections(
            raw_by_id.get(item.image_id, []),
            image_id=item.image_id,
            source=tagger.name,
            vocabulary=vocab,
        )
        image_entries.append({
            "image_id": item.image_id,
            "upload_id": item.upload_id,
            "filename": item.filename,
            "side": item.side,
            "sha256": item.sha256,
            "width": prepared.orig_width,
            "height": prepared.orig_height,
            "detections": detections,
        })

    document: dict[str, Any] = {
        "schema_version": "object-tags.v1",
        "project_id": project_id,
        "tagger": tagger.name,
        "model": tagger.model_name,
        "prompt_version": tagger.prompt_version,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "images": image_entries,
        "errors": errors,
    }
    validate_object_tags_document(document)
    return document
