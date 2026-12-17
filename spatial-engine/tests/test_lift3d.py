import json
import math
import struct
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ENGINE_ROOT = Path(__file__).resolve().parents[1]
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

from tagging import (
    ColmapCamera,
    MockTagger,
    RawDetection,
    colmap_pixels_to_tag_norm,
    filter_foreground_depth_cluster,
    lift_object_tags_to_3d,
    postprocess_detections,
    project_world_points,
    qvec_to_rotmat,
    validate_object_tags_3d_document,
    world_to_camera_center,
)


def _look_at_colmap_pose(eye: np.ndarray, target: np.ndarray) -> tuple[tuple[float, float, float, float], tuple[float, float, float]]:
    """Build COLMAP world-to-camera (qvec, tvec) looking from eye toward target."""
    forward = target - eye
    forward = forward / np.linalg.norm(forward)
    up_hint = np.array([0.0, -1.0, 0.0], dtype=np.float64)
    right = np.cross(forward, up_hint)
    if np.linalg.norm(right) < 1e-6:
        right = np.array([1.0, 0.0, 0.0], dtype=np.float64)
    right = right / np.linalg.norm(right)
    down = np.cross(forward, right)
    # Rows of R_wc are right, down, forward
    rot = np.vstack([right, down, forward])
    tvec = -rot @ eye

    # Rotation matrix to unit quaternion (qw, qx, qy, qz)
    trace = np.trace(rot)
    if trace > 0:
        s = 0.5 / math.sqrt(trace + 1.0)
        qw = 0.25 / s
        qx = (rot[2, 1] - rot[1, 2]) * s
        qy = (rot[0, 2] - rot[2, 0]) * s
        qz = (rot[1, 0] - rot[0, 1]) * s
    else:
        qw = math.sqrt(max(0.0, 1.0 + rot[0, 0] + rot[1, 1] + rot[2, 2])) / 2.0
        qx = math.copysign(math.sqrt(max(0.0, 1.0 + rot[0, 0] - rot[1, 1] - rot[2, 2])) / 2.0, rot[2, 1] - rot[1, 2])
        qy = math.copysign(math.sqrt(max(0.0, 1.0 - rot[0, 0] + rot[1, 1] - rot[2, 2])) / 2.0, rot[0, 2] - rot[2, 0])
        qz = math.copysign(math.sqrt(max(0.0, 1.0 - rot[0, 0] - rot[1, 1] + rot[2, 2])) / 2.0, rot[1, 0] - rot[0, 1])
    return (qw, qx, qy, qz), (float(tvec[0]), float(tvec[1]), float(tvec[2]))


class Lift3DTests(unittest.TestCase):
    def test_pose_conversion_and_projection_roundtrip(self):
        eye = np.array([1.2, -0.5, -2.0])
        target = np.array([0.0, 0.0, 2.0])
        qvec, tvec = _look_at_colmap_pose(eye, target)
        center = world_to_camera_center(qvec, tvec)
        np.testing.assert_allclose(center, eye, atol=1e-6)
        rot = qvec_to_rotmat(qvec)
        np.testing.assert_allclose(rot @ rot.T, np.eye(3), atol=1e-6)

        cam = ColmapCamera(1, "SIMPLE_RADIAL", 800, 600, (600.0, 400.0, 300.0, -0.05))
        uv, depths, idx, warn = project_world_points(np.array([target, [1.2, -0.5, -5.0]]), cam, qvec, tvec)
        self.assertIsNone(warn)
        self.assertEqual(len(idx), 1)
        self.assertAlmostEqual(float(uv[0, 0]), 400.0, places=3)
        self.assertAlmostEqual(float(uv[0, 1]), 300.0, places=3)
        self.assertGreater(float(depths[0]), 3.5)

    def test_colmap_pixel_to_tag_norm_accounts_for_exif_and_center_crop(self):
        # Raw 900x600 with Orientation=6 -> EXIF-transposed (600x900), center-cropped by ingest.py to (600x600)
        uv = np.array([[0.0, 0.0], [300.0, 300.0], [600.0, 600.0]])
        norm = colmap_pixels_to_tag_norm(
            uv,
            colmap_width=600,
            colmap_height=600,
            tag_width=600,
            tag_height=900,
            center_cropped=True,
        )
        # crop_top = (900 - 600) / 2 = 150 -> y in [150/900, 750/900] = [0.1667, 0.8333]
        np.testing.assert_allclose(norm[0], [0.0, 150.0 / 900.0], atol=1e-6)
        np.testing.assert_allclose(norm[1], [0.5, 0.5], atol=1e-6)
        np.testing.assert_allclose(norm[2], [1.0, 750.0 / 900.0], atol=1e-6)

    def test_outlier_rejection_selects_foreground_cluster_over_wall(self):
        rng = np.random.default_rng(7)
        fg = np.column_stack([rng.normal(0.5, 0.05, 12), rng.normal(0.2, 0.05, 12), rng.normal(2.0, 0.04, 12)])
        wall = np.column_stack([rng.normal(0.5, 0.1, 20), rng.normal(0.2, 0.1, 20), rng.normal(6.5, 0.05, 20)])
        pts = np.vstack([fg, wall])
        depths = pts[:, 2]
        filtered_pts, filtered_depths = filter_foreground_depth_cluster(pts, depths, min_points=8)
        self.assertEqual(len(filtered_pts), 12)
        self.assertLess(float(np.median(filtered_depths)), 2.5)

        too_few_pts, _ = filter_foreground_depth_cluster(fg[:5], fg[:5, 2], min_points=8)
        self.assertEqual(len(too_few_pts), 0)

    def test_synthetic_room_end_to_end_multi_view_single_view_and_dense_ply(self):
        rng = np.random.default_rng(42)
        table_gt = np.array([0.5, 0.3, 3.0])
        table_pts = table_gt + rng.uniform([-0.35, -0.2, -0.25], [0.35, 0.2, 0.25], size=(36, 3))
        lamp_gt = np.array([-0.35, 0.1, 3.2])
        lamp_pts = lamp_gt + rng.uniform([-0.08, -0.12, -0.08], [0.08, 0.12, 0.08], size=(12, 3))
        # Background wall points directly behind table
        wall_pts = np.column_stack([rng.uniform(-0.5, 1.5, 40), rng.uniform(-0.5, 1.0, 40), np.full(40, 6.5)])
        all_pts = np.vstack([table_pts, lamp_pts, wall_pts])

        cam = ColmapCamera(1, "PINHOLE", 800, 600, (650.0, 650.0, 400.0, 300.0))
        eyes = [
            np.array([-0.8, -0.4, 0.0]),
            np.array([0.5, -0.5, -0.2]),
            np.array([1.7, -0.4, 0.1]),
        ]
        poses = [_look_at_colmap_pose(eye, table_gt) for eye in eyes]

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cameras_txt = root / "cameras.txt"
            cameras_txt.write_text("1 PINHOLE 800 600 650 650 400 300\n", encoding="utf-8")

            points_lines = []
            for idx, (x, y, z) in enumerate(all_pts, start=1):
                points_lines.append(f"{idx} {x:.6f} {y:.6f} {z:.6f} 180 140 110 0.5 1 0")
            points3d_txt = root / "points3D.txt"
            points3d_txt.write_text("\n".join(points_lines) + "\n", encoding="utf-8")

            image_lines = []
            images_payload = []
            for cam_idx, (qvec, tvec) in enumerate(poses, start=1):
                name = f"{cam_idx:04d}.jpg"
                uv_t, _, _, _ = project_world_points(table_pts, cam, qvec, tvec)
                uv_norm = colmap_pixels_to_tag_norm(uv_t, colmap_width=800, colmap_height=600, tag_width=800, tag_height=600)
                x0, y0 = np.min(uv_norm, axis=0) - 0.02
                x1, y1 = np.max(uv_norm, axis=0) + 0.02
                raw_dets = [RawDetection(label="table", box_2d=(y0 * 1000, x0 * 1000, y1 * 1000, x1 * 1000), model_confidence=0.9)]

                # Put lamp only in view 1 to verify single_view fallback
                obs_tokens = []
                for row_idx in range(len(uv_t)):
                    obs_tokens.append(f"{uv_t[row_idx, 0]:.2f} {uv_t[row_idx, 1]:.2f} {row_idx + 1}")
                if cam_idx == 1:
                    uv_l, _, _, _ = project_world_points(lamp_pts, cam, qvec, tvec)
                    uv_l_norm = colmap_pixels_to_tag_norm(uv_l, colmap_width=800, colmap_height=600, tag_width=800, tag_height=600)
                    lx0, ly0 = np.min(uv_l_norm, axis=0) - 0.01
                    lx1, ly1 = np.max(uv_l_norm, axis=0) + 0.01
                    raw_dets.append(RawDetection(label="lamp", box_2d=(ly0 * 1000, lx0 * 1000, ly1 * 1000, lx1 * 1000), model_confidence=0.88))

                # Feed through MockTagger/postprocess pipeline to match real object_tags.json
                mock_dets = postprocess_detections(MockTagger(raw_dets).tag_image(b"", ()), image_id=name, source="mock")
                images_payload.append({
                    "image_id": name,
                    "filename": f"view_{cam_idx}.jpg",
                    "sha256": "a" * 64,
                    "width": 800,
                    "height": 600,
                    "detections": mock_dets,
                })
                image_lines.append(
                    f"{cam_idx} {qvec[0]} {qvec[1]} {qvec[2]} {qvec[3]} {tvec[0]} {tvec[1]} {tvec[2]} 1 {name}"
                )
                image_lines.append(" ".join(obs_tokens))

            images_txt = root / "images.txt"
            images_txt.write_text("\n".join(image_lines) + "\n", encoding="utf-8")

            # Also write a binary_little_endian dense PLY refining the table
            dense_ply = root / "surface.ply"
            header = (
                "ply\nformat binary_little_endian 1.0\n"
                f"element vertex {len(table_pts)}\n"
                "property float x\nproperty float y\nproperty float z\nend_header\n"
            ).encode("ascii")
            body = b"".join(struct.pack("<fff", float(p[0]), float(p[1]), float(p[2])) for p in table_pts)
            dense_ply.write_bytes(header + body)

            doc = lift_object_tags_to_3d(
                project_id="proj-synth",
                object_tags_doc={"images": images_payload},
                cameras_txt=cameras_txt,
                images_txt=images_txt,
                points3d_txt=points3d_txt,
                dense_ply_path=dense_ply,
                source_tags_revision=2,
                reconstruction_job_id="recon-1",
            )
            validate_object_tags_3d_document(doc)
            self.assertFalse(doc["metric"])
            self.assertEqual(doc["source_tags_revision"], 2)
            self.assertTrue(doc["dense_refined"])

            by_label = {inst["label"]: inst for inst in doc["instances"]}
            self.assertIn("table", by_label)
            self.assertIn("lamp", by_label)

            table = by_label["table"]
            self.assertEqual(table["supporting_views"], 3)
            self.assertFalse(table["single_view"])
            self.assertNotIn("dimensions", table)
            np.testing.assert_allclose(table["center"], table_gt, atol=0.15)

            lamp = by_label["lamp"]
            self.assertEqual(lamp["supporting_views"], 1)
            self.assertTrue(lamp["single_view"])
            self.assertLessEqual(lamp["confidence"], 0.45)
            np.testing.assert_allclose(lamp["center"], lamp_gt, atol=0.15)

            # Metric scaling gated on metric_scale_registered=True
            metric_doc = lift_object_tags_to_3d(
                project_id="proj-synth",
                object_tags_doc={"images": images_payload},
                cameras_txt=cameras_txt,
                images_txt=images_txt,
                points3d_txt=points3d_txt,
                metric_scale_registered=True,
                meters_per_unit=2.0,
            )
            self.assertTrue(metric_doc["metric"])
            metric_table = next(inst for inst in metric_doc["instances"] if inst["label"] == "table")
            self.assertIn("dimensions", metric_table)
            np.testing.assert_allclose(metric_table["center"], table_gt * 2.0, atol=0.3)


if __name__ == "__main__":
    unittest.main()
