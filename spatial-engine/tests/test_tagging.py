import hashlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import jsonschema
from PIL import Image, ImageDraw

ENGINE_ROOT = Path(__file__).resolve().parents[1]
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

from tagging import (
    DEFAULT_VOCABULARY,
    GeminiConfigError,
    GeminiTagger,
    MockTagger,
    RawDetection,
    SAM3Tagger,
    TaggingImageInput,
    build_image_inputs,
    canonicalize_label,
    convert_box_to_norm,
    convert_polygon_to_norm,
    is_plausible_box,
    load_and_prepare_image,
    postprocess_detections,
    run_object_tagging,
    validate_object_tags_document,
)


def _save_oriented_jpeg(path: Path, width: int, height: int, orientation: int) -> None:
    image = Image.new("RGB", (width, height), color=(230, 220, 205))
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 10, width // 3, height // 2), fill=(120, 70, 40))
    exif = Image.Exif()
    exif[0x0112] = orientation
    image.save(path, format="JPEG", exif=exif.tobytes())


class TaggingGeometryAndVocabularyTests(unittest.TestCase):
    def test_box_conversion_reorders_ymin_xmin_clamps_and_drops_degenerate(self):
        self.assertEqual(convert_box_to_norm([100, 250, 800, 750]), [0.25, 0.1, 0.75, 0.8])
        self.assertEqual(convert_box_to_norm([-50, -10, 1200, 1050]), [0.0, 0.0, 1.0, 1.0])
        self.assertIsNone(convert_box_to_norm([500, 200, 500, 800]))  # zero height
        self.assertIsNone(convert_box_to_norm([100, 700, 500, 300]))  # inverted x
        self.assertIsNone(convert_box_to_norm([100, 200, float("nan"), 800]))

    def test_polygon_conversion_handles_yx_1000_and_drops_degenerate(self):
        poly = convert_polygon_to_norm([[100, 200], [100, 800], [900, 800], [900, 200]])
        self.assertEqual(poly, [[0.2, 0.1], [0.8, 0.1], [0.8, 0.9], [0.2, 0.9]])
        self.assertIsNone(convert_polygon_to_norm([[100, 200], [200, 300]]))  # fewer than 3 points
        self.assertIsNone(convert_polygon_to_norm([[100, 200], [100, 500], [100, 800]]))  # zero height

    def test_exif_orientation_and_downscale_mapping(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rotated.jpg"
            # Raw stored image is 2400x1200 with EXIF Orientation=6 (90 CW -> 1200x2400 display)
            _save_oriented_jpeg(path, 2400, 1200, orientation=6)
            prepared = load_and_prepare_image(path, max_side=1200)
            self.assertEqual((prepared.orig_width, prepared.orig_height), (1200, 2400))
            self.assertEqual((prepared.processed_width, prepared.processed_height), (600, 1200))
            self.assertAlmostEqual(prepared.scale_x_to_orig, 2.0)
            self.assertAlmostEqual(prepared.scale_y_to_orig, 2.0)
            with Image.open(io.BytesIO(prepared.jpeg_bytes)) as sent:
                self.assertEqual(sent.size, (600, 1200))
                self.assertIsNone(sent.getexif().get(0x0112))

    def test_synonym_canonicalization_and_fallback(self):
        for word in ("wardrobe", "Almirah", "closet", "armoire"):
            canonical, kind = canonicalize_label(word)
            self.assertEqual(canonical, "cupboard")
            self.assertEqual(kind, "synonym")
        self.assertEqual(canonicalize_label("Sofa"), ("sofa", "exact"))
        self.assertEqual(canonicalize_label("couch"), ("sofa", "synonym"))
        self.assertEqual(canonicalize_label("grandfather clock"), ("other", "other"))

    def test_implausible_box_and_nms_per_canonical_label(self):
        self.assertFalse(is_plausible_box([0.1, 0.1, 0.105, 0.105]))  # tiny
        self.assertFalse(is_plausible_box([0.0, 0.0, 0.99, 0.99]))    # full frame
        self.assertTrue(is_plausible_box([0.1, 0.2, 0.5, 0.7]))

        raw = [
            # Duplicate cupboard (wardrobe + almirah) with high IoU -> keep highest confidence
            RawDetection(label="wardrobe", box_2d=(100, 100, 800, 400), model_confidence=0.92),
            RawDetection(label="almirah", box_2d=(110, 105, 790, 395), model_confidence=0.60),
            # Overlapping different canonical label (chair in front of cupboard) -> keep both
            RawDetection(label="chair", box_2d=(400, 150, 800, 380), model_confidence=0.85),
            # Tiny noise box -> dropped
            RawDetection(label="lamp", box_2d=(10, 10, 15, 15), model_confidence=0.9),
            # Full-frame box -> dropped
            RawDetection(label="wall", box_2d=(0, 0, 990, 990), model_confidence=0.9),
        ]
        detections = postprocess_detections(raw, image_id="0001.jpg", source="mock")
        self.assertEqual(len(detections), 2)
        labels = [d["canonical_label"] for d in detections]
        self.assertEqual(sorted(labels), ["chair", "cupboard"])
        cupboard = next(d for d in detections if d["canonical_label"] == "cupboard")
        self.assertEqual(cupboard["raw_label"], "wardrobe")
        self.assertEqual(cupboard["status"], "proposed")

    def test_sam3_stub_raises_not_implemented(self):
        with self.assertRaises(NotImplementedError):
            SAM3Tagger().tag_image(b"abc", DEFAULT_VOCABULARY)


class GeminiTaggerAndRunnerTests(unittest.TestCase):
    def test_gemini_requires_key_and_model(self):
        with self.assertRaises(GeminiConfigError):
            GeminiTagger(api_key="", model_name="gemini-3.8-flash")
        with self.assertRaises(GeminiConfigError):
            GeminiTagger(api_key="secret-key", model_name="")

    def test_gemini_retries_invalid_json_and_429_without_network(self):
        responses = iter([
            RuntimeError("rate limit"),
            "{not valid json",
            '{"objects":[{"label":"wardrobe","box_2d":[100,100,800,400],"confidence":0.9}]}',
        ])
        sleeps: list[float] = []

        class FakeError(Exception):
            code = 429

        def fake_client_factory(**_kwargs):
            class FakeModels:
                def generate_content(self, **_kw):
                    nxt = next(responses)
                    if isinstance(nxt, RuntimeError):
                        raise FakeError("429")
                    return SimpleNamespace(text=nxt)

            return SimpleNamespace(models=FakeModels())

        tagger = GeminiTagger(
            api_key="test-secret-never-logged",
            model_name="gemini-3.8-flash",
            max_json_retries=2,
            max_transient_retries=2,
            client_factory=fake_client_factory,
            sleep_fn=sleeps.append,
            rng_fn=lambda a, b: 0.1,
        )
        detections = tagger.tag_image(b"jpeg-bytes", DEFAULT_VOCABULARY)
        self.assertEqual(len(detections), 1)
        self.assertEqual(detections[0].label, "wardrobe")
        self.assertEqual(len(sleeps), 1)

    def test_gemini_rejects_after_exhausting_json_retries(self):
        def fake_client_factory(**_kwargs):
            class FakeModels:
                def generate_content(self, **_kw):
                    return SimpleNamespace(text="still bad json")

            return SimpleNamespace(models=FakeModels())

        tagger = GeminiTagger(
            api_key="secret-key-xyz",
            model_name="gemini-3.8-flash",
            max_json_retries=2,
            client_factory=fake_client_factory,
            sleep_fn=lambda _: None,
        )
        with self.assertRaises(ValueError):
            tagger.tag_image(b"jpeg-bytes", DEFAULT_VOCABULARY)

    def test_runner_uses_cache_isolates_errors_and_validates_schema(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            img1 = root / "objects" / "p1" / "u1.bin"
            img2 = root / "objects" / "p1" / "u2.bin"
            img1.parent.mkdir(parents=True, exist_ok=True)
            _save_oriented_jpeg(img1, 800, 600, orientation=1)
            img2.write_bytes(b"corrupt-not-an-image")

            sha1 = hashlib.sha256(img1.read_bytes()).hexdigest()
            sha2 = hashlib.sha256(img2.read_bytes()).hexdigest()
            inputs = build_image_inputs(
                [
                    {"upload_id": "u1", "filename": "side1.jpg", "category": "room_image", "side": "side1", "sha256": sha1, "storage_key": "objects/p1/u1.bin"},
                    {"upload_id": "u2", "filename": "bad.jpg", "category": "room_image", "side": "side2", "sha256": sha2, "storage_key": "objects/p1/u2.bin"},
                ],
                root,
            )
            self.assertEqual([item.image_id for item in inputs], ["0001.jpg", "0002.jpg"])

            calls = {"count": 0}
            cache: dict[tuple[str, str, str, str], str] = {}

            class CountingMock(MockTagger):
                def tag_image(self, image_bytes, vocabulary, *, mime_type="image/jpeg"):
                    calls["count"] += 1
                    return super().tag_image(image_bytes, vocabulary, mime_type=mime_type)

            doc1 = run_object_tagging(
                project_id="proj-1",
                images=inputs,
                tagger=CountingMock(),
                cache_get=lambda s, m, p, v: cache.get((s, m, p, v)),
                cache_put=lambda s, m, p, v, _t, payload: cache.__setitem__((s, m, p, v), payload),
            )
            self.assertEqual(calls["count"], 1)
            self.assertEqual(len(doc1["images"]), 1)
            self.assertEqual(len(doc1["errors"]), 1)
            self.assertEqual(doc1["errors"][0]["image_id"], "0002.jpg")
            validate_object_tags_document(doc1)

            # Second run hits cache for valid image -> tagger is not called again
            doc2 = run_object_tagging(
                project_id="proj-1",
                images=[inputs[0]],
                tagger=CountingMock(),
                cache_get=lambda s, m, p, v: cache.get((s, m, p, v)),
                cache_put=lambda s, m, p, v, _t, payload: cache.__setitem__((s, m, p, v), payload),
            )
            self.assertEqual(calls["count"], 1)
            self.assertEqual(doc2["images"][0]["detections"], doc1["images"][0]["detections"])


if __name__ == "__main__":
    unittest.main()
