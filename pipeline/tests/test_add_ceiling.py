import base64
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parents[1] / "tools"))
from add_ceiling import ceiling_heights  # noqa: E402


def plate(x0, x1, z0, z1, y):
    """A solid horizontal plate of 5 cm splats."""
    x, z = np.meshgrid(np.arange(x0, x1, 0.05), np.arange(z0, z1, 0.05))
    return np.c_[x.ravel(), np.full(x.size, y), z.ravel()]


class CeilingTest(unittest.TestCase):
    walkable = {"origin": [0, 0], "cell": 0.1, "cols": 60, "rows": 40, "floor": [0, 0, 0], "unitsPerMetre": 1}

    def heights(self, points):
        out = ceiling_heights(points, np.full(len(points), 0.0025), self.walkable)
        return np.frombuffer(base64.b64decode(out["heights"]), "<i2").reshape(out["rows"], out["cols"]) / 100

    def test_flat_ceiling_with_a_hanging_light(self):
        room = np.r_[plate(0, 6, 0, 4, 2.6), plate(3, 3.5, 2, 2.5, 2.0)]
        h = self.heights(room)
        self.assertAlmostEqual(h[1, 2], 2.6, places=1)
        self.assertAlmostEqual(h[9, 13], 2.0, places=1)
        self.assertLess(h[9, 11], 2.35)  # already low one square before the light

    def test_walls_furniture_and_dust_do_not_lower_it(self):
        y, z = np.meshgrid(np.arange(0, 2.6, 0.05), np.arange(0, 4, 0.05))
        wall = np.c_[np.full(y.size, 0.1), y.ravel(), z.ravel()]
        h = self.heights(np.r_[plate(0, 6, 0, 4, 2.6), wall, plate(2, 3, 1, 2, 0.8), [[4.1, 2.0, 1.1]]])
        np.testing.assert_allclose(h, 2.6, atol=0.02)


if __name__ == "__main__":
    unittest.main()
