# NammaSpace Automated Object Tagging — Architecture & 3D Lifting Design

**Status:** Phase 1 & 2 implemented (2D detection, caching, human review); Phase 3 (2D-to-3D lifting & SAM 3) is **design only**.

---

## 1. Architecture Overview

The object-tagging subsystem is split cleanly across three layers so vision backends can be swapped without changing API contracts, storage schemas, or UI components:

1. **Tagger & Geometry Engine (`spatial-engine/tagging/`)**
   - `ObjectTagger` (`base.py`): abstract contract `tag_image(image_bytes, vocabulary, *, mime_type) -> list[RawDetection]`.
   - Implementations:
     - `GeminiTagger` (`gemini_tagger.py`): calls Google Gemini structured outputs (`google-genai` SDK, `temperature=0.0`, Pydantic `response_schema`, `PROMPT_VERSION="object-tag-v1"`), retries invalid JSON up to 2 times, applies exponential backoff with jitter on `429`/`5xx`/timeouts.
     - `MockTagger` (`mock_tagger.py`): deterministic, zero-network fixtures keyed by image SHA-256 for tests, CI, and local development.
     - `SAM3Tagger` (`base.py`): reserved stub for future open-vocabulary segmentation.
   - Normalization & Post-processing (`geometry.py`, `vocabulary.py`):
     - Applies EXIF orientation (`ImageOps.exif_transpose`) matching `backend/api/app/preflight.py`, downscales longest edge to `TAGGER_MAX_IMAGE_SIDE` (default `1536` px) before upload, and records EXIF-corrected original `(width, height)`.
     - Converts Gemini's `[ymin, xmin, ymax, xmax]` (0–1000) to normalized `[x0, y0, x1, y1]` (0–1) and optional `polygon_norm` (`[[x, y], ...]`).
     - Maps `raw_label` to canonical room vocabulary (`cupboard`, `table`, `chair`, `sofa`, `bed`, `window`, `door`, `tv`, `fridge`, `shelf`, etc., plus `"other"`).
     - Computes a heuristic `confidence` score (never treating `model_confidence` as calibrated), drops tiny/full-frame implausible boxes, and applies per-canonical-label IoU NMS (`0.55`).
2. **Backend API & Durable Worker (`backend/api/app/`)**
   - `POST /v1/projects/{project_id}/tagging-jobs`: queues an `object_tagging` job using the `spatial-job.v1` envelope after `capture_preflight` completes (independent of `sparse_reconstruction`).
   - `worker.py` / `orchestration.py`: claims queued jobs atomically, checks SQLite cache `object_tag_cache` keyed by `(sha256, model, prompt_version, vocabulary_hash)`, runs `run_object_tagging` with bounded concurrency, validates against `spatial-engine/contracts/object_tags.schema.json`, and stores `object_tags.json`.
   - `GET /v1/jobs/{job_id}/artifacts/object_tags.json`: tenant-scoped artifact download.
   - `GET /v1/projects/{project_id}/images/{upload_id}`: serves EXIF-transposed RGB JPEG images so UI overlay coordinates match backend coordinates identically.
   - `GET /v1/projects/{project_id}/object-tags` & `POST /v1/projects/{project_id}/object-tag-revisions`: immutable human-review revision history (`proposed`, `needs_review`, `reviewed`, `approved`) supporting accept, rename, delete, and manual bounding boxes.
3. **Workbench UI (`frontend/namma-space/src/workbench/ObjectTagsPanel.tsx`)**
   - Integrated into both post-preflight `ProjectIntake.tsx` and reopened projects in `ProjectLibrary.tsx`.
   - Renders normalized SVG box/polygon overlays, per-label colors & toggles, selection/rename/accept/delete controls, drag-to-draw manual bounding boxes, and revision saving.

---

## 2. `object_tags.json` Schema (`object-tags.v1`)

Defined formally in [`spatial-engine/contracts/object_tags.schema.json`](../spatial-engine/contracts/object_tags.schema.json):

```json
{
  "schema_version": "object-tags.v1",
  "project_id": "uuid",
  "tagger": "gemini | mock | sam3 | manual",
  "model": "gemini-3.8-flash",
  "prompt_version": "object-tag-v1",
  "generated_at": "2026-12-17T00:00:00+00:00",
  "images": [
    {
      "image_id": "0001.jpg",
      "upload_id": "uuid",
      "filename": "living-room-1.jpg",
      "side": "side1",
      "sha256": "<64-hex>",
      "width": 1920,
      "height": 1080,
      "detections": [
        {
          "id": "det-a1b2c3d4e5f6",
          "canonical_label": "cupboard",
          "raw_label": "wardrobe",
          "bbox_norm": [0.08, 0.12, 0.39, 0.86],
          "polygon_norm": [[0.08, 0.12], [0.39, 0.12], [0.39, 0.86], [0.08, 0.86]],
          "model_confidence": 0.91,
          "confidence": 0.881,
          "source": "gemini",
          "status": "proposed"
        }
      ]
    }
  ],
  "errors": [
    { "image_id": "0003.jpg", "message": "Image decode failed" }
  ]
}
```

### Forward-Compatibility for 3D Lifting
- `image_id` (`0001.jpg`, `0002.jpg`, ...) is generated using the exact same `(side or "side5", upload_id)` sort order as `spatial-engine/reconstruction/ingest.py`, matching the `NAME` column in COLMAP `sfm/sparse/0/images.txt`.
- `upload_id` and `sha256` remain stable keys linking back to `capture-ingest.json` and `uploads`.
- Every detection carries a stable `id` (`det-...`) preserved across human-review revisions so 3D object instances can cite the exact 2D detections that produced them.

---

## 3. Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `TAGGER_BACKEND` | `gemini` | Selects detector backend (`gemini`, `mock`, or reserved `sam3`). |
| `GEMINI_MODEL` | `gemini-3.8-flash` | Gemini model ID passed to `google-genai` (see `ai.google.dev/gemini-api/docs/models`). |
| `GEMINI_API_KEY` | `""` | Server-side API key. Never logged, committed, or returned to frontend. |
| `GEMINI_ALLOW_THIRD_PARTY_UPLOAD` | `false` | Server-wide privacy gate; must be `true` before any image leaves the server for Gemini. |
| `TAGGER_MAX_IMAGE_SIDE` | `1536` | Longest edge in pixels after EXIF normalization before sending to tagger. |
| `TAGGER_CONCURRENCY` | `2` | Max concurrent image requests per `object_tagging` job. |
| `TAGGER_TIMEOUT_SECONDS` | `60.0` | Per-request HTTP timeout passed via `types.HttpOptions(timeout=ms)`. |

---

## 4. Cost & Privacy Controls

1. **Dual Opt-In Gate (Tenant/Project + Server):**
   - Room photos contain private residential or architectural interiors.
   - Sending photos to Gemini is blocked at both API submission (`POST /v1/projects/{id}/tagging-jobs`) and worker execution (`_object_tagging`) unless **both**:
     1. Server config sets `GEMINI_ALLOW_THIRD_PARTY_UPLOAD=true`, **and**
     2. The project/job explicitly records `external_vision_opt_in=true` (confirmed via UI consent checkbox).
   - `TAGGER_BACKEND=mock` performs zero network calls and works without third-party upload opt-in.
2. **Spend & Latency Controls:**
   - **SHA-256 Caching:** Raw model responses are cached in SQLite `object_tag_cache` keyed by `(sha256, model, prompt_version, vocabulary_hash)`. Re-running tagging or adding extra photos does not re-bill unchanged photos.
   - **Image Downscaling:** Images are downscaled to `max_side=1536` JPEG before transmission, bounding token/payload size.
   - **Bounded Concurrency & Retries:** `ThreadPoolExecutor(max_workers=TAGGER_CONCURRENCY)` limits burst rate; exponential backoff with jitter prevents 429 retry storms; max 2 JSON schema retries bound per-image cost.

---

## 5. Next-Stage Design: 2D-to-3D Object Lifting (Not Implemented)

Once both **reviewed 2D object tags** (`GET /v1/projects/{id}/object-tags` or `object_tags.json`) and **COLMAP sparse/dense outputs** (`sparse_reconstruction` job artifacts: `capture_manifest`, `camera_poses` = `images.txt`, `cameras.txt`, `sparse_points` = `points3D.txt`, and optional `surface.ply`) exist for a project:

```text
Reviewed 2D Tags (object_tags.json) ─┐
                                     ├─> [1. Point-in-Mask Projection] ─> [2. Multi-View Clustering/Voting] ─> [3. 3D Box Fit]
COLMAP Poses + Points / Surface PLY ─┘                                                                                │
                                                                                                                      v
                                                                                              [4. Metric Scaling Gate (if registered)]
```

1. **Match Images to Registered Cameras:**
   - Join each `object_tags.json` image entry to `images.txt` by `image_id` (verified via `capture-ingest.json` `upload_id` / `source_sha256`).
   - Account for any `common_center_crop_applied` offset recorded in `capture-ingest.json` (`source_width_px`, `source_height_px` -> `width_px`, `height_px`) before projecting pixels.
2. **Project 3D Points / Mesh Vertices into 2D Detections:**
   - Using camera intrinsics (`cameras.txt`) and pose `(qvec, tvec)` (`images.txt`), project `points3D.txt` (and, if available, `dense/surface.ply` vertices) into each registered image plane `(u, v)`.
   - Collect 3D points falling inside each `accepted`/`edited` (or `proposed`) detection's `polygon_norm` (preferred when present) or `bbox_norm`, filtering outliers by depth percentile (e.g., reject background wall points behind the foreground median depth).
3. **Cross-View Association & Voting:**
   - Two detections `(d_i, d_j)` from different views with compatible `canonical_label` vote for the same 3D object instance when their 3D point sets overlap (3D IoU / shared COLMAP `POINT3D_ID` Jaccard similarity > threshold) or when their viewing rays intersect within a label-appropriate radius.
   - Record supporting `detection_ids` and view count (`support_views`); single-view detections are flagged `low_confidence_single_view`.
4. **3D Bounding Box Fitting:**
   - Fit an upright (gravity-aligned Y-up or Z-up per `wireframe.schema.json` `coordinateFrame`) oriented 3D bounding box (2D PCA footprint on the floor plane + vertical `[min_y, max_y]` percentiles) from the clustered 3D points/surface subset.
   - Clamp bottom to the Stage 1 floor plane when supported by floor proximity heuristics for floor-standing categories (`sofa`, `bed`, `table`, `cupboard`, `fridge`).
5. **Metric Sizing Gate:**
   - Store dimensions as relative/SfM units unless `sparse_reconstruction.output.metric_scale_registered == true` (or a registered Stage 1 metric transform exists).
   - Only emit `dimensions_m` / `units` as metric measurements once metric scale is registered; otherwise mark dimensions `unscaled_relative` and exclude from dimensional claims.
6. **Output Contract:**
   - Emit Stage 3 `object_instances` compatible with `TODO.md` Phase 4 (each instance storing `id`, `canonical_label`, `center`, `extents`, `yaw`, `confidence`, `source_detection_ids`, `metric_scaled`, and `review_state: "proposed"`).

---

## 6. Slotting In a SAM 3 Backend

`SAM3Tagger` (`spatial-engine/tagging/base.py`) implements the exact same `ObjectTagger` ABC:

1. **Interface Match:** `SAM3Tagger.tag_image(image_bytes, vocabulary, *, mime_type)` takes the vocabulary list as open-vocabulary text prompts and returns `list[RawDetection]` with `coords_normalized_01=True` (for native `[0, 1]` boxes/polygons) or `0..1000`.
2. **Rich Masks for Lifting:** SAM 3 returns crisp instance `polygon_2d` contours, which directly improve Step 2 of 3D lifting (fewer background wall points bleed into foreground furniture masks compared to loose bounding boxes).
3. **Zero Schema or UI Changes:** `object_tags.schema.json`, `object_tag_cache`, `object_tag_revisions`, and `ObjectTagsPanel.tsx` already support `source: "sam3"` and `polygon_norm` SVG rendering out of the box. Selecting `TAGGER_BACKEND=sam3` requires only implementing `SAM3Tagger.tag_image` and configuring model weights/endpoint in `Settings`.

---

## 7. Demo Viewer Labels (`?view=demo` / `labels.json`)

The `?view=demo` scenes (`supermarket-001`, `playroom`, `room-001`) ship as prebuilt `.sog` splats without source COLMAP models or keyframes in the repository.

- **Optional runtime overlay (`App.tsx` + `ViewerCanvas.tsx`):**
  - `App.tsx` checks `/scenes/<scene.id>/labels.json` (`object-tags-3d.v1` schema). When missing (`404`), nothing is shown or fabricated.
  - When present, `ViewerCanvas.tsx` transforms each instance from splat-local space through `scene.transform` (position, Euler rotation, scale from `sceneConfig.ts` / `EditorPanel`) unless `coordinate_frame === "viewer_world"`, and projects billboard pill labels via `camera.worldToScreen`.
- **Offline generator (`pipeline/tools/generate_scene_labels.py`):**
  - Runs the same `MockTagger`/`GeminiTagger` + `lift_object_tags_to_3d` pipeline on a scene's COLMAP sparse dir (`cameras.txt`, `images.txt`, `points3D.txt`) and keyframes, optionally applies a `level_splat.py` `level.json` 4×4 matrix, validates against `spatial-engine/contracts/object_tags_3d.schema.json`, and writes `frontend/namma-space/public/scenes/<id>/labels.json`.
  - If a scene has no COLMAP data available, pass `--skip-missing` to skip cleanly.
  - Note: Any transform tweaked in `EditorPanel` (which only edits client state) or `sceneCatalog.ts`/`sceneConfig.ts` (`transform.position/rotation/scale`) is applied on top of splat-local coordinates by `ViewerCanvas.tsx`.
