import hashlib
import io
import json
import math
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app import database, main, orchestration, preflight, settings as settings_mod, uploads
from app.auth import Identity, current_identity
from app.settings import Settings


def _jpeg_bytes(width: int = 800, height: int = 600, color: tuple[int, int, int] = (200, 190, 175)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color=color).save(buf, format="JPEG")
    return buf.getvalue()


def _look_at(eye: np.ndarray, target: np.ndarray) -> tuple[tuple[float, float, float, float], tuple[float, float, float]]:
    fwd = target - eye
    fwd /= np.linalg.norm(fwd)
    right = np.cross(fwd, np.array([0.0, -1.0, 0.0]))
    if np.linalg.norm(right) < 1e-6:
        right = np.array([1.0, 0.0, 0.0])
    right /= np.linalg.norm(right)
    down = np.cross(fwd, right)
    rot = np.vstack([right, down, fwd])
    tvec = -rot @ eye
    tr = float(np.trace(rot))
    s = 0.5 / math.sqrt(max(1e-9, tr + 1.0))
    qw = 0.25 / s
    qx = (rot[2, 1] - rot[1, 2]) * s
    qy = (rot[0, 2] - rot[2, 0]) * s
    qz = (rot[1, 0] - rot[0, 1]) * s
    return (qw, qx, qy, qz), (float(tvec[0]), float(tvec[1]), float(tvec[2]))


class TagLiftingApiTests(unittest.TestCase):
    def _patch_settings(self, settings: Settings):
        return (
            patch.object(database, "get_settings", return_value=settings),
            patch.object(main, "get_settings", return_value=settings),
            patch.object(orchestration, "get_settings", return_value=settings),
            patch.object(preflight, "get_settings", return_value=settings),
            patch.object(uploads, "get_settings", return_value=settings),
            patch.object(settings_mod, "get_settings", return_value=settings),
        )

    def test_sqlite_migration_adds_object_tag_lifting_preserving_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "pre_lifting.sqlite3"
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
                    kind TEXT NOT NULL CHECK (kind IN ('capture_preflight', 'sparse_reconstruction', 'object_tagging')),
                    contract_version TEXT NOT NULL DEFAULT 'spatial-job.v1',
                    input_json TEXT NOT NULL DEFAULT '{}',
                    status TEXT NOT NULL, report_json TEXT, output_json TEXT, error_code TEXT,
                    attempt_count INTEGER NOT NULL DEFAULT 0, worker_id TEXT, started_at TEXT,
                    finished_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                INSERT INTO projects VALUES ('p1', 't1', 'u1', 'Room', 'R1', 'm', 2.0, 2.5, '2026-01-01');
                INSERT INTO jobs (id, project_id, tenant_id, kind, status, created_at, updated_at)
                VALUES ('j1', 'p1', 't1', 'object_tagging', 'completed', '2026-01-01', '2026-01-01');
                """
            )
            conn.commit()
            conn.close()

            settings = Settings(database_path=db_path, storage_root=Path(tmp) / "s", reconstruction_root=Path(tmp) / "r")
            with patch.object(database, "get_settings", return_value=settings):
                database.initialize_database()
                with database.connect() as db:
                    job_sql = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='jobs'").fetchone()["sql"]
                    self.assertIn("'object_tag_lifting'", job_sql)
                    self.assertEqual(db.execute("SELECT kind FROM jobs WHERE id='j1'").fetchone()["kind"], "object_tagging")

    def test_lifting_job_lifecycle_revision_rerun_auto_chain_and_tenant_isolation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            settings = Settings(
                database_path=root / "capture.sqlite3",
                storage_root=root / "storage",
                reconstruction_root=root / "reconstruction",
                tagger_backend="mock",
                auto_lift_after_tagging=False,
            )
            identity_a = Identity(tenant_id="tenant-a", user_id="user-a")
            main.app.dependency_overrides[current_identity] = lambda: identity_a
            patches = self._patch_settings(settings)
            try:
                with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], TestClient(main.app) as client:
                    project_id = client.post(
                        "/v1/projects",
                        json={
                            "project_name": "Lifting Test",
                            "known_distance": 2.5,
                            "sop_acknowledgments": ["overlap", "corners_openings", "steady_lighting"],
                        },
                    ).json()["project_id"]

                    for i in range(1, 5):
                        raw = _jpeg_bytes(color=(150 + i * 10, 140, 130))
                        sha = hashlib.sha256(raw).hexdigest()
                        uid = client.post(
                            f"/v1/projects/{project_id}/uploads",
                            json={
                                "filename": f"s{i}.jpg",
                                "content_type": "image/jpeg",
                                "byte_size": len(raw),
                                "sha256": sha,
                                "category": "room_image",
                                "side": f"side{i}",
                            },
                        ).json()["upload_id"]
                        client.put(
                            f"/v1/uploads/{uid}/parts/0",
                            content=raw,
                            headers={"Content-Type": "application/octet-stream", "X-Chunk-SHA256": sha},
                        )
                        client.post(f"/v1/uploads/{uid}/complete", json={})

                    client.post(f"/v1/projects/{project_id}/preflight-jobs", json={})
                    self.assertTrue(orchestration.process_one_job())

                    # Missing reconstruction & tags -> 409
                    self.assertEqual(client.post(f"/v1/projects/{project_id}/tag-lifting-jobs", json={}).status_code, 409)

                    # Seed a completed synthetic sparse_reconstruction job matching ingest image names 0001..0004
                    recon_job_id = "recon-synth-1"
                    recon_dir = root / "reconstruction" / project_id / recon_job_id
                    sparse_dir = recon_dir / "sfm" / "sparse" / "0"
                    sparse_dir.mkdir(parents=True, exist_ok=True)
                    (sparse_dir / "cameras.txt").write_text("1 PINHOLE 800 600 650 650 400 300\n", encoding="utf-8")

                    rng = np.random.default_rng(11)
                    table_pts = np.array([0.0, 0.2, 2.8]) + rng.uniform([-0.25, -0.15, -0.2], [0.25, 0.15, 0.2], size=(30, 3))
                    (sparse_dir / "points3D.txt").write_text(
                        "\n".join(f"{idx} {x:.6f} {y:.6f} {z:.6f} 190 150 120 0.3 1 0" for idx, (x, y, z) in enumerate(table_pts, start=1)) + "\n",
                        encoding="utf-8",
                    )
                    qvec, tvec = _look_at(np.array([0.0, 0.0, 0.0]), np.array([0.0, 0.2, 2.8]))
                    img_lines = []
                    for idx in range(1, 5):
                        img_lines.append(f"{idx} {qvec[0]} {qvec[1]} {qvec[2]} {qvec[3]} {tvec[0]} {tvec[1]} {tvec[2]} 1 {idx:04d}.jpg")
                        img_lines.append("")
                    (sparse_dir / "images.txt").write_text("\n".join(img_lines) + "\n", encoding="utf-8")

                    recon_result = {
                        "result_version": "spatial-result.v1",
                        "job_id": recon_job_id,
                        "job_type": "sparse_reconstruction",
                        "status": "succeeded",
                        "output": {"metric_scale_registered": False, "surface_generated": False},
                        "artifacts": [{"name": "sparse_points", "url": f"/v1/jobs/{recon_job_id}/artifacts/sparse_points", "media_type": "text/plain"}],
                    }
                    with database.transaction(immediate=True) as db:
                        db.execute(
                            """INSERT INTO jobs(id,project_id,tenant_id,kind,contract_version,input_json,status,output_json,created_at,updated_at)
                               VALUES(?,?,?,'sparse_reconstruction','spatial-job.v1','{}','completed',?,datetime('now'),datetime('now'))""",
                            (recon_job_id, project_id, "tenant-a", json.dumps(recon_result)),
                        )

                    # Still 409 because object tagging has not run yet
                    self.assertEqual(client.post(f"/v1/projects/{project_id}/tag-lifting-jobs", json={}).status_code, 409)

                    # Run mock tagging (force a centered detection covering table_pts)
                    ENGINE_ROOT = Path(__file__).resolve().parents[3] / "spatial-engine"
                    if str(ENGINE_ROOT) not in sys.path:
                        sys.path.insert(0, str(ENGINE_ROOT))
                    from tagging import MockTagger, RawDetection

                    with patch.object(
                        MockTagger,
                        "tag_image",
                        return_value=[RawDetection(label="table", box_2d=(300, 300, 750, 700), model_confidence=0.92)],
                    ):
                        tag_resp = client.post(f"/v1/projects/{project_id}/tagging-jobs", json={})
                        self.assertEqual(tag_resp.status_code, 202)
                        self.assertTrue(orchestration.process_one_job())

                    # Queue & run lifting
                    lift_resp = client.post(f"/v1/projects/{project_id}/tag-lifting-jobs", json={})
                    self.assertEqual(lift_resp.status_code, 202, lift_resp.text)
                    lift_job_id = lift_resp.json()["job_id"]
                    self.assertTrue(orchestration.process_one_job())

                    job_info = client.get(f"/v1/jobs/{lift_job_id}").json()
                    self.assertEqual(job_info["status"], "completed")
                    self.assertEqual(job_info["result"]["output"]["source_tags_revision"], 0)

                    art = client.get(f"/v1/jobs/{lift_job_id}/artifacts/object_tags_3d.json")
                    self.assertEqual(art.status_code, 200)
                    doc0 = art.json()
                    self.assertEqual(doc0["schema_version"], "object-tags-3d.v1")
                    self.assertEqual(doc0["instances"][0]["label"], "table")
                    self.assertEqual(doc0["instances"][0]["supporting_views"], 4)
                    self.assertFalse(doc0["metric"])

                    # Edit 2D tag label to 'desk', save revision 1, enable AUTO_LIFT_AFTER_TAGGING -> auto-queues & lifts rev 1
                    settings.auto_lift_after_tagging = True
                    ws2d = client.get(f"/v1/projects/{project_id}/object-tags").json()
                    imgs2d = ws2d["document"]["images"]
                    for im in imgs2d:
                        for det in im["detections"]:
                            det["canonical_label"] = "desk"
                            det["status"] = "edited"
                    rev_resp = client.post(
                        f"/v1/projects/{project_id}/object-tag-revisions",
                        json={"parent_revision": 0, "review_state": "reviewed", "images": imgs2d},
                    )
                    self.assertEqual(rev_resp.status_code, 201)
                    # Auto-chained lifting job should be queued
                    self.assertTrue(orchestration.process_one_job())

                    ws3d = client.get(f"/v1/projects/{project_id}/object-tags-3d").json()
                    self.assertEqual(ws3d["latest_tags_revision"], 1)
                    self.assertEqual(ws3d["document"]["source_tags_revision"], 1)
                    self.assertEqual(ws3d["document"]["instances"][0]["label"], "desk")
                    self.assertTrue(ws3d["sparse_available"])

                    # Tenant isolation
                    main.app.dependency_overrides[current_identity] = lambda: Identity(tenant_id="tenant-b", user_id="user-b")
                    self.assertEqual(client.post(f"/v1/projects/{project_id}/tag-lifting-jobs", json={}).status_code, 404)
                    self.assertEqual(client.get(f"/v1/projects/{project_id}/object-tags-3d").status_code, 404)
                    self.assertEqual(client.get(f"/v1/jobs/{lift_job_id}").status_code, 404)
                    self.assertEqual(client.get(f"/v1/jobs/{lift_job_id}/artifacts/object_tags_3d.json").status_code, 404)
            finally:
                main.app.dependency_overrides.clear()


if __name__ == "__main__":
    unittest.main()
