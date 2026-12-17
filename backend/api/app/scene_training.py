"""Runs pipeline/video_to_scene.py for one uploaded video, with progress and cancel.

The pipeline is a long chain of external programs (COLMAP, gsplat, splat-transform), so it
runs as a separate process. This module reads its output to report progress, stops the whole
process tree when the job is cancelled or the worker dies, and turns known failures into
error codes the web app can explain. The full output is kept in the job's training.log.
"""

from __future__ import annotations

import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Callable

REPO_ROOT = Path(__file__).resolve().parents[3]
PIPELINE = REPO_ROOT / "pipeline" / "video_to_scene.py"

# Files the viewer may fetch, with their media types
SCENE_FILES = {
    "scene.json": "application/json",
    "scene.sog": "application/octet-stream",
    "walkable.json": "application/json",
}

# Share of the whole job each pipeline step takes, as (start, end) percent
STAGES = {
    1: ("frames", 0, 5, "Choosing sharp, overlapping frames"),
    2: ("cameras", 5, 35, "Working out where the camera was in each frame"),
    3: ("training", 35, 90, "Training the 3D scene"),
    4: ("export", 90, 98, "Cleaning and compressing the scene"),
    5: ("publish", 98, 100, "Finding the floor and walkable area"),
}

STAGE_LINE = re.compile(r"\[video_to_scene\] step (\d)(?:/5:| skipped)")
TRAIN_STEP = re.compile(r"\|\s*(\d+)/(\d+)\s*\[")
COLMAP_FEATURES = re.compile(r"Processed file \[(\d+)/(\d+)\]")
COLMAP_MATCHING = re.compile(r"(?:Processing|Matching) (?:image|block) \[(\d+)/(\d+)")
COLMAP_REGISTERED = re.compile(r"num_reg_frames=(\d+)")
KEPT_FRAMES = re.compile(r"kept (\d+) (?:frames|of)")

KNOWN_FAILURES = [
    (re.compile(r"CUDA out of memory|OutOfMemoryError"), "scene_out_of_gpu_memory"),
    (re.compile(r"Could not open video"), "scene_video_unreadable"),
    (re.compile(r"No usable frames|too few usable frames", re.I), "scene_video_too_blurry"),
    (re.compile(r"COLMAP could not reconstruct any cameras"), "scene_cameras_not_found"),
]


class SceneTrainingError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class JobCancelled(Exception):
    pass


class ProgressParser:
    """Turns pipeline output lines into a stage and an overall percentage."""

    def __init__(self) -> None:
        self.stage = 1
        self.fraction = 0.0
        self.frames = 0

    def feed(self, line: str) -> None:
        if match := STAGE_LINE.search(line):
            stage = int(match[1])
            if stage in STAGES and stage > self.stage:
                self.stage, self.fraction = stage, 0.0
            return
        if self.stage == 1 and (match := KEPT_FRAMES.search(line)):
            self.frames = int(match[1])
        elif self.stage == 2:
            if match := COLMAP_FEATURES.search(line):
                self._advance(0.3 * int(match[1]) / max(1, int(match[2])))
            elif match := COLMAP_MATCHING.search(line):
                self._advance(0.3 + 0.4 * int(match[1]) / max(1, int(match[2])))
            elif (match := COLMAP_REGISTERED.search(line)) and self.frames:
                self._advance(0.7 + 0.3 * min(1.0, int(match[1]) / self.frames))
        elif self.stage == 3 and (match := TRAIN_STEP.search(line)):
            # The trainer also shows short bars for loading and evaluation; only the long one counts
            if int(match[2]) >= 100:
                self._advance(int(match[1]) / int(match[2]))

    def _advance(self, fraction: float) -> None:
        self.fraction = max(self.fraction, min(1.0, fraction))

    def snapshot(self) -> dict:
        name, start, end, message = STAGES[self.stage]
        return {"stage": name, "stage_index": self.stage, "stage_count": len(STAGES),
                "percent": int(start + (end - start) * self.fraction), "message": message}


class ProcessTree:
    """A child process whose descendants all stop with it, even if this worker is killed."""

    def __init__(self, command: list[str], environment: dict[str, str]) -> None:
        # On Windows it starts suspended, so no child can be created before it joins the job object
        options: dict = {"creationflags": 0x4} if sys.platform == "win32" else {"start_new_session": True}
        self.process = subprocess.Popen(
            command, cwd=REPO_ROOT, env=environment, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **options)
        self._job = None
        if sys.platform == "win32":
            self._job = _windows_kill_on_close_job(self.process)
            _resume_windows_process(self.process)

    def stop(self) -> None:
        if sys.platform == "win32":
            if self._job:
                _close_windows_job(self._job)  # closing the last handle ends every process in it
                self._job = None
            elif self.process.poll() is None:
                self.process.kill()
        else:
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        self.process.wait(timeout=30)


def _windows_kill_on_close_job(process: subprocess.Popen):
    import ctypes
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                    ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                    ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                    ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD),
                    ("SchedulingClass", wintypes.DWORD)]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [("BasicLimitInformation", BasicLimits), ("IoInfo", ctypes.c_uint64 * 6),
                    ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        return None
    limits = ExtendedLimits()
    limits.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    ready = kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits))
    if not ready or not kernel.AssignProcessToJobObject(job, int(process._handle)):
        _close_windows_job(job)
        return None
    return job


def _resume_windows_process(process: subprocess.Popen) -> None:
    import ctypes
    from ctypes import wintypes

    ntdll = ctypes.WinDLL("ntdll")
    ntdll.NtResumeProcess.argtypes = [wintypes.HANDLE]
    if ntdll.NtResumeProcess(int(process._handle)) != 0:
        process.kill()
        raise SceneTrainingError("scene_process_start_failed")


def _close_windows_job(job) -> None:
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32")
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle(job)


def _environment() -> dict[str, str]:
    return {**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}


def tools_ready(python: str, log_path: Path) -> bool:
    """Asks the pipeline itself whether COLMAP, gsplat, CUDA and Node are installed."""
    result = subprocess.run([python, str(PIPELINE), "--check"], capture_output=True, text=True,
                            encoding="utf-8", errors="replace", env=_environment(), cwd=REPO_ROOT,
                            stdin=subprocess.DEVNULL)
    with log_path.open("a", encoding="utf-8") as log:
        log.write(result.stdout + result.stderr)
    return result.returncode == 0


def run_pipeline(command: list[str], log_path: Path, report: Callable[[dict], None],
                 cancelled: Callable[[], bool], poll_seconds: float = 2.0) -> None:
    """Runs the command to the end, or raises JobCancelled / SceneTrainingError."""
    tree = ProcessTree(command, _environment())
    lines: queue.Queue[str | None] = queue.Queue()

    def read() -> None:
        # Progress bars redraw with \r, so treat that as a line end too
        pending = b""
        with tree.process.stdout as output:
            while chunk := output.read1(65536):
                parts = re.split(rb"[\r\n]+", pending + chunk)
                pending = parts.pop()
                for part in parts:
                    lines.put(part.decode("utf-8", "replace"))
        if pending:
            lines.put(pending.decode("utf-8", "replace"))
        lines.put(None)

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    parser = ProgressParser()
    failure = None
    next_poll = 0.0
    try:
        with log_path.open("a", encoding="utf-8") as log:
            while True:
                try:
                    line = lines.get(timeout=poll_seconds)
                except queue.Empty:
                    line = ""
                if line is None:
                    break
                if line:
                    log.write(line + "\n")
                    parser.feed(line)
                    failure = failure or next((code for pattern, code in KNOWN_FAILURES if pattern.search(line)), None)
                if time.monotonic() >= next_poll:
                    log.flush()
                    if cancelled():
                        raise JobCancelled()
                    report(parser.snapshot())
                    next_poll = time.monotonic() + poll_seconds
            exit_code = tree.process.wait()
    finally:
        tree.stop()
        reader.join(timeout=5)
    if exit_code != 0:
        raise SceneTrainingError(failure or f"scene_{STAGES[parser.stage][0]}_failed")
