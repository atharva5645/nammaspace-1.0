"""Gemini API object-tagging backend using the official google-genai SDK."""

from __future__ import annotations

import logging
import random
import time
from typing import Callable, Optional, Sequence

from pydantic import BaseModel, Field, ValidationError

from .base import DetectionSource, ObjectTagger, RawDetection

logger = logging.getLogger(__name__)

PROMPT_VERSION = "object-tag-v1"


class GeminiConfigError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class GeminiObjectItem(BaseModel):
    label: str = Field(min_length=1, description="Detected object class name.")
    box_2d: list[float] = Field(
        min_length=4,
        max_length=4,
        description="Tight bounding box [ymin, xmin, ymax, xmax] normalized to 0-1000.",
    )
    polygon_2d: Optional[list[list[float]]] = Field(
        default=None,
        description="Optional polygon contour [[y, x], ...] normalized to 0-1000.",
    )
    confidence: Optional[float] = Field(
        default=None,
        description="Optional uncalibrated score between 0 and 1.",
    )


class GeminiDetectionResponse(BaseModel):
    objects: list[GeminiObjectItem] = Field(default_factory=list)


def build_prompt(vocabulary: Sequence[str]) -> str:
    vocab_list = ", ".join(vocabulary)
    return (
        f"Prompt version: {PROMPT_VERSION}.\n"
        "Detect every visible furniture item, appliance, fixture, or room opening in this room photograph.\n"
        f"Prefer labels from this vocabulary: {vocab_list}.\n"
        "Use 'other' (with a concise specific label if helpful) only for prominent visible room items not covered by the vocabulary.\n"
        "Rules:\n"
        "1. Detect ONLY objects clearly visible in this photo. Never guess hidden or occluded objects behind walls/furniture.\n"
        "2. Emit one entry per distinct object instance.\n"
        "3. Return tight 2D bounding boxes in [ymin, xmin, ymax, xmax] normalized to 0-1000 (origin [0, 0] at top-left).\n"
        "4. Only include polygon_2d ([[y, x], ...] in 0-1000) when an object's outline is clear; otherwise omit polygon_2d.\n"
        "5. Return valid JSON matching the requested schema."
    )


def _is_retryable_api_error(exc: Exception) -> bool:
    code = getattr(exc, "code", None)
    if isinstance(code, int) and (code == 429 or 500 <= code < 600):
        return True
    name = type(exc).__name__.lower()
    if "timeout" in name or "timedout" in name:
        return True
    return isinstance(exc, TimeoutError)


class GeminiTagger(ObjectTagger):
    """ObjectTagger backed by Google Gemini structured output via google-genai."""

    name: DetectionSource = "gemini"
    prompt_version: str = PROMPT_VERSION

    def __init__(
        self,
        *,
        api_key: str,
        model_name: str,
        timeout_seconds: float = 60.0,
        max_json_retries: int = 2,
        max_transient_retries: int = 3,
        base_backoff_seconds: float = 1.0,
        client_factory: Callable[..., object] | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        rng_fn: Callable[[float, float], float] = random.uniform,
    ):
        if not api_key or not api_key.strip():
            raise GeminiConfigError("gemini_api_key_missing", "GEMINI_API_KEY is required when TAGGER_BACKEND=gemini.")
        if not model_name or not model_name.strip():
            raise GeminiConfigError("gemini_model_missing", "GEMINI_MODEL is required when TAGGER_BACKEND=gemini.")
        self._api_key = api_key.strip()
        self.model_name = model_name.strip()
        self._timeout_seconds = max(5.0, float(timeout_seconds))
        self._max_json_retries = max(0, int(max_json_retries))
        self._max_transient_retries = max(0, int(max_transient_retries))
        self._base_backoff_seconds = max(0.0, float(base_backoff_seconds))
        self._client_factory = client_factory
        self._sleep = sleep_fn
        self._rng = rng_fn

    def _create_client(self):
        if self._client_factory is not None:
            return self._client_factory(api_key=self._api_key, timeout_ms=int(self._timeout_seconds * 1000))
        from google import genai
        from google.genai import types

        return genai.Client(
            api_key=self._api_key,
            http_options=types.HttpOptions(timeout=int(self._timeout_seconds * 1000)),
        )

    def _call_model(self, client, image_bytes: bytes, mime_type: str, prompt: str) -> str:
        from google.genai import types

        response = client.models.generate_content(
            model=self.model_name,
            contents=[
                types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                prompt,
            ],
            config=types.GenerateContentConfig(
                temperature=0.0,
                response_mime_type="application/json",
                response_schema=GeminiDetectionResponse,
            ),
        )
        return getattr(response, "text", None) or ""

    def tag_image(
        self,
        image_bytes: bytes,
        vocabulary: Sequence[str],
        *,
        mime_type: str = "image/jpeg",
    ) -> list[RawDetection]:
        client = self._create_client()
        prompt = build_prompt(vocabulary)
        json_attempts = 0
        transient_attempts = 0

        while True:
            try:
                raw_text = self._call_model(client, image_bytes, mime_type, prompt)
            except Exception as exc:
                if _is_retryable_api_error(exc) and transient_attempts < self._max_transient_retries:
                    delay = min(30.0, self._base_backoff_seconds * (2 ** transient_attempts)) + self._rng(0.0, 0.5)
                    transient_attempts += 1
                    logger.warning(
                        "Gemini transient error (code=%s), retrying (%s/%s)",
                        getattr(exc, "code", type(exc).__name__),
                        transient_attempts,
                        self._max_transient_retries,
                    )
                    self._sleep(delay)
                    continue
                code = getattr(exc, "code", None)
                raise RuntimeError(f"Gemini request failed (status={code or type(exc).__name__})") from exc

            try:
                parsed = GeminiDetectionResponse.model_validate_json(raw_text)
                break
            except (ValidationError, ValueError) as exc:
                if json_attempts < self._max_json_retries:
                    json_attempts += 1
                    logger.warning("Gemini returned invalid structured JSON, retrying (%s/%s)", json_attempts, self._max_json_retries)
                    continue
                raise ValueError("Gemini returned invalid structured JSON after retries") from exc

        detections: list[RawDetection] = []
        for item in parsed.objects:
            poly = tuple((float(pt[0]), float(pt[1])) for pt in item.polygon_2d if len(pt) == 2) if item.polygon_2d else None
            detections.append(
                RawDetection(
                    label=item.label,
                    box_2d=(
                        float(item.box_2d[0]),
                        float(item.box_2d[1]),
                        float(item.box_2d[2]),
                        float(item.box_2d[3]),
                    ),
                    polygon_2d=poly,
                    model_confidence=item.confidence,
                    coords_normalized_01=False,
                )
            )
        return detections
