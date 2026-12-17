"""Positioning from a picture: a made-up room with painted walls, where the true camera is known."""
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "locate"))
from build_map import FOV, features_of, look, standing_spots, viewer_matrix  # noqa: E402
from locator import Locator, Tracker, make_sift  # noqa: E402

SIZE = 6.0  # metres, a cube from 0 to SIZE


@pytest.fixture(scope="module")
def walls():
    rng = np.random.default_rng(3)
    pictures = []
    for _ in range(6):
        wall = np.full((900, 900, 3), 128, np.uint8)
        for _ in range(260):
            x, y = rng.integers(0, 900, 2)
            w, h = rng.integers(12, 90, 2)
            cv2.rectangle(wall, (int(x), int(y)), (int(x + w), int(y + h)), rng.integers(0, 255, 3).tolist(), -1)
        pictures.append(wall)
    return pictures


def photograph(walls, turn, eye, fov=FOV, width=960, height=540):
    focal = width / 2 / np.tan(np.radians(fov) / 2)
    u, v = np.meshgrid(np.arange(width), np.arange(height))
    rays = np.stack([(u - width / 2) / focal, (v - height / 2) / focal, np.ones_like(u, float)], -1) @ turn
    with np.errstate(divide="ignore", invalid="ignore"):
        away = np.where(rays > 0, (SIZE - eye) / rays, -eye / rays)
    away[~np.isfinite(away)] = np.inf
    axis = away.argmin(-1)
    depth = away.min(-1)
    hit = eye + rays * depth[..., None]
    picture = np.zeros((height, width, 3), np.uint8)
    for a in range(3):
        for side in range(2):
            mine = (axis == a) & ((np.take_along_axis(rays, axis[..., None], -1)[..., 0] > 0) == side)
            others = [i for i in range(3) if i != a]
            x, y = (np.clip(hit[mine][:, others] / SIZE, 0, 0.999) * 900).astype(int).T
            picture[mine] = walls[a * 2 + side][y, x]
    return picture, depth, np.ones((height, width))


@pytest.fixture(scope="module")
def locator(walls, tmp_path_factory):
    sift, points, features, photo_of = make_sift(900), [], [], []
    for x in (1.5, 3, 4.5):
        for z in (1.5, 3, 4.5):
            for k in range(8):
                turn, eye = look(k * np.pi / 4, 0), np.array([x, 1.4, z])
                world, found = features_of(*photograph(walls, turn, eye), turn, eye, sift, 1.0)
                points.append(world)
                features.append(found)
                photo_of.append(np.full(len(world), len(photo_of), np.int32))
    path = tmp_path_factory.mktemp("map") / "room.npz"
    np.savez(path, points=np.concatenate(points).astype(np.float32), features=np.concatenate(features),
             photo_of=np.concatenate(photo_of), units_per_metre=1.0)
    return Locator(path)


def test_finds_position_direction_and_lens(walls, locator):
    locator.start_over()
    turn, eye = look(0.7, 0.05), np.array([2.2, 1.5, 3.6])
    pose = locator.search(photograph(walls, turn, eye, fov=62)[0])
    assert pose is not None
    assert np.linalg.norm(pose.position - eye) < 0.05
    assert pose.forward @ turn[2] > 0.9995
    assert pose.up[1] > 0.99
    assert abs(pose.fov - 62) < 1.5


def test_unknown_place_gives_nothing(locator):
    noise = np.random.default_rng(0).integers(0, 255, (540, 960), np.uint8)
    assert locator.search(cv2.GaussianBlur(noise, (0, 0), 3)) is None
    assert locator.search(np.zeros((540, 960), np.uint8)) is None


def test_follows_a_walk_and_recovers(walls, locator):
    locator.start_over()
    tracker, errors = Tracker(locator), []
    for step in range(40):
        eye = np.array([1.8 + step * 0.05, 1.4, 3.0])
        # Someone covers the camera for a moment
        picture = np.zeros((540, 960, 3), np.uint8) if 15 <= step < 18 else photograph(walls, look(0.4 + step * 0.01, 0), eye)[0]
        pose = tracker.locate(picture, step * 0.1)
        assert pose is None or not 15 <= step < 18
        if pose is not None:
            errors.append((step, float(np.linalg.norm(pose.position - eye))))
        if tracker._job is not None and pose is None:
            tracker._job.exception(timeout=30)  # the test renders slowly; give searches their turn
    tracker.close()
    assert max(e for _, e in errors) < 0.15
    assert any(step < 10 for step, _ in errors) and any(step > 25 for step, _ in errors)


def test_weak_matches_need_confirmation(locator):
    tracker = Tracker(locator)

    class Found:
        def __init__(self, x, inliers, yaw=0.0):
            self.position, self.inliers, self.forward = np.array([x, 1.4, 1.0]), inliers, look(yaw, 0)[2]

    assert tracker._believable(Found(1, 200), 0)
    assert not tracker._believable(Found(1, 20), 0)
    assert not tracker._believable(Found(1, 40), 1)
    assert not tracker._believable(Found(1, 40), 2)  # the same view again proves nothing
    assert tracker._believable(Found(1.3, 40, 0.2), 3)
    tracker._known = Found(1, 99), 10.0
    assert tracker._believable(Found(1.5, 20), 10.5)
    assert not tracker._believable(Found(5, 60), 10.5)
    tracker.close()


def test_viewer_matrix_matches_playcanvas():
    # Rotations apply X first, then Y, then Z
    turn, scale, shift = viewer_matrix({"rotation": [90, 0, 90], "scale": [2, 2, 2], "position": [1, 2, 3]})
    assert np.allclose(scale * turn @ [0, 1, 0] + shift, [1, 2, 5])
    assert np.allclose(scale * turn @ [1, 0, 0] + shift, [1, 4, 3])


def test_viewpoints_stand_on_the_floor():
    import base64
    walkable = {"unitsPerMetre": 2, "cell": 0.5, "rows": 8, "cols": 8, "origin": [10, 20], "floor": [0, 0, 1],
                "walkable": base64.b64encode(bytes([0xF0] * 8)).decode()}
    spots = standing_spots(walkable, 1.0)
    assert len(spots) and (spots[:, 0] < 12).all() and (spots[:, 2] > 20).all()
    assert np.allclose(spots[:, 1], 1 + 1.35 * 2)
