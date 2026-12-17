import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from frame_select import extract, select_frames  # noqa: E402


def make_video(path: Path, offsets, blurred=()):
    """A camera panning over a textured wall; offsets are the x position per frame."""
    rng = np.random.default_rng(1)
    wall = cv2.resize((rng.random((90, 500)) * 255).astype("uint8"), (4000, 360),
                      interpolation=cv2.INTER_NEAREST)
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), 30, (640, 360))
    for i, x in enumerate(offsets):
        frame = wall[:, x:x + 640]
        if i in blurred:
            frame = cv2.GaussianBlur(frame, (0, 0), 8)
        writer.write(cv2.cvtColor(frame, cv2.COLOR_GRAY2BGR))
    writer.release()


class FrameSelectTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.video = Path(self.tmp.name) / "pan.avi"

    def positions(self, offsets, **kwargs):
        result = select_frames(self.video, **kwargs)
        return result, [offsets[i] for i in result.indices]

    def test_standing_still_keeps_one_frame(self):
        offsets = [100] * 90
        make_video(self.video, offsets)
        self.assertEqual(len(select_frames(self.video).indices), 1)

    def test_neighbours_overlap_at_any_speed(self):
        offsets = list(range(0, 600, 4)) + list(range(600, 2400, 20))  # slow, then fast
        make_video(self.video, offsets)
        _, kept = self.positions(offsets)
        gaps = np.diff(kept)
        self.assertLess(gaps.max(), 640 * 0.4, "neighbouring frames should share most of the view")
        self.assertGreater(np.median(gaps), 640 * 0.02, "near-duplicates should be skipped")

    def test_blurred_frames_are_not_chosen(self):
        offsets = list(range(0, 900, 6))
        blurred = set(range(30, 150, 2))
        make_video(self.video, offsets, blurred)
        result = select_frames(self.video, analysis_fps=30)
        self.assertFalse(blurred & set(result.indices))

    def test_a_fast_blurred_swing_is_bridged(self):
        offsets = list(range(0, 400, 5)) + list(range(400, 2200, 60)) + list(range(2200, 2600, 5))
        make_video(self.video, offsets, set(range(80, 110)))
        result, kept = self.positions(offsets)
        self.assertLess(np.diff(kept).max(), 640 * 0.6, "a blurred swing must not leave a hole")
        self.assertGreater(result.forced_gaps, 0)

    def test_respects_max_frames_and_writes_them(self):
        offsets = list(range(0, 3000, 12))
        make_video(self.video, offsets)
        result = select_frames(self.video, max_frames=12)
        self.assertLessEqual(len(result.indices), 12)
        out = Path(self.tmp.name) / "frames"
        written = extract(self.video, out, max_frames=12).indices
        self.assertEqual(written, result.indices)
        self.assertEqual(sorted(f.name for f in out.iterdir()), [f"frame_{i:05d}.jpg" for i in range(len(written))])


if __name__ == "__main__":
    unittest.main()
