import json
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from app import database, main, orchestration, scene_training, uploads
from app.auth import Identity, current_identity
from app.settings import Settings

# Stands in for pipeline/video_to_scene.py: same command line, output and result files
FAKE_PIPELINE = '''
import json, pathlib, subprocess, sys, time
if "--check" in sys.argv:
    sys.exit(0)
mode = {mode!r}
out = pathlib.Path(sys.argv[sys.argv.index("--output-dir") + 1])
print("[video_to_scene] step 1/5: extracting sharp frames")
print("[video_to_scene] kept 40 of 90 analysed frames, spaced by camera movement")
print("[video_to_scene] step 2/5: estimating camera poses with COLMAP")
print("[video_to_scene] step 3/5: training the Gaussian splat (this is the long step)")
sys.stdout.write("loss=0.1:  50%|#####     | 3500/7000 [01:00<01:00, 50it/s]\\r")
sys.stdout.flush()
if mode == "fail":
    sys.exit("torch.cuda.OutOfMemoryError: CUDA out of memory")
if mode == "hang":
    beat = out / "heartbeat"
    subprocess.Popen([sys.executable, "-c",
        "import pathlib, sys, time\\nwhile True: pathlib.Path(sys.argv[1]).write_text(str(time.time())); time.sleep(0.05)", str(beat)])
    time.sleep(120)
(out / "scene.sog").write_bytes(b"sog-bytes")
(out / "walkable.json").write_text("{{}}")
(out / "scene.json").write_text(json.dumps({{"id": "x", "asset": "./scene.sog", "walkableMap": "./walkable.json", "metadata": {{"gaussianCount": 12}}}}))
'''

PROJECT = {
    "project_name": "Test home", "room_name": "Living room", "units": "m", "known_distance": 2.4,
    "sop_acknowledgments": ["overlap", "corners_openings", "steady_lighting"],
}
VIDEO = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64


@contextmanager
def service(mode="ok"):
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temporary:
        root = Path(temporary)
        pipeline = root / "fake_pipeline.py"
        pipeline.write_text(FAKE_PIPELINE.format(mode=mode), encoding="utf-8")
        settings = Settings(database_path=root / "capture.sqlite3", storage_root=root / "objects",
                            reconstruction_root=root / "reconstruction", scene_training_python=sys.executable)
        main.app.dependency_overrides[current_identity] = lambda: Identity(tenant_id="tenant-a", user_id="user-a")
        try:
            with patch.object(database, "get_settings", return_value=settings), \
                 patch.object(main, "get_settings", return_value=settings), \
                 patch.object(uploads, "get_settings", return_value=settings), \
                 patch.object(orchestration, "get_settings", return_value=settings), \
                 patch.object(orchestration, "PIPELINE", pipeline), \
                 patch.object(scene_training, "PIPELINE", pipeline), \
                 TestClient(main.app) as client:
                yield client, settings
        finally:
            main.app.dependency_overrides.clear()


def create_project(client, with_video=True):
    project_id = client.post("/v1/projects", json=PROJECT).json()["project_id"]
    if with_video:
        upload = client.post(f"/v1/projects/{project_id}/uploads", json={
            "filename": "walk.mp4", "content_type": "video/mp4", "byte_size": len(VIDEO), "category": "video"}).json()
        assert client.put(f"/v1/uploads/{upload['upload_id']}/parts/0", content=VIDEO).status_code == 200
        assert client.post(f"/v1/uploads/{upload['upload_id']}/complete").status_code == 200
    return project_id


class SceneTrainingJobTests(unittest.TestCase):
    def test_video_becomes_a_scene_whose_files_need_the_key(self):
        with service() as (client, _):
            project_id = create_project(client)
            job = client.post(f"/v1/projects/{project_id}/scene-jobs", json={})
            self.assertEqual(job.status_code, 202, job.text)
            self.assertEqual(client.post(f"/v1/projects/{project_id}/scene-jobs", json={}).status_code, 409)
            self.assertTrue(orchestration.process_one_job())

            done = client.get(f"/v1/jobs/{job.json()['job_id']}").json()
            self.assertEqual(done["status"], "completed", done)
            scene_url = done["result"]["output"]["scene_url"]
            self.assertTrue(done["result"]["output"]["walkable"])
            self.assertEqual(client.get(f"/v1/projects/{project_id}").json()["scene_job"]["job_id"], done["job_id"])

            main.app.dependency_overrides.clear()  # the viewer downloads these without signing in
            self.assertEqual(client.get(scene_url).json()["asset"], "./scene.sog")
            self.assertEqual(client.get(scene_url.replace("scene.json", "scene.sog")).content, b"sog-bytes")
            base = scene_url.rsplit("/", 2)[0]
            self.assertEqual(client.get(f"{base}/wrong-key/scene.json").status_code, 404)
            self.assertEqual(client.get(scene_url.replace("scene.json", "training.log")).status_code, 404)

    def test_video_is_required_and_jobs_are_tenant_scoped(self):
        with service() as (client, _):
            self.assertEqual(client.post(f"/v1/projects/{create_project(client, with_video=False)}/scene-jobs", json={}).status_code, 409)
            project_id = create_project(client)
            job_id = client.post(f"/v1/projects/{project_id}/scene-jobs", json={}).json()["job_id"]
            main.app.dependency_overrides[current_identity] = lambda: Identity(tenant_id="tenant-b", user_id="user-b")
            self.assertEqual(client.post(f"/v1/projects/{project_id}/scene-jobs", json={}).status_code, 404)
            self.assertEqual(client.post(f"/v1/jobs/{job_id}/cancel").status_code, 404)

    def test_queued_job_can_be_cancelled(self):
        with service() as (client, _):
            job_id = client.post(f"/v1/projects/{create_project(client)}/scene-jobs", json={}).json()["job_id"]
            self.assertEqual(client.post(f"/v1/jobs/{job_id}/cancel").json()["status"], "cancelled")
            self.assertFalse(orchestration.process_one_job())
            self.assertEqual(client.post(f"/v1/jobs/{job_id}/cancel").status_code, 409)

    def test_cancelling_a_running_job_stops_the_whole_process_tree(self):
        with service("hang") as (client, settings):
            project_id = create_project(client)
            job_id = client.post(f"/v1/projects/{project_id}/scene-jobs", json={}).json()["job_id"]
            worker = threading.Thread(target=orchestration.process_one_job)
            worker.start()
            beat = settings.reconstruction_root / project_id / job_id / "scene" / "heartbeat"
            deadline = time.time() + 30
            while time.time() < deadline:
                progress = client.get(f"/v1/jobs/{job_id}").json()["progress"]
                if beat.exists() and progress and progress["stage"] == "training":
                    break
                time.sleep(0.2)
            self.assertEqual(progress["percent"], 62)  # halfway through training, which spans 35-90
            client.post(f"/v1/jobs/{job_id}/cancel")
            worker.join(timeout=30)
            self.assertFalse(worker.is_alive())
            self.assertEqual(client.get(f"/v1/jobs/{job_id}").json()["status"], "cancelled")
            time.sleep(0.5)
            before = beat.read_text()
            time.sleep(0.5)
            self.assertEqual(beat.read_text(), before, "a grandchild process is still running")

    def test_known_failure_gets_its_own_error_code(self):
        with service("fail") as (client, _):
            job_id = client.post(f"/v1/projects/{create_project(client)}/scene-jobs", json={}).json()["job_id"]
            orchestration.process_one_job()
            job = client.get(f"/v1/jobs/{job_id}").json()
            self.assertEqual((job["status"], job["error_code"]), ("failed", "scene_out_of_gpu_memory"))

    def test_job_left_by_a_dead_worker_is_retried_a_limited_number_of_times(self):
        with service() as (client, _):
            job_id = client.post(f"/v1/projects/{create_project(client)}/scene-jobs", json={}).json()["job_id"]
            for attempts, expected in [(1, "queued"), (3, "failed")]:
                with database.transaction(immediate=True) as db:
                    db.execute("UPDATE jobs SET status='running',attempt_count=?,updated_at=datetime('now','-10 minutes') WHERE id=?",
                               (attempts, job_id))
                orchestration.requeue_interrupted_training()
                self.assertEqual(client.get(f"/v1/jobs/{job_id}").json()["status"], expected)


class JobTableUpgradeTests(unittest.TestCase):
    def test_existing_jobs_survive_the_new_job_kind(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "old.sqlite3"
            old_schema = database.SCHEMA.replace(", 'splat_training'", "") \
                .replace("    progress_json TEXT,\n", "").replace("    cancel_requested INTEGER NOT NULL DEFAULT 0,\n", "")
            old = sqlite3.connect(path)
            old.executescript(old_schema)
            old.execute("INSERT INTO projects(id,tenant_id,owner_id,project_name,room_name,units,known_distance,created_at) VALUES('p','t','o','n','r','m',1,'now')")
            old.execute("INSERT INTO jobs(id,project_id,tenant_id,kind,input_json,status,report_json,created_at,updated_at) VALUES('j','p','t','capture_preflight','{}','completed','{\"a\":1}','now','now')")
            old.commit()
            old.close()
            with patch.object(database, "get_settings", return_value=Settings(database_path=path)):
                database.initialize_database()
                database.initialize_database()
                with database.connect() as db:
                    job = db.execute("SELECT * FROM jobs").fetchone()
                    self.assertEqual((job["id"], json.loads(job["report_json"])), ("j", {"a": 1}))
                    db.execute("INSERT INTO jobs(id,project_id,tenant_id,kind,status,created_at,updated_at) VALUES('k','p','t','splat_training','queued','now','now')")


if __name__ == "__main__":
    unittest.main()
