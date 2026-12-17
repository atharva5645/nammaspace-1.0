"""Find where a camera is inside a captured space, from its picture alone.

A position map holds the image features of many rendered views of a scene, each with its 3D position
(see build_map.py). A new picture is matched against them, and the camera position follows
from the matches. Between these full searches the matched points are followed from frame to frame,
which is much faster. Only OpenCV and NumPy are needed, and no GPU.

All positions are in the viewer's world space.
"""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

WIDTH = 960  # pictures are searched at this width
FIRST_FOVS = (50, 57, 64, 71, 78, 85)  # horizontal, degrees; tried until the camera's own is known
MIN_INLIERS = 18  # fewer agreeing points than this are no match at all
MIN_TRACKED = 18
SEARCH_AGAIN = 60  # fewer followed points than this: search again at the next chance
MAX_ERROR = 4.0  # pixels at WIDTH


def make_sift(limit: int = 2500) -> cv2.SIFT:
    return cv2.SIFT_create(nfeatures=limit, contrastThreshold=0.02, edgeThreshold=12)


def root_sift(descriptors: np.ndarray) -> np.ndarray:
    d = descriptors / np.maximum(descriptors.sum(axis=1, keepdims=True), 1e-6)
    return np.sqrt(d).astype(np.float32)


def to_gray(picture: np.ndarray) -> np.ndarray:
    gray = picture if picture.ndim == 2 else cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY)
    if gray.shape[1] == WIDTH:
        return gray
    scale = WIDTH / gray.shape[1]
    return cv2.resize(gray, (WIDTH, round(gray.shape[0] * scale)), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)


@dataclass
class Track:
    """Points of one picture with known 3D positions, to be found again in the next picture."""
    gray: np.ndarray
    pixels: np.ndarray
    world: np.ndarray
    r: np.ndarray
    t: np.ndarray


@dataclass
class Pose:
    position: np.ndarray  # camera centre, viewer world space
    forward: np.ndarray  # viewing direction, unit length
    up: np.ndarray
    inliers: int
    fov: float  # horizontal, degrees
    track: Track


class Locator:
    def __init__(self, path: Path):
        with np.load(path) as data:
            self.points = data["points"].astype(np.float64)  # 3D position of each feature
            self.photo_of = data["photo_of"]  # and the rendered view it was seen in
            features = data["features"].astype(np.float32) / 255
            self.units_per_metre = float(data["units_per_metre"])
        self.features = features
        self.photos = int(self.photo_of.max()) + 1
        self.rows = [np.nonzero(self.photo_of == i)[0] for i in range(self.photos)]
        # Roughly what each rendered view looks at, for confining a search to one part of the map
        self.photo_at = np.array([self.points[rows].mean(axis=0) if len(rows) else np.full(3, np.inf)
                                  for rows in self.rows])
        self.index = cv2.FlannBasedMatcher({"algorithm": 1, "trees": 4}, {"checks": 48})
        self.index.add([features])
        self.index.train()
        self.sift = make_sift()
        self.start_over()

    def start_over(self) -> None:
        """Forget the camera, whose field of view is learned while searching."""
        self.fov: float | None = None  # once several searches agree
        self._fovs: list[float] = []

    # ------------------------------------------------------------------ geometry

    @staticmethod
    def _camera(fov: float, shape: tuple[int, ...]) -> np.ndarray:
        f = shape[1] / 2 / np.tan(np.radians(fov) / 2)
        return np.array([[f, 0, shape[1] / 2], [0, f, shape[0] / 2], [0, 0, 1]], float)

    @staticmethod
    def _pose(track: Track, fov: float) -> Pose:
        turn = cv2.Rodrigues(track.r)[0]
        return Pose(-turn.T @ track.t.reshape(3), turn[2].copy(), -turn[1], len(track.pixels), fov, track)

    def _solve(self, world: np.ndarray, pixels: np.ndarray, shape: tuple[int, ...], fovs: tuple[float, ...]):
        """Best camera over the given fields of view: (fov, r, t, inlier rows), or None."""
        best = None
        for fov in fovs:
            k = self._camera(fov, shape)
            ok, r, t, rows = cv2.solvePnPRansac(world, pixels, k, None, iterationsCount=400, reprojectionError=MAX_ERROR,
                                                confidence=0.999, flags=cv2.SOLVEPNP_P3P)
            if ok and rows is not None and (best is None or len(rows) > len(best[3])):
                best = fov, r, t, rows[:, 0]
        if best is None or len(best[3]) < 6:
            return None
        fov, r, t, rows = best
        for _ in range(2):
            k = self._camera(fov, shape)
            r, t = cv2.solvePnPRefineLM(world[rows], pixels[rows], k, None, r, t)
            if self.fov is None:
                fov = self._refine_fov(world[rows], pixels[rows], shape, fov, r, t)
                k = self._camera(fov, shape)
                r, t = cv2.solvePnPRefineLM(world[rows], pixels[rows], k, None, r, t)
            error = np.linalg.norm(cv2.projectPoints(world, r, t, k, None)[0][:, 0] - pixels, axis=1)
            depth = (world @ cv2.Rodrigues(r)[0].T + t.reshape(3))[:, 2]
            rows = np.nonzero((error < MAX_ERROR) & (depth > 0))[0]
            if len(rows) < 6:
                return None
        return fov, r, t, rows

    def _refine_fov(self, world, pixels, shape, fov, r, t) -> float:
        def error(value: float) -> float:
            k = self._camera(value, shape)
            rr, tt = cv2.solvePnPRefineLM(world, pixels, k, None, r.copy(), t.copy())
            return float(np.median(np.linalg.norm(cv2.projectPoints(world, rr, tt, k, None)[0][:, 0] - pixels, axis=1)))

        for step in (3.0, 1.0, 0.4):
            fov = min((fov - step, fov, fov + step), key=error)
        return float(np.clip(fov, 40, 100))

    # ------------------------------------------------------------------ search and follow

    def search(self, picture: np.ndarray, around: np.ndarray | None = None) -> Pose | None:
        """Search the map for this picture.

        With `around`, only the part of the map within NEAR_M of that point is considered. A hall of
        equal seats looks the same from many places, so knowing roughly where the camera was both
        rules out the look-alikes and leaves far less to search.
        """
        gray = to_gray(picture)
        keypoints, found = self.sift.detectAndCompute(gray, None)
        if found is None or len(keypoints) < MIN_INLIERS:
            return None
        found = root_sift(found)
        pixels = np.array([k.pt for k in keypoints], np.float32)

        # Photos that share the most features with this picture. A hall full of equal seats has many
        # look-alikes, so the choice between features is made within similar photos only.
        near = self.index.knnMatch(found, k=3)
        votes = np.zeros(self.photos)
        for matches in near:
            for m in matches:
                votes[self.photo_of[m.trainIdx]] += 1 / (0.1 + m.distance)
        votes /= np.sqrt([max(50, len(rows)) for rows in self.rows])
        if around is not None:
            far = np.linalg.norm(self.photo_at - np.asarray(around), axis=1) > NEAR_M * self.units_per_metre
            # Keep the whole map if nothing is near, rather than searching nothing at all
            if not far.all():
                votes = np.where(far, -np.inf, votes)
        photos = [p for p in np.argsort(-votes)[:24] if np.isfinite(votes[p])]

        pairs: dict[tuple[int, int], float] = {}
        for photo in photos:
            rows = self.rows[photo]
            if len(rows) < 2:
                continue
            similar = found @ self.features[rows].T
            first = similar.argmax(axis=1)
            top = similar[np.arange(len(found)), first]
            mutual = similar.argmax(axis=0)[first] == np.arange(len(found))
            similar[np.arange(len(found)), first] = -1
            second = similar.max(axis=1)
            distance = np.sqrt(np.maximum(0, 2 - 2 * top)), np.sqrt(np.maximum(1e-9, 2 - 2 * second))
            for i in np.nonzero(mutual & (distance[0] < 0.82 * distance[1]))[0]:
                pair = int(i), int(rows[first[i]])
                pairs[pair] = min(pairs.get(pair, 9), distance[0][i])
        if len(pairs) < MIN_INLIERS:
            return None
        keys = np.array(list(pairs))
        world, image = self.points[keys[:, 1]], pixels[keys[:, 0]]
        solved = self._solve(world, image.astype(np.float64), gray.shape, (self.fov,) if self.fov else FIRST_FOVS)
        if solved is None:
            return None
        fov, r, t, rows = solved
        # Neighbouring views hold the same spot several times; count each feature of the picture once
        rows = rows[np.unique(keys[rows, 0], return_index=True)[1]]
        spread = np.ptp(image[rows], axis=0) / [gray.shape[1], gray.shape[0]]
        if len(rows) < MIN_INLIERS or spread.max() < 0.15:
            return None
        self._learn_fov(fov, len(rows))
        return self._pose(Track(gray, image[rows].astype(np.float32), world[rows], r, t), fov)

    def _learn_fov(self, fov: float, inliers: int) -> None:
        if self.fov is None and inliers >= 60:
            self._fovs.append(fov)
            if len(self._fovs) >= 5 and np.ptp(np.percentile(self._fovs, [25, 75])) < 4:
                self.fov = float(np.median(self._fovs))

    def follow(self, track: Track, gray: np.ndarray) -> Pose | None:
        """Find the points of `track` again in the next picture. None when too few can be seen."""
        options = {"winSize": (25, 25), "maxLevel": 4}
        there, seen, _ = cv2.calcOpticalFlowPyrLK(track.gray, gray, track.pixels[:, None], None, **options)
        back, seen_back, _ = cv2.calcOpticalFlowPyrLK(gray, track.gray, there, None, **options)
        good = (seen[:, 0] & seen_back[:, 0]).astype(bool) & (np.linalg.norm(back[:, 0] - track.pixels, axis=1) < 1)
        pixels, world = there[good, 0], track.world[good]
        if len(pixels) < MIN_TRACKED:
            return None
        fov = self.fov or (self._fovs[-1] if self._fovs else 70.0)
        ok, r, t, rows = cv2.solvePnPRansac(
            world, pixels.astype(np.float64), self._camera(fov, gray.shape), None, track.r.copy(), track.t.copy(), True,
            iterationsCount=80, reprojectionError=MAX_ERROR, flags=cv2.SOLVEPNP_ITERATIVE)
        if not ok or rows is None or len(rows) < MIN_TRACKED:
            return None
        rows = rows[:, 0]
        return self._pose(Track(gray, pixels[rows], world[rows], r, t), fov)


SURE_INLIERS = 70  # a search with this many agreeing points is believed right away
FAIR_INLIERS = 35  # with this many, once a later search from another spot or angle agrees
REFRESH_S = 1.5  # how often to search while the camera is not being followed well
SETTLED_S = 6.0  # and once it is: following already works, so a search is only a safety net
NEAR_M = 9.0  # a search is confined to this far from where the camera just was
NEAR_S = 4.0  # as long as that is this recent
WALK_M_S = 2.0
KEEP_FRAMES = 40


class Tracker:
    """Follows one moving camera in real time.

    Searches take up to a second, so they run in the background. Meanwhile the camera is followed from
    frame to frame. A finished search is brought up to date through the frames that came in since.
    Rooms have look-alike corners, so a weak search result only counts when it fits what is known.
    """

    def __init__(self, locator: Locator):
        self.locator = locator
        self._pool = ThreadPoolExecutor(1)
        self._job: Future | None = None
        self._job_time = -np.inf
        self._since: list[np.ndarray] = []  # frames that came in after the searched one
        self._pose: Pose | None = None
        self._known: tuple[Pose, float] | None = None
        self._guess: tuple[Pose, float] | None = None

    def _metres(self, a: Pose, b: Pose) -> float:
        return float(np.linalg.norm(a.position - b.position)) / self.locator.units_per_metre

    def _believable(self, found: Pose, when: float) -> bool:
        if found.inliers >= SURE_INLIERS:
            return True
        if self._known is not None and abs(when - self._known[1]) < 5:
            return self._metres(found, self._known[0]) < 1 + WALK_M_S * abs(when - self._known[1])
        if found.inliers < FAIR_INLIERS:
            return False
        guess, self._guess = self._guess, (found, when)
        if guess is None or when - guess[1] > 8:
            return False
        moved, turned = self._metres(found, guess[0]), float(found.forward @ guess[0].forward)
        # The same picture twice would only repeat the same mistake
        if moved < 0.1 and turned > 0.995:
            self._guess = guess
            return False
        return moved < 1 + WALK_M_S * (when - guess[1])

    def locate(self, picture: np.ndarray, now: float) -> Pose | None:
        gray = to_gray(picture)
        pose = self.locator.follow(self._pose.track, gray) if self._pose is not None else None
        if pose is not None and self._known is not None and self._metres(pose, self._known[0]) > 0.5 + WALK_M_S * (now - self._known[1]):
            pose = None

        if self._job is not None:
            self._since.append(gray)
            if self._job.done():
                found = self._job.result()
                if found is not None and self._believable(found, self._job_time):
                    for frame in self._since:
                        found = self.locator.follow(found.track, frame)
                        if found is None:
                            break
                    pose = found or pose
                self._job = None
            elif len(self._since) > KEEP_FRAMES:
                self._since.pop(0)  # a search this slow is not going to be caught up with
        if self._job is None:
            # While the camera is being followed well there is nothing to find, so searches drop back
            # to a safety net. That leaves the one search thread free for the frames being followed,
            # instead of starting over every second and a half.
            settled = pose is not None and pose.inliers >= SEARCH_AGAIN
            if not settled or now - self._job_time > SETTLED_S:
                near = self._known[0].position if self._known is not None and now - self._known[1] < NEAR_S else None
                self._job, self._job_time, self._since = self._pool.submit(self.locator.search, gray, near), now, []

        self._pose = pose
        if pose is not None:
            self._known = pose, now
        return pose

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)
