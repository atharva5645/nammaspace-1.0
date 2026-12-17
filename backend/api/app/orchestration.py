from __future__ import annotations

import json
import logging
import os
import uuid
from pathlib import Path
from typing import Any, Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .database import connect, transaction
from .settings import get_settings

logger = logging.getLogger(__name__)


class EvidenceAsset(BaseModel):
    model_config = ConfigDict(extra="forbid")

    upload_id: str
    sha256: str = Field(pattern=r"^[a-fA-F0-9]{64}$")
    category: Literal["room_image", "extra_image", "video", "floor_plan", "sensor_data"]
    side: Literal["side1", "side2", "side3", "side4"] | None
    content_type: str
    storage_key: str


class ProjectSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_name: str
    room_name: str
    units: Literal["m", "ft"]
    known_distance: float = Field(gt=0)
    anchor_name: str = "Measured span"
    anchor_start_label: str = "Endpoint A"
    anchor_end_label: str = "Endpoint B"
    anchor_view_side: Literal["side1", "side2", "side3", "side4"] = "side1"
    anchor_source: Literal["tape", "laser", "floor_plan", "sensor"] = "tape"
    anchor_confidence: Literal["high", "medium", "low"] = "medium"
    anchor_start_pick: dict[str, Any] | None = None
    anchor_end_pick: dict[str, Any] | None = None
    room_length: float | None = None
    room_width: float | None = None
    openings: list[dict[str, Any]] = Field(default_factory=list)
    ceiling_height: float | None
    sop_version: str
    sop_acknowledgments: list[str]
    external_vision_opt_in: bool = False


class CaptureInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    snapshot_version: Literal["capture-input.v1"]
    project: ProjectSnapshot
    evidence: list[EvidenceAsset]


class LiftingInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reconstruction_job_id: str = Field(min_length=1)
    source_tags_revision: int = Field(ge=0)


class JobEnvelope(BaseModel):
    model_config = ConfigDict(extra="forbid")

    contract_version: Literal["spatial-job.v1"]
    job_id: str
    job_type: Literal["capture_preflight", "sparse_reconstruction", "object_tagging", "object_tag_lifting"]
    tenant_id: str
    project_id: str
    lifting: LiftingInputs | None = None
    input: CaptureInput


class JobResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    result_version: Literal["spatial-result.v1"] = "spatial-result.v1"
    job_id: str
    job_type: Literal["capture_preflight", "sparse_reconstruction", "object_tagging", "object_tag_lifting"]
    status: Literal["succeeded"] = "succeeded"
    output: dict[str, Any]
    artifacts: list[dict[str, Any]] = Field(default_factory=list)


class JobHandler(Protocol):
    def __call__(self, envelope: JobEnvelope) -> JobResult: ...


def _capture_preflight(envelope: JobEnvelope) -> JobResult:
    from .preflight import build_report

    report = build_report(
        envelope.project_id,
        envelope.tenant_id,
        upload_ids=[asset.upload_id for asset in envelope.input.evidence],
        project_snapshot={
            **envelope.input.project.model_dump(),
            "evidence": [asset.model_dump() for asset in envelope.input.evidence],
        },
    )
    return JobResult(job_id=envelope.job_id, job_type=envelope.job_type, output={"report": report})


def _sparse_reconstruction(envelope: JobEnvelope) -> JobResult:
    import sys
    from pathlib import Path

    engine_root = Path(__file__).resolve().parents[3] / "spatial-engine"
    if str(engine_root) not in sys.path:
        sys.path.insert(0, str(engine_root))
    from reconstruction.ingest import prepare_capture_images
    from reconstruction.dense_adapter import run_dense_surface
    from reconstruction.sfm_adapter import run_sparse_sfm

    settings = get_settings()
    root = settings.reconstruction_root.resolve()
    workspace = (root / envelope.project_id / envelope.job_id).resolve()
    if not workspace.is_relative_to(root):
        raise ValueError("reconstruction_workspace_path_invalid")
    workspace.mkdir(parents=True, exist_ok=True)
    prepared = prepare_capture_images(
        [asset.model_dump() for asset in envelope.input.evidence], settings.storage_root, workspace,
    )
    run = run_sparse_sfm(
        prepared.images_dir, workspace / "sfm", colmap_binary=settings.colmap_binary,
    )
    points = sum(1 for line in run.sparse_points_path.read_text(encoding="utf-8").splitlines()
                 if line.strip() and not line.lstrip().startswith("#"))
    base_url = f"/v1/jobs/{envelope.job_id}/artifacts"
    surface_path = None
    surface_error = None
    try:
        surface_path = run_dense_surface(
            run.sparse_model_dir, run.sparse_model_dir.parents[1] / "images", workspace / "dense",
            image=settings.dense_colmap_image, docker_binary=settings.docker_binary,
        )
    except Exception as error:
        surface_error = {
            "code": getattr(error, "code", "dense_reconstruction_failed"),
            "message": str(error) if getattr(error, "code", None) else "Dense reconstruction did not complete.",
        }
    artifacts = [
        {"name": "capture_manifest", "url": f"{base_url}/capture_manifest", "media_type": "application/json"},
        {"name": "sfm_summary", "url": f"{base_url}/sfm_summary", "media_type": "application/json"},
        {"name": "camera_poses", "url": f"{base_url}/camera_poses", "media_type": "text/plain"},
        {"name": "sparse_points", "url": f"{base_url}/sparse_points", "media_type": "text/plain"},
    ]
    if surface_path:
        artifacts.append({"name": "surface_mesh", "url": f"{base_url}/surface_mesh", "media_type": "application/ply"})
    return JobResult(
        job_id=envelope.job_id,
        job_type=envelope.job_type,
        output={
            "stage": "dense_surface" if surface_path else "sparse_reconstruction",
            "registered_image_count": (run.summary.get("model") or {}).get("registered_images"),
            "sparse_point_count": points,
            "surface_generated": surface_path is not None,
            "surface_error": surface_error,
            "surface_format": "PLY" if surface_path else None,
            "metric_scale_registered": False,
            "architectural_wireframe_generated": False,
            "message": "A dense surface mesh was generated from the uploaded images. It remains in reconstruction-relative scale and needs human review." if surface_path else f"Photo alignment succeeded, but surface generation failed: {surface_error['message']}",
        },
        artifacts=artifacts,
    )


class TaggingJobError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _object_tagging(envelope: JobEnvelope) -> JobResult:
    import sys

    engine_root = Path(__file__).resolve().parents[3] / "spatial-engine"
    if str(engine_root) not in sys.path:
        sys.path.insert(0, str(engine_root))
    from tagging import (
        DEFAULT_VOCABULARY,
        GeminiConfigError,
        GeminiTagger,
        MockTagger,
        SAM3Tagger,
        build_image_inputs,
        run_object_tagging,
    )

    settings = get_settings()
    backend = (settings.tagger_backend or "gemini").strip().lower()
    if backend == "mock":
        tagger = MockTagger()
    elif backend == "sam3":
        raise TaggingJobError("tagger_backend_not_implemented", "SAM 3 tagging backend is not implemented yet.")
    elif backend == "gemini":
        if not settings.gemini_allow_third_party_upload:
            raise TaggingJobError(
                "external_vision_disabled",
                "Server configuration requires GEMINI_ALLOW_THIRD_PARTY_UPLOAD=true before sending photos to Gemini.",
            )
        if not envelope.input.project.external_vision_opt_in:
            raise TaggingJobError(
                "external_vision_opt_in_required",
                "Explicit project opt-in is required before sending room photos to Gemini.",
            )
        try:
            tagger = GeminiTagger(
                api_key=settings.gemini_api_key,
                model_name=settings.gemini_model,
                timeout_seconds=settings.tagger_timeout_seconds,
            )
        except GeminiConfigError as exc:
            raise TaggingJobError(exc.code, str(exc)) from exc
    else:
        raise TaggingJobError("unsupported_tagger_backend", f"Unsupported TAGGER_BACKEND: {backend!r}.")

    with connect() as db:
        rows = db.execute(
            "SELECT id, original_name FROM uploads WHERE project_id=? AND tenant_id=? AND status='complete'",
            (envelope.project_id, envelope.tenant_id),
        ).fetchall()
    names_by_upload = {row["id"]: row["original_name"] for row in rows}

    assets = [
        {**asset.model_dump(), "filename": names_by_upload.get(asset.upload_id, f"{asset.upload_id}.jpg")}
        for asset in envelope.input.evidence
    ]
    image_inputs = build_image_inputs(assets, settings.storage_root)

    def cache_get(sha256: str, model: str, prompt_version: str, vocab_hash: str) -> str | None:
        with connect() as db:
            row = db.execute(
                """SELECT response_json FROM object_tag_cache
                   WHERE tenant_id=? AND sha256=? AND model=? AND prompt_version=? AND vocabulary_hash=?""",
                (envelope.tenant_id, sha256, model, prompt_version, vocab_hash),
            ).fetchone()
        return row["response_json"] if row else None

    def cache_put(sha256: str, model: str, prompt_version: str, vocab_hash: str, tagger_name: str, response_json: str) -> None:
        with transaction(immediate=True) as db:
            db.execute(
                """INSERT INTO object_tag_cache(tenant_id, sha256, model, prompt_version, vocabulary_hash, tagger, response_json, created_at)
                   VALUES(?,?,?,?,?,?,?,datetime('now'))
                   ON CONFLICT(tenant_id, sha256, model, prompt_version, vocabulary_hash)
                   DO UPDATE SET response_json=excluded.response_json, tagger=excluded.tagger""",
                (envelope.tenant_id, sha256, model, prompt_version, vocab_hash, tagger_name, response_json),
            )

    document = run_object_tagging(
        project_id=envelope.project_id,
        images=image_inputs,
        tagger=tagger,
        vocabulary=DEFAULT_VOCABULARY,
        max_image_side=settings.tagger_max_image_side,
        concurrency=settings.tagger_concurrency,
        cache_get=cache_get,
        cache_put=cache_put,
    )

    root = settings.reconstruction_root.resolve()
    workspace = (root / envelope.project_id / envelope.job_id).resolve()
    if not workspace.is_relative_to(root):
        raise ValueError("tagging_workspace_path_invalid")
    workspace.mkdir(parents=True, exist_ok=True)
    artifact_path = workspace / "object_tags.json"
    temporary = artifact_path.with_suffix(".partial")
    temporary.write_text(json.dumps(document, indent=2, allow_nan=False), encoding="utf-8")
    os.replace(temporary, artifact_path)

    total_detections = sum(len(img.get("detections", [])) for img in document["images"])
    error_count = len(document["errors"])
    all_failed = len(image_inputs) > 0 and error_count == len(image_inputs)
    base_url = f"/v1/jobs/{envelope.job_id}/artifacts"
    if all_failed:
        message = f"Object tagging failed for all {error_count} image(s). See error details."
    elif error_count:
        message = f"Detected {total_detections} proposed item(s) across {len(document['images']) - error_count} photo(s); {error_count} photo(s) reported errors."
    else:
        message = f"Detected {total_detections} proposed item(s) across {len(document['images'])} photo(s) (ready for review)."

    return JobResult(
        job_id=envelope.job_id,
        job_type=envelope.job_type,
        output={
            "tagger": document["tagger"],
            "model": document["model"],
            "prompt_version": document["prompt_version"],
            "image_count": len(document["images"]),
            "detection_count": total_detections,
            "error_count": error_count,
            "all_images_failed": all_failed,
            "errors": document["errors"],
            "message": message,
        },
        artifacts=[
            {"name": "object_tags.json", "url": f"{base_url}/object_tags.json", "media_type": "application/json"},
        ],
    )


def _object_tag_lifting(envelope: JobEnvelope) -> JobResult:
    import sys

    engine_root = Path(__file__).resolve().parents[3] / "spatial-engine"
    if str(engine_root) not in sys.path:
        sys.path.insert(0, str(engine_root))
    from tagging.lift3d import lift_object_tags_to_3d

    settings = get_settings()
    root = settings.reconstruction_root.resolve()
    recon_job_id = envelope.lifting.reconstruction_job_id if envelope.lifting else None
    requested_rev = envelope.lifting.source_tags_revision if envelope.lifting else None

    with connect() as db:
        if recon_job_id:
            recon_row = db.execute(
                "SELECT * FROM jobs WHERE id=? AND project_id=? AND tenant_id=? AND kind='sparse_reconstruction' AND status='completed'",
                (recon_job_id, envelope.project_id, envelope.tenant_id),
            ).fetchone()
        else:
            recon_row = db.execute(
                "SELECT * FROM jobs WHERE project_id=? AND tenant_id=? AND kind='sparse_reconstruction' AND status='completed' ORDER BY created_at DESC,rowid DESC LIMIT 1",
                (envelope.project_id, envelope.tenant_id),
            ).fetchone()
        if recon_row is None:
            raise TaggingJobError("lifting_reconstruction_missing", "A completed sparse_reconstruction job is required before lifting tags to 3D.")
        recon_job_id = recon_row["id"]

        if requested_rev is not None and requested_rev > 0:
            rev_row = db.execute(
                "SELECT revision, tags_json FROM object_tag_revisions WHERE project_id=? AND tenant_id=? AND revision=?",
                (envelope.project_id, envelope.tenant_id, requested_rev),
            ).fetchone()
        else:
            rev_row = db.execute(
                "SELECT revision, tags_json FROM object_tag_revisions WHERE project_id=? AND tenant_id=? ORDER BY revision DESC LIMIT 1",
                (envelope.project_id, envelope.tenant_id),
            ).fetchone()

        tag_job_row = db.execute(
            "SELECT id FROM jobs WHERE project_id=? AND tenant_id=? AND kind='object_tagging' AND status='completed' ORDER BY created_at DESC,id DESC LIMIT 1",
            (envelope.project_id, envelope.tenant_id),
        ).fetchone()

    if rev_row is not None and (requested_rev is None or requested_rev > 0):
        source_tags_revision = int(rev_row["revision"])
        object_tags_doc = json.loads(rev_row["tags_json"])
    elif tag_job_row is not None:
        source_tags_revision = 0
        tags_path = (root / envelope.project_id / tag_job_row["id"] / "object_tags.json").resolve()
        if not tags_path.is_relative_to(root) or not tags_path.is_file():
            raise TaggingJobError("lifting_object_tags_missing", "Completed object_tags.json artifact was not found.")
        object_tags_doc = json.loads(tags_path.read_text(encoding="utf-8"))
    else:
        raise TaggingJobError("lifting_object_tags_missing", "Run object tagging or save object tag revisions before lifting tags to 3D.")

    recon_dir = (root / envelope.project_id / recon_job_id).resolve()
    sparse_dir = recon_dir / "sfm" / "sparse" / "0"
    cameras_txt = sparse_dir / "cameras.txt"
    images_txt = sparse_dir / "images.txt"
    points3d_txt = sparse_dir / "points3D.txt"
    if not recon_dir.is_relative_to(root) or not cameras_txt.is_file() or not images_txt.is_file() or not points3d_txt.is_file():
        raise TaggingJobError("lifting_colmap_artifacts_missing", "COLMAP cameras.txt, images.txt, or points3D.txt is missing.")

    ingest_path = recon_dir / "capture-ingest.json"
    capture_ingest = json.loads(ingest_path.read_text(encoding="utf-8")) if ingest_path.is_file() else None
    dense_ply = recon_dir / "dense" / "surface.ply"
    recon_output = (json.loads(recon_row["output_json"]) if recon_row["output_json"] else {}).get("output", {})
    metric_registered = bool(recon_output.get("metric_scale_registered", False))
    meters_per_unit = recon_output.get("meters_per_unit")

    document = lift_object_tags_to_3d(
        project_id=envelope.project_id,
        object_tags_doc=object_tags_doc,
        cameras_txt=cameras_txt,
        images_txt=images_txt,
        points3d_txt=points3d_txt,
        capture_ingest=capture_ingest,
        dense_ply_path=dense_ply if dense_ply.is_file() else None,
        source_tags_revision=source_tags_revision,
        reconstruction_job_id=recon_job_id,
        metric_scale_registered=metric_registered,
        meters_per_unit=float(meters_per_unit) if isinstance(meters_per_unit, (int, float)) else None,
    )

    workspace = (root / envelope.project_id / envelope.job_id).resolve()
    if not workspace.is_relative_to(root):
        raise ValueError("lifting_workspace_path_invalid")
    workspace.mkdir(parents=True, exist_ok=True)
    artifact_path = workspace / "object_tags_3d.json"
    temporary = artifact_path.with_suffix(".partial")
    temporary.write_text(json.dumps(document, indent=2, allow_nan=False), encoding="utf-8")
    os.replace(temporary, artifact_path)

    instances = document["instances"]
    single_view_count = sum(1 for item in instances if item["single_view"])
    base_url = f"/v1/jobs/{envelope.job_id}/artifacts"
    scale_note = "metric scale" if document["metric"] else "reconstruction-relative scale (not metric)"
    message = f"Lifted {len(instances)} 3D object tag(s) ({single_view_count} single-view) in {scale_note}."
    return JobResult(
        job_id=envelope.job_id,
        job_type=envelope.job_type,
        output={
            "instance_count": len(instances),
            "single_view_count": single_view_count,
            "metric": document["metric"],
            "source_tags_revision": source_tags_revision,
            "reconstruction_job_id": recon_job_id,
            "dense_refined": document["dense_refined"],
            "warnings": document["warnings"],
            "message": message,
        },
        artifacts=[
            {"name": "object_tags_3d.json", "url": f"{base_url}/object_tags_3d.json", "media_type": "application/json"},
        ],
    )


def maybe_queue_lifting_job(project_id: str, tenant_id: str) -> str | None:
    """Queue an object_tag_lifting job if AUTO_LIFT_AFTER_TAGGING is enabled and prerequisites exist."""
    if not get_settings().auto_lift_after_tagging:
        return None
    with transaction(immediate=True) as db:
        active = db.execute(
            "SELECT id FROM jobs WHERE project_id=? AND tenant_id=? AND kind='object_tag_lifting' AND status IN ('queued','running')",
            (project_id, tenant_id),
        ).fetchone()
        if active:
            return None
        recon = db.execute(
            "SELECT id FROM jobs WHERE project_id=? AND tenant_id=? AND kind='sparse_reconstruction' AND status='completed' ORDER BY created_at DESC,rowid DESC LIMIT 1",
            (project_id, tenant_id),
        ).fetchone()
        if recon is None:
            return None
        rev = db.execute(
            "SELECT revision FROM object_tag_revisions WHERE project_id=? AND tenant_id=? ORDER BY revision DESC LIMIT 1",
            (project_id, tenant_id),
        ).fetchone()
        tag_job = db.execute(
            "SELECT id FROM jobs WHERE project_id=? AND tenant_id=? AND kind='object_tagging' AND status='completed' ORDER BY created_at DESC,rowid DESC LIMIT 1",
            (project_id, tenant_id),
        ).fetchone()
        if rev is None and tag_job is None:
            return None
        project = db.execute("SELECT * FROM projects WHERE id=? AND tenant_id=?", (project_id, tenant_id)).fetchone()
        uploads = db.execute(
            "SELECT * FROM uploads WHERE project_id=? AND tenant_id=? AND status='complete' ORDER BY created_at,id",
            (project_id, tenant_id),
        ).fetchall()
        if project is None or not uploads:
            return None
        job_id = str(uuid.uuid4())
        anchor_picks = json.loads(project["anchor_picks_json"])
        envelope = JobEnvelope(
            contract_version="spatial-job.v1",
            job_id=job_id,
            job_type="object_tag_lifting",
            tenant_id=tenant_id,
            project_id=project_id,
            lifting=LiftingInputs(
                reconstruction_job_id=recon["id"],
                source_tags_revision=int(rev["revision"]) if rev else 0,
            ),
            input=CaptureInput(
                snapshot_version="capture-input.v1",
                project=ProjectSnapshot(
                    project_name=project["project_name"],
                    room_name=project["room_name"],
                    units=project["units"],
                    known_distance=project["known_distance"],
                    anchor_name=project["anchor_name"],
                    anchor_start_label=project["anchor_start_label"],
                    anchor_end_label=project["anchor_end_label"],
                    anchor_view_side=project["anchor_view_side"],
                    anchor_source=project["anchor_source"],
                    anchor_confidence=project["anchor_confidence"],
                    anchor_start_pick=anchor_picks.get("start"),
                    anchor_end_pick=anchor_picks.get("end"),
                    room_length=project["room_length"],
                    room_width=project["room_width"],
                    openings=json.loads(project["openings_json"]),
                    ceiling_height=project["ceiling_height"],
                    sop_version=project["sop_version"],
                    sop_acknowledgments=json.loads(project["sop_acknowledgments_json"]),
                    external_vision_opt_in=bool(project["external_vision_opt_in"]),
                ),
                evidence=[
                    EvidenceAsset(
                        upload_id=u["id"],
                        sha256=u["actual_sha256"],
                        category=u["category"],
                        side=u["side"],
                        content_type=u["content_type"],
                        storage_key=u["storage_key"],
                    )
                    for u in uploads
                ],
            ),
        )
        db.execute(
            """INSERT INTO jobs(id,project_id,tenant_id,kind,contract_version,input_json,status,created_at,updated_at)
               VALUES(?,?,?,'object_tag_lifting',?,?,'queued',datetime('now'),datetime('now'))""",
            (job_id, project_id, tenant_id, envelope.contract_version, envelope.model_dump_json()),
        )
        return job_id


HANDLERS: dict[str, JobHandler] = {
    "capture_preflight": _capture_preflight,
    "sparse_reconstruction": _sparse_reconstruction,
    "object_tagging": _object_tagging,
    "object_tag_lifting": _object_tag_lifting,
}


def migrate_legacy_queued_jobs() -> int:
    """Snapshot queued v0 development jobs created before versioned envelopes existed."""
    migrated = 0
    with transaction(immediate=True) as db:
        legacy_jobs = db.execute(
            "SELECT * FROM jobs WHERE status='queued' AND (input_json='{}' OR input_json IS NULL)"
        ).fetchall()
        for job in legacy_jobs:
            if job["kind"] not in HANDLERS:
                db.execute("UPDATE jobs SET status='failed',error_code='unsupported_legacy_job_type',finished_at=datetime('now'),updated_at=datetime('now') WHERE id=?", (job["id"],))
                continue
            project = db.execute("SELECT * FROM projects WHERE id=? AND tenant_id=?", (job["project_id"], job["tenant_id"])).fetchone()
            evidence_rows = db.execute(
                "SELECT * FROM uploads WHERE project_id=? AND tenant_id=? AND status='complete' ORDER BY created_at,id",
                (job["project_id"], job["tenant_id"]),
            ).fetchall()
            if project is None or any(not upload["actual_sha256"] or not upload["storage_key"] for upload in evidence_rows):
                db.execute("UPDATE jobs SET status='failed',error_code='legacy_job_snapshot_unavailable',finished_at=datetime('now'),updated_at=datetime('now') WHERE id=?", (job["id"],))
                continue
            envelope = JobEnvelope(
                contract_version="spatial-job.v1", job_id=job["id"], job_type="capture_preflight",
                tenant_id=job["tenant_id"], project_id=job["project_id"],
                input=CaptureInput(
                    snapshot_version="capture-input.v1",
                    project=ProjectSnapshot(
                        project_name=project["project_name"], room_name=project["room_name"], units=project["units"],
                        known_distance=project["known_distance"], anchor_name=project["anchor_name"],
                        anchor_start_label=project["anchor_start_label"], anchor_end_label=project["anchor_end_label"],
                        anchor_view_side=project["anchor_view_side"], anchor_source=project["anchor_source"],
                        anchor_confidence=project["anchor_confidence"],
                        anchor_start_pick=json.loads(project["anchor_picks_json"]).get("start"),
                        anchor_end_pick=json.loads(project["anchor_picks_json"]).get("end"), ceiling_height=project["ceiling_height"],
                        room_length=project["room_length"], room_width=project["room_width"], openings=json.loads(project["openings_json"]),
                        sop_version=project["sop_version"], sop_acknowledgments=json.loads(project["sop_acknowledgments_json"]),
                    ),
                    evidence=[EvidenceAsset(upload_id=upload["id"], sha256=upload["actual_sha256"], category=upload["category"],
                                            side=upload["side"], content_type=upload["content_type"], storage_key=upload["storage_key"])
                              for upload in evidence_rows],
                ),
            )
            db.execute("UPDATE jobs SET contract_version=?,input_json=?,updated_at=datetime('now') WHERE id=?",
                       (envelope.contract_version, envelope.model_dump_json(), job["id"]))
            migrated += 1
    return migrated


def process_one_job() -> bool:
    worker_id = str(uuid.uuid4())
    with transaction(immediate=True) as db:
        row = db.execute("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at, id LIMIT 1").fetchone()
        if row is None:
            return False
        updated = db.execute(
            """UPDATE jobs SET status='running', attempt_count=attempt_count+1, worker_id=?,
               started_at=datetime('now'), updated_at=datetime('now') WHERE id=? AND status='queued'""",
            (worker_id, row["id"]),
        ).rowcount
        if updated != 1:
            return False
        logger.info("Claimed %s job %s (attempt %s)", row["kind"], row["id"], row["attempt_count"] + 1)

    try:
        envelope = JobEnvelope.model_validate_json(row["input_json"])
        if envelope.job_id != row["id"] or envelope.tenant_id != row["tenant_id"] or envelope.project_id != row["project_id"]:
            raise ValueError("job_envelope_identity_mismatch")
        if envelope.contract_version != row["contract_version"] or envelope.job_type != row["kind"]:
            raise ValueError("job_envelope_contract_mismatch")
        handler = HANDLERS.get(envelope.job_type)
        if handler is None:
            raise LookupError("unsupported_job_type")
        result = handler(envelope)
        result_json = result.model_dump_json()
        report = result.output.get("report")
        with transaction(immediate=True) as db:
            db.execute(
                """UPDATE jobs SET status='completed', output_json=?, report_json=?, error_code=NULL,
                   finished_at=datetime('now'), updated_at=datetime('now') WHERE id=? AND status='running' AND worker_id=?""",
                (result_json, json.dumps(report, separators=(",", ":")) if report is not None else None, row["id"], worker_id),
            )
        logger.info("Completed job %s", row["id"])
        if envelope.job_type in {"sparse_reconstruction", "object_tagging"}:
            maybe_queue_lifting_job(envelope.project_id, envelope.tenant_id)
    except ValidationError:
        _fail_job(row["id"], worker_id, "invalid_job_contract")
    except LookupError:
        _fail_job(row["id"], worker_id, "unsupported_job_type")
    except ValueError as exc:
        code = str(exc) if str(exc).startswith("job_envelope_") else "worker_processing_failed"
        logger.exception("Spatial worker rejected job %s", row["id"])
        _fail_job(row["id"], worker_id, code)
    except Exception as exc:
        logger.exception("Spatial worker failed job %s", row["id"])
        error_code = getattr(exc, "code", "worker_processing_failed")
        _fail_job(row["id"], worker_id, error_code if isinstance(error_code, str) else "worker_processing_failed")
    return True


def _fail_job(job_id: str, worker_id: str, error_code: str) -> None:
    with transaction(immediate=True) as db:
        db.execute(
            """UPDATE jobs SET status='failed', error_code=?, finished_at=datetime('now'), updated_at=datetime('now')
               WHERE id=? AND status='running' AND worker_id=?""",
            (error_code, job_id, worker_id),
        )
    logger.error("Job %s failed: %s", job_id, error_code)
