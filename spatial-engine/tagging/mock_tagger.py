"""Deterministic offline mock tagger for tests and local development."""

from __future__ import annotations

import hashlib
from typing import Sequence

from .base import DetectionSource, ObjectTagger, RawDetection

MOCK_PROMPT_VERSION = "mock-tag-v1"

# Deterministic room-item fixtures keyed by index % len(FIXTURES)
_FIXTURES: tuple[tuple[RawDetection, ...], ...] = (
    (
        RawDetection(label="wardrobe", box_2d=(120, 80, 860, 390), model_confidence=0.91),
        RawDetection(label="chair", box_2d=(470, 440, 840, 670), model_confidence=0.86),
        RawDetection(label="window", box_2d=(140, 690, 530, 930), model_confidence=0.89),
    ),
    (
        RawDetection(label="sofa", box_2d=(410, 120, 840, 740), model_confidence=0.93),
        RawDetection(label="coffee table", box_2d=(640, 260, 890, 630), model_confidence=0.84),
        RawDetection(label="lamp", box_2d=(210, 760, 610, 910), model_confidence=0.79),
    ),
    (
        RawDetection(label="bed", box_2d=(390, 160, 870, 790), model_confidence=0.94),
        RawDetection(label="bedside table", box_2d=(540, 60, 810, 200), model_confidence=0.81),
        RawDetection(label="door", box_2d=(110, 810, 880, 970), model_confidence=0.88),
    ),
    (
        RawDetection(label="tv", box_2d=(220, 260, 520, 710), model_confidence=0.90),
        RawDetection(label="cabinet", box_2d=(530, 200, 840, 780), model_confidence=0.85),
        RawDetection(label="bookshelf", box_2d=(150, 40, 830, 190), model_confidence=0.83),
    ),
)


class MockTagger(ObjectTagger):
    """Deterministic zero-network ObjectTagger for CI, tests, and local UI verification."""

    name: DetectionSource = "mock"
    model_name: str = "mock-room-tagger-v1"
    prompt_version: str = MOCK_PROMPT_VERSION

    def __init__(self, fixtures: Sequence[RawDetection] | None = None):
        self._custom_fixtures = list(fixtures) if fixtures is not None else None

    def tag_image(
        self,
        image_bytes: bytes,
        vocabulary: Sequence[str],
        *,
        mime_type: str = "image/jpeg",
    ) -> list[RawDetection]:
        if self._custom_fixtures is not None:
            return list(self._custom_fixtures)
        digest = hashlib.sha256(image_bytes).digest()
        bucket = digest[0] % len(_FIXTURES)
        return list(_FIXTURES[bucket])
