import hashlib
import io
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app import database, main, orchestration, preflight, settings as settings_mod, uploads
from app.auth import Identity, current_identity
from app.settings import Settings


def _make_jpeg_bytes(width: int = 800, height: int = 600, orientation: int | None = None, color: tuple[int, int, int] = (210, 190, 170)) -> bytes:
    img = Image.new("RGB", (width, height), color=color)
    buf = io.BytesIO()
    if orientation is not None:
        exif = Image.Exif()
        exif[0x0112] = orientation
        img.save(buf, format="JPEG", exif=exif.tobytes())
    else:
        img.save(buf, format="JPEG")
    return buf.getvalue()


def _upload_side_photos(client: TestClient, project_id: str, photos: dict[str, tuple[str, bytes]]) -> dict[str, str]:
    upload_ids: dict[str, str] = {}
    for side, (filename, content) in photos.items():
        digest = hashlib.sha256(content).hexdigest()
        init = client.post(
            f"/v1/projects/{project_id}/uploads",
            json={
                "filename": filename,
                "content_type": "image/jpeg",
                "byte_size": len(content),
                "sha256": digest,
                "category": "room_image",
                "side": side,
            },
        )
        assert init.status_code == 201, init.text
        upload_id = init.json()["upload_id"]
        part = client.put(
            f"/v1/uploads/{upload_id}/parts/0",
            content=content,
            headers={"Content-Type": "application/octet-stream", "X-Chunk-SHA256": digest},
        )
        assert part.status_code == 200, part.text
        done = client.post(f"/v1/uploads/{upload_id}/complete", json={})
        assert done.status_code == 200, done.text
        upload_ids[side] = upload_id
    return upload_ids


class ObjectTaggingApiTests(unittest.TestCase):
    def _patch_settings(self, settings: Settings):
        return (
            patch.object(database, "get_settings", return_value=settings),
            patch.object(main, "get_settings", return_value=settings),
            patch.object(orchestration, "get_settings", return_value=settings),
            patch.object(preflight, "get_settings", return_value=settings),
            patch.object(uploads, "get_settings", return_value=settings),
            patch.object(settings_mod, "get_settings", return_value=settings),
        )

    def test_sqlite_migration_preserves_existing_rows_and_adds_object_tagging(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "legacy.sqlite3"
            conn = sqlite3.connect(db_path)
            conn.executescript(
                """
                CREATE TABLE projects (
                    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL,
                    project_name TEXT NOT NULL, room_name TEXT NOT NULL, units TEXT NOT NULL,
                    known_distance REAL NOT NULL, ceiling_height REAL, created_at TEXT NOT NULL
                );
                CREATE TABLE uploads (
                    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
                    original_name TEXT NOT NULL, content_type TEXT NOT NULL,
                    category TEXT NOT NULL CHECK (category IN ('room_image','extra_image','video','floor_plan','sensor_data')),
                    side TEXT, byte_size INTEGER NOT NULL, expected_sha256 TEXT, actual_sha256 TEXT,
                    status TEXT NOT NULL, storage_key TEXT, created_at TEXT NOT NULL
                );
                CREATE TABLE upload_parts (
                    upload_id TEXT NOT NULL, part_number INTEGER NOT NULL, byte_size INTEGER NOT NULL,
                    sha256 TEXT NOT NULL, storage_key TEXT NOT NULL, PRIMARY KEY(upload_id, part_number)
                );
                CREATE TABLE jobs (
                    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
                    kind TEXT NOT NULL CHECK (kind IN ('capture_preflight', 'sparse_reconstruction')),
                    contract_version TEXT NOT NULL DEFAULT 'spatial-job.v1',
                    input_json TEXT NOT NULL DEFAULT '{}',
                    status TEXT NOT NULL, report_json TEXT, output_json TEXT, error_code TEXT,
                    attempt_count INTEGER NOT NULL DEFAULT 0, worker_id TEXT, started_at TEXT,
                    finished_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                INSERT INTO projects VALUES ('p1', 't1', 'u1', 'Legacy', 'Room', 'm', 2.0, 2.5, '2026-01-01');
                INSERT INTO jobs (id, project_id, tenant_id, kind, status, created_at, updated_at)
                VALUES ('j1', 'p1', 't1', 'capture_preflight', 'completed', '2026-01-01', '2026-01-01');
                """
            )
            conn.commit()
            conn.close()

            settings = Settings(database_path=db_path, storage_root=Path(tmp) / "storage", reconstruction_root=Path(tmp) / "recon")
            with patch.object(database, "get_settings", return_value=settings):
                database.initialize_database()
                with database.connect() as db:
                    proj = db.execute("SELECT id, external_vision_opt_in FROM projects WHERE id='p1'").fetchone()
                    self.assertEqual(proj["id"], "p1")
                    self.assertEqual(proj["external_vision_opt_in"], 0)
                    job = db.execute("SELECT id, kind FROM jobs WHERE id='j1'").fetchone()
                    self.assertEqual(job["kind"], "capture_preflight")
                    job_sql = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='jobs'").fetchone()["sql"]
                    self.assertIn("'object_tagging'", job_sql)
                    tables = {r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
                    self.assertIn("object_tag_cache", tables)
                    self.assertIn("object_tag_revisions", tables)

    def test_end_to_end_mock_tagging_cache_revisions_and_tenant_isolation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            settings = Settings(
                database_path=root / "capture.sqlite3",
                storage_root=root / "storage",
                reconstruction_root=root / "reconstruction",
                tagger_backend="mock",
            )
            identity_a = Identity(tenant_id="tenant-a", user_id="user-a")
            main.app.dependency_overrides[current_identity] = lambda: identity_a
            patches = self._patch_settings(settings)
            try:
                with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], TestClient(main.app) as client:
                    proj_resp = client.post(
                        "/v1/projects",
                        json={
                            "project_name": "Apt 4B",
                            "room_name": "Bedroom",
                            "units": "m",
                            "known_distance": 2.2,
                            "sop_acknowledgments": ["overlap", "corners_openings", "steady_lighting"],
                        },
                    )
                    self.assertEqual(proj_resp.status_code, 201, proj_resp.text)
                    project_id = proj_resp.json()["project_id"]

                    # Upload 4 photos (including rotated EXIF on side1)
                    photos = {
                        "side1": ("s1.jpg", _make_jpeg_bytes(900, 600, orientation=6, color=(200, 180, 160))),
                        "side2": ("s2.jpg", _make_jpeg_bytes(800, 600, color=(180, 200, 160))),
                        "side3": ("s3.jpg", _make_jpeg_bytes(800, 600, color=(160, 180, 200))),
                        "side4": ("s4.jpg", _make_jpeg_bytes(800, 600, color=(200, 160, 180))),
                    }
                    upload_ids = _upload_side_photos(client, project_id, photos)

                    # Cannot start object_tagging before preflight completes
                    pre_check = client.post(f"/v1/projects/{project_id}/tagging-jobs", json={})
                    self.assertEqual(pre_check.status_code, 409)

                    # Queue and run preflight
                    pf = client.post(f"/v1/projects/{project_id}/preflight-jobs", json={})
                    self.assertEqual(pf.status_code, 202)
                    self.assertTrue(orchestration.process_one_job())

                    # Now queue object_tagging WITHOUT running sparse_reconstruction
                    tag_job_resp = client.post(f"/v1/projects/{project_id}/tagging-jobs", json={})
                    self.assertEqual(tag_job_resp.status_code, 202, tag_job_resp.text)
                    tag_job_id = tag_job_resp.json()["job_id"]
                    self.assertEqual(tag_job_resp.json()["kind"], "object_tagging")

                    # Execute tagging job via worker function
                    self.assertTrue(orchestration.process_one_job())

                    polled = client.get(f"/v1/jobs/{tag_job_id}")
                    self.assertEqual(polled.status_code, 200)
                    self.assertEqual(polled.json()["status"], "completed")
                    self.assertGreater(polled.json()["result"]["output"]["detection_count"], 0)

                    # Download artifact
                    art = client.get(f"/v1/jobs/{tag_job_id}/artifacts/object_tags.json")
                    self.assertEqual(art.status_code, 200, art.text)
                    doc = art.json()
                    self.assertEqual(doc["schema_version"], "object-tags.v1")
                    self.assertEqual(len(doc["images"]), 4)
                    # side1 was 900x600 with Orientation=6 -> EXIF-corrected 600x900
                    side1_img = next(item for item in doc["images"] if item["side"] == "side1")
                    self.assertEqual((side1_img["width"], side1_img["height"]), (600, 900))

                    # EXIF-corrected image endpoint matches 600x900
                    img_resp = client.get(f"/v1/projects/{project_id}/images/{upload_ids['side1']}")
                    self.assertEqual(img_resp.status_code, 200)
                    with Image.open(io.BytesIO(img_resp.content)) as served:
                        self.assertEqual(served.size, (600, 900))

                    # Second tagging run hits SQLite cache (MockTagger.tag_image not invoked again)
                    ENGINE_ROOT = Path(__file__).resolve().parents[3] / "spatial-engine"
                    if str(ENGINE_ROOT) not in sys.path:
                        sys.path.insert(0, str(ENGINE_ROOT))
                    from tagging.mock_tagger import MockTagger

                    with patch.object(MockTagger, "tag_image", side_effect=AssertionError("should use cache")):
                        second_job = client.post(f"/v1/projects/{project_id}/tagging-jobs", json={})
                        self.assertEqual(second_job.status_code, 202)
                        self.assertTrue(orchestration.process_one_job())
                        self.assertEqual(client.get(f"/v1/jobs/{second_job.json()['job_id']}").json()["status"], "completed")

                    # Review workspace: initial proposed state (revision=0)
                    ws0 = client.get(f"/v1/projects/{project_id}/object-tags")
                    self.assertEqual(ws0.status_code, 200, ws0.text)
                    self.assertEqual(ws0.json()["revision"], 0)
                    self.assertEqual(ws0.json()["review_state"], "proposed")

                    # Edit: accept one, rename one, delete rest, add manual tag -> save revision 1
                    edited_images = ws0.json()["document"]["images"]
                    first_det = edited_images[0]["detections"][0]
                    first_det["status"] = "accepted"
                    edited_images[0]["detections"] = [
                        first_det,
                        {
                            "id": "det-manual-1",
                            "canonical_label": "desk",
                            "raw_label": "study desk",
                            "bbox_norm": [0.15, 0.25, 0.45, 0.65],
                            "confidence": 1.0,
                            "source": "manual",
                            "status": "edited",
                        },
                    ]
                    rev1 = client.post(
                        f"/v1/projects/{project_id}/object-tag-revisions",
                        json={"parent_revision": 0, "review_state": "reviewed", "images": edited_images},
                    )
                    self.assertEqual(rev1.status_code, 201, rev1.text)
                    self.assertEqual(rev1.json()["revision"], 1)
                    self.assertEqual(rev1.json()["review_state"], "reviewed")

                    # Optimistic concurrency conflict if stale parent_revision=0 is reused
                    stale = client.post(
                        f"/v1/projects/{project_id}/object-tag-revisions",
                        json={"parent_revision": 0, "review_state": "reviewed", "images": edited_images},
                    )
                    self.assertEqual(stale.status_code, 409)

                    # Reopen returns revision 1
                    reopened = client.get(f"/v1/projects/{project_id}/object-tags")
                    self.assertEqual(reopened.json()["revision"], 1)
                    self.assertEqual(len(reopened.json()["document"]["images"][0]["detections"]), 2)

                    # Tenant isolation checks
                    main.app.dependency_overrides[current_identity] = lambda: Identity(tenant_id="tenant-b", user_id="user-b")
                    self.assertEqual(client.get(f"/v1/projects/{project_id}/object-tags").status_code, 404)
                    self.assertEqual(client.post(f"/v1/projects/{project_id}/tagging-jobs", json={}).status_code, 404)
                    self.assertEqual(client.post(f"/v1/projects/{project_id}/object-tag-revisions", json={"images": edited_images}).status_code, 404)
                    self.assertEqual(client.get(f"/v1/projects/{project_id}/images/{upload_ids['side1']}").status_code, 404)
                    self.assertEqual(client.get(f"/v1/jobs/{tag_job_id}").status_code, 404)
                    self.assertEqual(client.get(f"/v1/jobs/{tag_job_id}/artifacts/object_tags.json").status_code, 404)
            finally:
                main.app.dependency_overrides.clear()

    def test_gemini_backend_enforces_privacy_opt_in_before_sending(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            settings = Settings(
                database_path=root / "capture.sqlite3",
                storage_root=root / "storage",
                reconstruction_root=root / "reconstruction",
                tagger_backend="gemini",
                gemini_api_key="dummy-key-unused",
                gemini_model="gemini-3.8-flash",
                gemini_allow_third_party_upload=False,
            )
            identity = Identity(tenant_id="tenant-a", user_id="user-a")
            main.app.dependency_overrides[current_identity] = lambda: identity
            patches = self._patch_settings(settings)
            try:
                with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], TestClient(main.app) as client:
                    project_id = client.post(
                        "/v1/projects",
                        json={
                            "project_name": "Privacy Check",
                            "known_distance": 2.0,
                            "sop_acknowledgments": ["overlap", "corners_openings", "steady_lighting"],
                        },
                    ).json()["project_id"]
                    photos = {f"side{i}": (f"s{i}.jpg", _make_jpeg_bytes()) for i in range(1, 5)}
                    _upload_side_photos(client, project_id, photos)
                    client.post(f"/v1/projects/{project_id}/preflight-jobs", json={})
                    self.assertTrue(orchestration.process_one_job())

                    # Blocked when server flag is false
                    blocked_server = client.post(f"/v1/projects/{project_id}/tagging-jobs", json={"external_vision_opt_in": True})
                    self.assertEqual(blocked_server.status_code, 409)

                    # Even if server flag becomes true, blocked when project opt-in is false
                    settings.gemini_allow_third_party_upload = True
                    client.post(f"/v1/projects/{project_id}/tagging-jobs", json={"external_vision_opt_in": False})
                    blocked_proj = client.post(f"/v1/projects/{project_id}/tagging-jobs", json={})
                    self.assertEqual(blocked_proj.status_code, 409)

                    # Worker defense-in-depth: if a job was queued without opt-in, worker fails cleanly without calling Gemini
                    job_id = "manual-unopted-job"
                    with database.connect() as db:
                        pf = db.execute("SELECT input_json FROM jobs WHERE project_id=? AND kind='capture_preflight'", (project_id,)).fetchone()
                        env_dict = json.loads(pf["input_json"])
                        env_dict["job_id"] = job_id
                        env_dict["job_type"] = "object_tagging"
                        env_dict["input"]["project"]["external_vision_opt_in"] = False
                        db.execute(
                            """INSERT INTO jobs(id,project_id,tenant_id,kind,contract_version,input_json,status,created_at,updated_at)
                               VALUES(?,?,?,'object_tagging','spatial-job.v1',?,'queued',datetime('now'),datetime('now'))""",
                            (job_id, project_id, "tenant-a", json.dumps(env_dict)),
                        )
                    self.assertTrue(orchestration.process_one_job())
                    job_row = client.get(f"/v1/jobs/{job_id}").json()
                    self.assertEqual(job_row["status"], "failed")
                    self.assertEqual(job_row["error_code"], "external_vision_opt_in_required")
            finally:
                main.app.dependency_overrides.clear()


if __name__ == "__main__":
    unittest.main()
