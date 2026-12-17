"""Pluggable 2D room/furniture object tagging contracts and runners."""

from .base import DetectionSource, DetectionStatus, ObjectTagger, RawDetection, SAM3Tagger
from .gemini_tagger import PROMPT_VERSION, GeminiConfigError, GeminiTagger
from .lift3d import (
    ColmapCamera,
    ColmapImage,
    colmap_pixels_to_tag_norm,
    filter_foreground_depth_cluster,
    lift_object_tags_to_3d,
    parse_colmap_cameras_txt,
    parse_colmap_images_txt,
    parse_colmap_points3d_txt,
    parse_ply_vertices,
    project_world_points,
    qvec_to_rotmat,
    validate_object_tags_3d_document,
    world_to_camera_center,
)
from .geometry import (
    PreparedTaggingImage,
    box_iou,
    compute_confidence,
    convert_box_to_norm,
    convert_polygon_to_norm,
    is_plausible_box,
    load_and_prepare_image,
    postprocess_detections,
)
from .mock_tagger import MockTagger
from .runner import TaggingImageInput, build_image_inputs, run_object_tagging, validate_object_tags_document
from .vocabulary import DEFAULT_VOCABULARY, SYNONYMS, canonicalize_label, vocabulary_hash

__all__ = [
    "DEFAULT_VOCABULARY",
    "PROMPT_VERSION",
    "SYNONYMS",
    "DetectionSource",
    "DetectionStatus",
    "GeminiConfigError",
    "GeminiTagger",
    "MockTagger",
    "ObjectTagger",
    "PreparedTaggingImage",
    "RawDetection",
    "SAM3Tagger",
    "TaggingImageInput",
    "box_iou",
    "build_image_inputs",
    "canonicalize_label",
    "compute_confidence",
    "convert_box_to_norm",
    "convert_polygon_to_norm",
    "is_plausible_box",
    "load_and_prepare_image",
    "postprocess_detections",
    "run_object_tagging",
    "validate_object_tags_document",
    "validate_object_tags_3d_document",
    "vocabulary_hash",
    "world_to_camera_center",
    "ColmapCamera",
    "ColmapImage",
    "colmap_pixels_to_tag_norm",
    "filter_foreground_depth_cluster",
    "lift_object_tags_to_3d",
    "parse_colmap_cameras_txt",
    "parse_colmap_images_txt",
    "parse_colmap_points3d_txt",
    "parse_ply_vertices",
    "project_world_points",
    "qvec_to_rotmat",
]
