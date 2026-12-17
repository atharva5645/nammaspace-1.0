import base64
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from auto_scene import level_transform, make_scene  # noqa: E402
from build_walkable import build, load_splats  # noqa: E402
from clean_splat import write_ply  # noqa: E402

NAMES = ["x", "y", "z", "rot_0", "rot_1", "rot_2", "rot_3", "scale_0", "scale_1", "scale_2",
         "opacity", "f_dc_0", "f_dc_1", "f_dc_2"]
SIZE = 0.06


def plane(rng, origin, u, v, per_m2=500):
    """Flat splats covering a rectangle; returns centres and the rectangle's normal."""
    origin, u, v = (np.array(a, float) for a in (origin, u, v))
    n = int(np.linalg.norm(u) * np.linalg.norm(v) * per_m2)
    pts = origin + rng.random((n, 1)) * u + rng.random((n, 1)) * v
    normal = np.cross(u, v)
    return pts, np.tile(normal / np.linalg.norm(normal), (n, 1))


def make_room(path: Path, rot: Rotation, scale: float, shift, floor=True, extra=()):
    """A 5 x 4 x 2.6 m room with a 1.2 x 0.8 m table in the middle, in scrambled coordinates."""
    rng = np.random.default_rng(3)
    parts = [plane(rng, [0, 0, 0], [5, 0, 0], [0, 2.6, 0]), plane(rng, [0, 0, 4], [5, 0, 0], [0, 2.6, 0]),
             plane(rng, [0, 0, 0], [0, 0, 4], [0, 2.6, 0]), plane(rng, [5, 0, 0], [0, 0, 4], [0, 2.6, 0]),
             plane(rng, [0, 2.6, 0], [5, 0, 0], [0, 0, 4]), plane(rng, [1.9, 0.75, 1.6], [1.2, 0, 0], [0, 0, 0.8])]
    if floor:
        parts.append(plane(rng, [0, 0, 0], [5, 0, 0], [0, 0, 4]))
    parts += [plane(rng, *surface) for surface in extra]
    xyz, normal = (np.concatenate(a) for a in zip(*parts))
    xyz = xyz + rng.normal(0, 0.01, xyz.shape)
    # Splat orientation: turn the thin local z axis onto the surface normal
    q = np.stack([Rotation.align_vectors([n], [[0, 0, 1]])[0].as_quat() for n in np.unique(normal, axis=0)])
    which = np.unique(normal, axis=0, return_inverse=True)[1].ravel()
    quat = (rot * Rotation.from_quat(q[which])).as_quat()
    d = np.zeros((len(xyz), len(NAMES)), np.float32)
    d[:, 0:3] = rot.apply(xyz) * scale + shift
    d[:, 3], d[:, 4:7] = quat[:, 3], quat[:, :3]
    d[:, 7:9], d[:, 9] = np.log(SIZE / 2 * scale), np.log(0.004 * scale)
    d[:, 10] = -1.5  # about 18% opacity, as MCMC training produces
    header = ["ply", "format binary_little_endian 1.0", f"element vertex {len(d)}",
              *(f"property float {n}" for n in NAMES), "end_header"]
    write_ply(path, [(h + "\n").encode() for h in header], d)

    poses = []
    for angle in np.linspace(0, 2 * np.pi, 24, endpoint=False):
        centre = np.array([2.5 + 1.5 * np.cos(angle), 1.5, 2 + 1.3 * np.sin(angle)])
        ahead = np.array([np.cos(angle), -0.25, np.sin(angle)])
        ahead /= np.linalg.norm(ahead)
        right = np.cross(ahead, [0, 1, 0]) / np.linalg.norm(np.cross(ahead, [0, 1, 0]))
        m = np.eye(4)
        m[:3, :3] = rot.as_matrix() @ np.column_stack([right, np.cross(ahead, right), ahead])
        m[:3, 3] = rot.apply(centre) * scale + shift
        poses.append(m)
    return np.array(poses)


class AutoSceneTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.ply = self.dir / "room.ply"

    def test_levels_scales_and_maps_a_scrambled_room(self):
        for seed in range(3):
            rot = Rotation.random(random_state=seed)
            poses = make_room(self.ply, rot, 0.37, [1.0, -2.0, 0.5])
            config, _ = make_scene(self.ply, poses, self.dir, "room", "Room", "/scenes/room", 1000, "test")
            t = config["transform"]
            viewer = Rotation.from_euler("xyz", t["rotation"], degrees=True)
            up = (viewer * rot).apply([0, 1, 0])
            self.assertLess(np.degrees(np.arccos(np.clip(up[1], -1, 1))), 1.0, "floor should be level")
            self.assertAlmostEqual(t["scale"][0] * 0.37, 1.0, delta=0.12)
            floor = viewer.apply((rot.apply([2.5, 0, 2]) * 0.37 + [1.0, -2.0, 0.5]) * t["scale"][0]) + t["position"]
            self.assertAlmostEqual(floor[1], 0.0, delta=0.05)
            self.assertEqual(config["walkableMap"], "/scenes/room/walkable.json")

    def test_map_excludes_walls_and_table(self):
        poses = make_room(self.ply, Rotation.identity(), 1.0, [0, 0, 0])
        self.assertEqual(len(poses), 24)
        result = build(load_splats(self.ply, [0, 0, 0], [0, 0, 0], 1.0), [0.8, 1.6, 0.8], units_per_metre=1.0)
        bits = np.unpackbits(np.frombuffer(base64.b64decode(result["walkable"]), np.uint8))
        walk = bits[:result["cols"] * result["rows"]].reshape(result["rows"], result["cols"])

        def at(x, z):
            return bool(walk[int((z - result["origin"][1]) / result["cell"]), int((x - result["origin"][0]) / result["cell"])])

        self.assertTrue(at(0.8, 0.8) and at(4.2, 3.2) and at(2.5, 0.8))
        self.assertFalse(at(2.5, 2.0), "table")
        self.assertFalse(at(0.05, 2.0), "wall")
        self.assertGreater(result["report"]["walkable_m2"], 11)
        self.assertLess(result["report"]["walkable_m2"], 19)

    def test_follows_steps_but_not_seats(self):
        # Three 18 cm steps up along x, 1 m deep, and a 45 cm high bench on the flat part
        steps = [([2 + i, 0.18 * (i + 1), 0], [1, 0, 0], [0, 0, 4]) for i in range(3)]
        risers = [([2 + i, 0.18 * i, 0], [0, 0.18, 0], [0, 0, 4]) for i in range(3)]
        bench = [([0.6, 0.45, 2.8], [0.8, 0, 0], [0, 0, 0.5]), ([0.6, 0, 2.8], [0.8, 0, 0], [0, 0.45, 0])]
        make_room(self.ply, Rotation.identity(), 1.0, [0, 0, 0], extra=steps + risers + bench)
        splats = load_splats(self.ply, [0, 0, 0], [0, 0, 0], 1.0)
        keep = (splats["xyz"][:, 1] < 0.6) | (splats["xyz"][:, 1] > 0.9)  # without the table of make_room
        keep &= ~((splats["xyz"][:, 0] > 2.05) & (splats["xyz"][:, 1] < 0.1))  # nor the floor under the steps
        splats = {key: value[keep] for key, value in splats.items()}
        path = np.array([[x, 1.5 + 0.18 * max(0, int(x) - 1), 1.5] for x in np.arange(0.5, 4.6, 0.1)])
        for walked in (None, path):
            result = build(splats, [0.8, 1.6, 0.8], units_per_metre=1.0, path=walked)
            levels = result["levels"]
            heights = np.frombuffer(base64.b64decode(levels["heights"]), "<i2").reshape(levels["rows"], levels["cols"]) / 100
            bits = np.unpackbits(np.frombuffer(base64.b64decode(result["walkable"]), np.uint8))
            walk = bits[:result["cols"] * result["rows"]].reshape(result["rows"], result["cols"])

            def cell(grid, size, x, z):
                return grid[int((z - result["origin"][1]) / size), int((x - result["origin"][0]) / size)]

            for x, floor in ((1.0, 0.0), (2.5, 0.18), (3.5, 0.36), (4.5, 0.54)):
                self.assertAlmostEqual(cell(heights, levels["cell"], x, 1.5), floor, delta=0.06)
                self.assertTrue(cell(walk, result["cell"], x, 1.5), f"step at x={x}")
            self.assertFalse(cell(walk, result["cell"], 1.0, 3.05), "bench")

    def test_flat_room_stays_one_plane(self):
        poses = make_room(self.ply, Rotation.identity(), 1.0, [0, 0, 0])
        result = build(load_splats(self.ply, [0, 0, 0], [0, 0, 0], 1.0), [0.8, 1.6, 0.8], units_per_metre=1.0,
                       path=poses[:, :3, 3])
        self.assertNotIn("levels", result)

    def test_refuses_when_there_is_no_floor(self):
        make_room(self.ply, Rotation.identity(), 1.0, [0, 0, 0], floor=False)
        with self.assertRaises(ValueError):
            build(load_splats(self.ply, [0, 0, 0], [0, 0, 0], 1.0), [0.8, 1.6, 0.8], units_per_metre=1.0)

    def test_disagreeing_cameras_are_reported(self):
        poses = make_room(self.ply, Rotation.identity(), 1.0, [0, 0, 0])
        poses[::2, :3, 1] *= -1
        with self.assertRaises(ValueError):
            level_transform(self.ply, poses)


if __name__ == "__main__":
    unittest.main()
