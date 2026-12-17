"""Abstract object-tagging interface and shared detection data models."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Literal, Sequence

DetectionSource = Literal["gemini", "mock", "sam3", "manual"]
DetectionStatus = Literal["proposed", "accepted", "edited"]


@dataclass(frozen=True)
class RawDetection:
    """Raw output from a vision detector prior to canonicalization/NMS.

    `box_2d` uses `[ymin, xmin, ymax, xmax]` normalized to `0..1000`, matching
    Gemini's image-understanding coordinate convention. `polygon_2d` (optional)
    uses `[[y, x], ...]` normalized to `0..1000` unless `coords_normalized_01`
    is True (in which case boxes are `[x_min, y_min, x_max, y_max]` in `0..1`).
    """

    label: str
    box_2d: tuple[float, float, float, float]
    polygon_2d: tuple[tuple[float, float], ...] | None = None
    model_confidence: float | None = None
    coords_normalized_01: bool = False


class ObjectTagger(ABC):
    """Pluggable 2D object detector contract (Gemini, Mock, future SAM 3)."""

    name: DetectionSource
    model_name: str
    prompt_version: str

    @abstractmethod
    def tag_image(
        self,
        image_bytes: bytes,
        vocabulary: Sequence[str],
        *,
        mime_type: str = "image/jpeg",
    ) -> list[RawDetection]:
        """Detect objects in an EXIF-corrected image payload."""


class SAM3Tagger(ObjectTagger):
    """Stub for future SAM 3 open-vocabulary segmentation/detection backend."""

    name: DetectionSource = "sam3"
    model_name: str = "sam3-stub"
    prompt_version: str = "sam3-v0"

    def tag_image(
        self,
        image_bytes: bytes,
        vocabulary: Sequence[str],
        *,
        mime_type: str = "image/jpeg",
    ) -> list[RawDetection]:
        raise NotImplementedError(
            "SAM3Tagger is a reserved integration stub; configure TAGGER_BACKEND=gemini or mock."
        )
