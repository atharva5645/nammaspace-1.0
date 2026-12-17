"""Canonical indoor object vocabulary and synonym normalization."""

from __future__ import annotations

import hashlib
import json
from typing import Literal, Sequence

DEFAULT_VOCABULARY: tuple[str, ...] = (
    "cupboard",
    "table",
    "chair",
    "sofa",
    "bed",
    "window",
    "door",
    "tv",
    "fridge",
    "shelf",
    "desk",
    "cabinet",
    "mirror",
    "sink",
    "stove",
    "microwave",
    "washing_machine",
    "ac_unit",
    "fan",
    "lamp",
    "plant",
    "rug",
    "curtain",
    "other",
)

SYNONYMS: dict[str, str] = {
    # Storage / cupboards
    "almirah": "cupboard",
    "almira": "cupboard",
    "wardrobe": "cupboard",
    "closet": "cupboard",
    "armoire": "cupboard",
    "cupboard": "cupboard",
    "locker": "cupboard",
    "dresser": "cabinet",
    "chest of drawers": "cabinet",
    "sideboard": "cabinet",
    "kitchen cabinet": "cabinet",
    "nightstand": "table",
    "bedside table": "table",
    "coffee table": "table",
    "dining table": "table",
    "end table": "table",
    "center table": "table",
    "study table": "desk",
    "workstation": "desk",
    "computer desk": "desk",
    # Seating
    "couch": "sofa",
    "settee": "sofa",
    "loveseat": "sofa",
    "sectional": "sofa",
    "armchair": "chair",
    "office chair": "chair",
    "dining chair": "chair",
    "stool": "chair",
    "bench": "chair",
    # Sleep
    "mattress": "bed",
    "bunk bed": "bed",
    # Openings
    "doorway": "door",
    "sliding door": "door",
    "french door": "door",
    "window pane": "window",
    "glass window": "window",
    # Appliances & electronics
    "television": "tv",
    "tv screen": "tv",
    "flat screen": "tv",
    "monitor": "tv",
    "refrigerator": "fridge",
    "freezer": "fridge",
    "bookshelf": "shelf",
    "bookcase": "shelf",
    "shelving": "shelf",
    "rack": "shelf",
    "air conditioner": "ac_unit",
    "ac": "ac_unit",
    "ceiling fan": "fan",
    "pedestal fan": "fan",
    "washer": "washing_machine",
    "washbasin": "sink",
    "basin": "sink",
    "cooktop": "stove",
    "oven": "stove",
    "drapes": "curtain",
    "curtains": "curtain",
    "blinds": "curtain",
    "carpet": "rug",
    "potted plant": "plant",
    "houseplant": "plant",
    "floor lamp": "lamp",
    "table lamp": "lamp",
}

MatchKind = Literal["exact", "synonym", "other"]


def normalize_raw_label(label: str) -> str:
    """Normalize whitespace, punctuation, and casing for label lookup."""
    cleaned = " ".join(label.strip().lower().replace("-", " ").replace("_", " ").split())
    return cleaned


def canonicalize_label(
    raw_label: str,
    vocabulary: Sequence[str] = DEFAULT_VOCABULARY,
) -> tuple[str, MatchKind]:
    """Map raw detector text into the canonical vocabulary, falling back to 'other'."""
    vocab_set = {item.strip().lower() for item in vocabulary if item.strip()}
    normalized = normalize_raw_label(raw_label)
    underscored = normalized.replace(" ", "_")

    if underscored in vocab_set and underscored != "other":
        return underscored, "exact"
    if normalized in vocab_set and normalized != "other":
        return normalized, "exact"

    mapped = SYNONYMS.get(normalized) or SYNONYMS.get(underscored)
    if mapped and (mapped in vocab_set or "other" not in vocab_set):
        return mapped, "synonym"

    # Check single-word singular/plural forms for known synonyms or vocabulary
    if normalized.endswith("s") and len(normalized) > 3:
        singular = normalized[:-1]
        singular_u = singular.replace(" ", "_")
        if singular_u in vocab_set and singular_u != "other":
            return singular_u, "exact"
        mapped_singular = SYNONYMS.get(singular) or SYNONYMS.get(singular_u)
        if mapped_singular and mapped_singular in vocab_set:
            return mapped_singular, "synonym"

    return "other", "other"


def vocabulary_hash(vocabulary: Sequence[str] = DEFAULT_VOCABULARY) -> str:
    """Return a deterministic short digest representing vocabulary + synonym rules."""
    payload = {
        "vocabulary": sorted({item.strip().lower() for item in vocabulary if item.strip()}),
        "synonyms": dict(sorted(SYNONYMS.items())),
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:16]
