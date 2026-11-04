"""MR !121: consistent widths, selected artifacts, and reproducible settings."""

import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.feature_analysis import (
    inspect_feature_file,
    inspect_feature_geometry,
)
from mesh_measurement.feature_settings import FeatureSettings, feature_settings_hash
from mesh_measurement.measurement import MeasurementError


def polygon_with_width(width, sides):
    factor = 2 * np.cos(np.pi / sides) if sides % 2 == 0 else 1 + np.cos(np.pi / sides)
    return trimesh.creation.cylinder(radius=width / factor, height=1.5, sections=sides)


class FeatureReviewTests(unittest.TestCase):
    def test_same_width_for_four_five_six_and_twelve_sides(self):
        for sides in (4, 5, 6, 12):
            result = inspect_feature_geometry(polygon_with_width(0.27, sides), "MM")
            with self.subTest(sides=sides):
                self.assertAlmostEqual(
                    result["minimumObservedFeatureMm"], 0.27, places=10
                )
                self.assertTrue(result["observations"])
                for observation in result["observations"]:
                    self.assertEqual(
                        observation["measurementDefinition"], "CONVEX_MIN_CALIPER_WIDTH"
                    )
                    self.assertIsNotNone(observation["widthDirection"])

    def test_width_boundary_is_not_a_global_measurement(self):
        for width in (0.299, 0.300, 0.301):
            for sides in (4, 5, 6, 12):
                result = inspect_feature_geometry(
                    polygon_with_width(width, sides), "MM"
                )
                with self.subTest(width=width, sides=sides):
                    self.assertAlmostEqual(
                        result["minimumObservedFeatureMm"], width, places=10
                    )
                    self.assertIsNone(result["minFeatureMm"])
                    self.assertEqual(
                        result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
                    )
                    self.assertFalse(result["quoteReady"])

    def test_regular_diameter_is_diagnostic_only(self):
        result = inspect_feature_geometry(polygon_with_width(0.27, 6), "MM")
        for observation in result["observations"]:
            self.assertGreater(observation["diameterMm"], observation["thicknessMm"])
            self.assertAlmostEqual(
                observation["acrossFlatsMm"], observation["thicknessMm"]
            )

    def test_runtime_trimesh_version_changes_hash(self):
        settings = FeatureSettings()
        original = feature_settings_hash(settings)
        with patch("trimesh.__version__", "review-different-version"):
            self.assertNotEqual(original, feature_settings_hash(settings))
        self.assertEqual(original, feature_settings_hash(settings))

    def test_selected_repaired_geometry_does_not_reuse_broken_original(self):
        broken = trimesh.creation.box()
        broken.update_faces(np.arange(11))
        vertices, faces = broken.vertices.copy(), broken.faces.copy()
        original = inspect_feature_geometry(broken, "MM")
        selected = trimesh.creation.box()
        repaired = inspect_feature_geometry(selected, "MM", measured_target="REPAIRED")
        self.assertEqual(original["observationState"], "FAILED")
        self.assertEqual(repaired["measuredTarget"], "REPAIRED")
        self.assertEqual(repaired["observationState"], "OBSERVED")
        self.assertIsNone(repaired["minFeatureMm"])
        self.assertFalse(repaired["absenceProfileCandidate"]["productionApproved"])
        np.testing.assert_array_equal(vertices, broken.vertices)
        np.testing.assert_array_equal(faces, broken.faces)
        # Merely labelling a broken mesh REPAIRED never makes it valid.
        self.assertEqual(
            inspect_feature_geometry(broken, "MM", measured_target="REPAIRED")[
                "observationState"
            ],
            "FAILED",
        )

    def test_selected_artifact_file_hash_and_units(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "selected.obj"
            polygon_with_width(0.27 / 25.4, 12).export(path)
            before = hashlib.sha256(path.read_bytes()).hexdigest()
            result = inspect_feature_file(path, "INCH", measured_target="REPAIRED")
            self.assertEqual(result["measuredTarget"], "REPAIRED")
            self.assertEqual(result["sourceSha256"], before)
            self.assertAlmostEqual(result["minimumObservedFeatureMm"], 0.27, places=6)
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), before)

    def test_unknown_selected_target_is_rejected(self):
        with self.assertRaises(MeasurementError) as failure:
            inspect_feature_geometry(
                trimesh.creation.box(), "MM", measured_target="ASSUMED"
            )
        self.assertEqual(failure.exception.code, "INVALID_MEASURED_TARGET")


if __name__ == "__main__":
    unittest.main()
