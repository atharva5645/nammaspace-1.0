"""Choose video frames that are sharp AND still overlap their neighbours.

Picking the sharpest frame per time window ignores how the camera moved: a slow walk
yields near-identical frames, a fast turn leaves gaps COLMAP cannot bridge. Here each
kept frame is chosen by movement instead. Corners are tracked (optical flow) from the
last kept frame; once the view has moved far enough, or too many corners are lost, the
sharpest frame seen since then is kept and tracking restarts from it. In a fast swing with
no sharp frame, the least blurred one is kept: a soft frame still links the two sides, while
a missing one splits the room into parts that can never be joined.

The video is read once. Long videos are split into parts that are read at the same time.
"""
from __future__ import annotations

import os
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

ANALYSIS_WIDTH = 640
WAIT = 1  # frames to wait for a sharp one after losing track, before accepting a soft one


@dataclass
class Selection:
    indices: list[int]
    forced_gaps: int  # places where only a blurred frame could bridge a fast movement
    candidates: int


def _gray(frame: np.ndarray) -> np.ndarray:
    if frame.shape[1] > ANALYSIS_WIDTH:
        scale = ANALYSIS_WIDTH / frame.shape[1]
        frame = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    return cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)


def _corners(gray: np.ndarray):
    return cv2.goodFeaturesToTrack(gray, maxCorners=400, qualityLevel=0.01, minDistance=8)


class _Tracker:
    """Follows the corners of one keyframe through later frames."""

    def __init__(self, gray: np.ndarray):
        self.prev = gray
        self.start = _corners(gray)
        self.points = self.start
        self.total = 0 if self.start is None else len(self.start)

    def step(self, gray: np.ndarray) -> tuple[float, float]:
        """Returns (share of corners still tracked, median movement as a share of width)."""
        if not self.total or self.points is None or not len(self.points):
            return 0.0, 0.0
        flow = dict(winSize=(21, 21), maxLevel=4)
        moved, status, _ = cv2.calcOpticalFlowPyrLK(self.prev, gray, self.points, None, **flow)
        # Fast movement makes the tracker lock onto wrong spots while still reporting
        # success, so only trust corners that track back to where they came from.
        back, status_back, _ = cv2.calcOpticalFlowPyrLK(gray, self.prev, moved, None, **flow)
        error = np.linalg.norm((back - self.points).reshape(-1, 2), axis=1)
        ok = (status.ravel() == 1) & (status_back.ravel() == 1) & (error < 1.5)
        self.prev, self.points, self.start = gray, moved[ok], self.start[ok]
        if not ok.any():
            return 0.0, 0.0
        shift = np.linalg.norm((self.points - self.start).reshape(-1, 2), axis=1)
        return float(ok.sum()) / self.total, float(np.median(shift)) / gray.shape[1]


def select_frames(video: Path, analysis_fps: float = 20.0, min_sharpness: float = 60.0,
                  target_movement: float = 0.08, min_movement: float = 0.02,
                  min_overlap: float = 0.6, max_frames: int = 400) -> Selection:
    """Pick frame numbers. Movement values are shares of the image width.

    If there are more than max_frames, they are thinned evenly. The picks are already
    spaced by movement, so this widens the spacing everywhere instead of cutting the end.
    """
    result = _select_once(video, analysis_fps, min_sharpness, target_movement,
                          min_movement, min_overlap)
    if len(result.indices) <= max_frames:
        return result
    keep = np.linspace(0, len(result.indices) - 1, max_frames).round().astype(int)
    return Selection([result.indices[i] for i in keep], result.forced_gaps, result.candidates)


def open_video(video: Path) -> cv2.VideoCapture:
    """Decodes on the graphics card when possible, which is several times faster for 4K phone video."""
    return cv2.VideoCapture(str(video), cv2.CAP_FFMPEG,
                            [cv2.CAP_PROP_HW_ACCELERATION, cv2.VIDEO_ACCELERATION_ANY])


def _select_once(video: Path, analysis_fps: float, min_sharpness: float, target_movement: float,
                 min_movement: float, min_overlap: float, start: int = 0, stop: int | None = None,
                 save_to: Path | None = None, max_width: int = 1920) -> Selection:
    """Frame numbers kept between start and stop; with save_to, each one is also written there."""
    cap = open_video(video)
    if not cap.isOpened():
        raise ValueError(f"Could not open video: {video}")
    if start:
        cap.set(cv2.CAP_PROP_POS_FRAMES, start)

    def keep(number: int, picture: np.ndarray) -> None:
        indices.append(number)
        if save_to is not None:
            _save(save_to / f"{number:08d}.jpg", picture, max_width)

    step = max(1, round((cap.get(cv2.CAP_PROP_FPS) or 30.0) / analysis_fps))
    indices: list[int] = []
    tracker: _Tracker | None = None
    best = None  # (sharpness, index, gray, frame) of the sharpest usable frame since the last kept one
    soft = None  # the same among frames that are too blurred, used only to bridge a gap
    lost_for = 0
    forced = candidates = 0
    index = start - 1
    while stop is None or index + 1 < stop:
        if not cap.grab():
            break
        index += 1
        if (index - start) % step:
            continue
        ok, frame = cap.retrieve()
        if not ok:
            continue
        candidates += 1
        gray = _gray(frame)
        sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        exposed = 15 < float(gray.mean()) < 240
        usable = sharpness >= min_sharpness and exposed
        if tracker is None:
            if usable:
                keep(index, frame)
                tracker = _Tracker(gray)
            continue
        overlap, movement = tracker.step(gray)
        lost = overlap < min_overlap
        lost_for = lost_for + 1 if lost else 0
        if usable and (movement >= min_movement or lost) and (best is None or sharpness > best[0]):
            best = (sharpness, index, gray, frame)
        elif exposed and lost and (soft is None or sharpness > soft[0]):
            soft = (sharpness, index, gray, frame)
        if movement < target_movement and not lost:
            continue
        if best is None and lost_for > WAIT and soft is not None:
            best = soft
            forced += 1
        if best is None:
            continue
        _, chosen, chosen_gray, picture = best
        keep(chosen, picture)
        tracker = _Tracker(chosen_gray)
        # Carry the new anchor forward to the current frame
        if chosen != index:
            tracker.step(gray)
        best = soft = None
        lost_for = 0
    cap.release()
    return Selection(indices, forced, candidates)


def _save(path: Path, picture: np.ndarray, max_width: int) -> None:
    if picture.shape[1] > max_width:
        scale = max_width / picture.shape[1]
        picture = cv2.resize(picture, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    ok, data = cv2.imencode(".jpg", picture, [cv2.IMWRITE_JPEG_QUALITY, 95])
    if not ok:
        raise ValueError(f"Could not encode {path}")
    path.write_bytes(data.tobytes())  # cv2.imwrite fails on non-ASCII Windows paths


def extract(video: Path, out_dir: Path, max_frames: int = 400, min_sharpness: float = 60.0,
            max_width: int = 1920) -> Selection:
    """Selects frames and writes them as frame_00000.jpg, frame_00001.jpg, ..."""
    cap = open_video(video)
    if not cap.isOpened():
        raise ValueError(f"Could not open video: {video}")
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    seconds = total / (cap.get(cv2.CAP_PROP_FPS) or 30.0)
    cap.release()
    parts = max(1, min(4, (os.cpu_count() or 2) // 2, int(seconds // 60)))
    edges = [round(total * i / parts) for i in range(parts)] + [None]
    out_dir.mkdir(parents=True, exist_ok=True)
    rest = (video, 12.0 if seconds > 300 else 20.0, min_sharpness, 0.08, 0.02, 0.6)
    jobs = [(*rest, edges[i], edges[i + 1], out_dir, max_width) for i in range(parts)]
    if parts == 1:
        results = [_select_once(*jobs[0])]
    else:
        with ProcessPoolExecutor(parts) as pool:
            futures = [pool.submit(_select_once, *job) for job in jobs]
        # A part can run out of memory next to the others, so repeat it alone
        results = [_select_once(*job) if f.exception() else f.result() for f, job in zip(futures, jobs)]
    indices = sorted({i for r in results for i in r.indices})
    if len(indices) > max_frames:  # already spaced by movement, so thinning widens every gap alike
        indices = [indices[i] for i in np.linspace(0, len(indices) - 1, max_frames).round().astype(int)]
    wanted = {f"{i:08d}.jpg" for i in indices}
    for extra in out_dir.glob("[0-9]*.jpg"):
        if extra.name not in wanted:
            extra.unlink()
    for number, i in enumerate(indices):
        (out_dir / f"{i:08d}.jpg").rename(out_dir / f"frame_{number:05d}.jpg")
    return Selection(indices, sum(r.forced_gaps for r in results), sum(r.candidates for r in results))
