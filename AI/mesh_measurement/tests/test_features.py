"""Analytic references and unsupported cases for provisional 110 observations."""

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
from mesh_measurement.measurement import Limits, MeasurementError
from tools.feature_rule_preview import preview_feature_rule


def pin(diameter, sections=12):
    return trimesh.creation.cylinder(radius=diameter / 2, height=1.5, sections=sections)


class FeatureTests(unittest.TestCase):
    def test_policy_boundary_is_not_automatic_pass(self):
        policy = {"dfm_rules": {"min_feature_mm": {"warn_below": 0.3}}}
        for diameter, expected in (
            (0.299, "WARN_EVIDENCE"),
            (0.3, "BOUNDARY_REVIEW"),
            (0.301, "INCOMPLETE"),
        ):
            result = inspect_feature_geometry(pin(diameter / np.cos(np.pi / 12)), "MM")
            self.assertEqual(
                preview_feature_rule(
                    result["minimumObservedFeatureMm"], 0.00002, policy
                ),
                expected,
            )
        self.assertEqual(preview_feature_rule(None, 0.00002, policy), "INCOMPLETE")
        changed = {"dfm_rules": {"min_feature_mm": {"warn_below": 0.4}}}
        self.assertEqual(preview_feature_rule(0.301, 0.00002, changed), "WARN_EVIDENCE")

    def test_hollow_ring_does_not_turn_inner_hole_into_pin(self):
        mesh = trimesh.creation.annulus(r_min=0.1, r_max=1, height=2, sections=12)
        result = inspect_feature_geometry(mesh, "MM")
        self.assertIsNone(result["minimumObservedFeatureMm"])
        self.assertEqual(result["reasonCode"], "NO_SUPPORTED_FEATURE_OBSERVATION")

    def test_five_sided_cap_is_not_automatic_absence(self):
        result = inspect_feature_geometry(pin(0.2, 5), "MM")
        self.assertEqual(result["attachedObservationCount"], 0)
        self.assertIsNone(result["minFeatureMm"])

    def test_analytic_boundary_and_no_policy_decision(self):
        for diameter in (0.15, 0.2, 0.25, 0.28, 0.299, 0.3, 0.301, 0.6):
            with self.subTest(diameter=diameter):
                result = inspect_feature_geometry(pin(diameter), "MM")
                self.assertEqual(result["observationState"], "OBSERVED")
                self.assertAlmostEqual(
                    result["minimumObservedFeatureMm"],
                    diameter * np.cos(np.pi / 12),
                    places=10,
                )
                self.assertIsNone(result["minFeatureMm"])
                self.assertFalse(result["quoteReady"])
                self.assertEqual(
                    result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
                )

    def test_across_flats_is_kept_separate(self):
        result = inspect_feature_geometry(pin(0.28), "MM")
        self.assertAlmostEqual(
            result["observations"][0]["acrossFlatsMm"],
            0.28 * np.cos(np.pi / 12),
            places=10,
        )
        self.assertLess(result["observations"][0]["acrossFlatsMm"], 0.28)

    def test_rotation_translation_and_refinement(self):
        mesh = pin(0.3)
        mesh.apply_transform(trimesh.transformations.rotation_matrix(0.83, [1, 2, 3]))
        mesh.apply_translation([17, -8, 5])
        for target in (mesh, mesh.subdivide(), mesh.subdivide().subdivide()):
            result = inspect_feature_geometry(target, "MM")
            self.assertEqual(result["observationState"], "OBSERVED")
            self.assertAlmostEqual(
                result["minimumObservedFeatureMm"], 0.3 * np.cos(np.pi / 12), places=8
            )

    def test_facet_resolution(self):
        for sections in (6, 12, 24, 48):
            with self.subTest(sections=sections):
                result = inspect_feature_geometry(pin(0.2, sections), "MM")
                self.assertAlmostEqual(
                    result["minimumObservedFeatureMm"],
                    0.2 * np.cos(np.pi / sections),
                    places=10,
                )

    def test_no_supported_cap_is_not_absence(self):
        for mesh in (
            trimesh.creation.box(),
            trimesh.creation.icosphere(subdivisions=1),
            trimesh.creation.cone(radius=0.1, height=1, sections=12),
        ):
            with self.subTest(mesh=mesh):
                result = inspect_feature_geometry(mesh, "MM")
                self.assertIsNone(result["minimumAttachedFeatureMm"])
                self.assertEqual(result["attachedObservationCount"], 0)
                self.assertEqual(
                    result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
                )

    def test_elliptical_cap_is_not_a_circular_diameter(self):
        mesh = pin(0.3)
        mesh.apply_scale([1, 2, 1])
        result = inspect_feature_geometry(mesh, "MM")
        self.assertIsNone(result["minimumAttachedFeatureMm"])
        self.assertTrue(
            all(row["diameterMm"] is None for row in result["observations"])
        )

    def test_open_and_reversed_mesh_fail(self):
        broken = pin(0.3)
        broken.update_faces(np.arange(len(broken.faces) - 1))
        inverted = pin(0.3)
        inverted.invert()
        for mesh in (broken, inverted):
            result = inspect_feature_geometry(mesh, "MM")
            self.assertEqual(result["observationState"], "FAILED")
            self.assertEqual(result["reasonCode"], "FEATURE_INVALID_MESH")
            self.assertIsNone(result["minimumObservedFeatureMm"])

    def test_face_cap_is_the_common_parser_limit(self):
        # 240: no feature-only 20,000-face cap; 100 MiB binary STL (2,097,150 faces) applies
        self.assertEqual(FeatureSettings().max_triangles, Limits().max_triangles)
        self.assertEqual(Limits().max_triangles, 2_097_150)

    def test_face_cap_boundary_is_inclusive(self):
        faces = len(pin(0.3).faces)
        at_cap = inspect_feature_geometry(
            pin(0.3), "MM", FeatureSettings(max_triangles=faces)
        )
        self.assertNotEqual(at_cap["reasonCode"], "FEATURE_TRIANGLE_LIMIT_EXCEEDED")
        over = inspect_feature_geometry(
            pin(0.3), "MM", FeatureSettings(max_triangles=faces - 1)
        )
        self.assertEqual(over["reasonCode"], "FEATURE_TRIANGLE_LIMIT_EXCEEDED")

    def test_meshes_over_the_old_cap_are_observed_like_small_ones(self):
        small = pin(0.3)
        large = small
        while len(large.faces) <= 20_000:
            large = large.subdivide()
        expected = inspect_feature_geometry(small, "MM")
        result = inspect_feature_geometry(large, "MM")
        self.assertEqual(result["observationState"], expected["observationState"])
        self.assertEqual(result["reasonCode"], expected["reasonCode"])
        self.assertAlmostEqual(
            result["minimumObservedFeatureMm"], expected["minimumObservedFeatureMm"]
        )

    def test_triangle_limit_and_timeout_never_leave_values(self):
        result = inspect_feature_geometry(
            pin(0.3), "MM", FeatureSettings(max_triangles=1)
        )
        self.assertEqual(result["reasonCode"], "FEATURE_TRIANGLE_LIMIT_EXCEEDED")
        with patch(
            "mesh_measurement.feature_analysis.observe_caps",
            side_effect=MeasurementError("FEATURE_TIMEOUT"),
        ):
            result = inspect_feature_geometry(pin(0.3), "MM")
        self.assertEqual(result["reasonCode"], "FEATURE_TIMEOUT")
        self.assertEqual(result["observations"], [])
        self.assertIsNone(result["minimumObservedFeatureMm"])

    def test_computation_error_is_failed(self):
        with patch(
            "mesh_measurement.feature_analysis.observe_caps", side_effect=RuntimeError
        ):
            result = inspect_feature_geometry(pin(0.3), "MM")
        self.assertEqual(result["reasonCode"], "FEATURE_COMPUTATION_FAILED")
        self.assertEqual(result["measurementStatus"]["minFeatureMm"]["state"], "FAILED")

    def test_file_preservation_and_unit_conversion(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "pin.stl"
            pin(0.3 / 25.4).export(path)
            before = hashlib.sha256(path.read_bytes()).hexdigest()
            result = inspect_feature_file(path, "INCH")
            self.assertAlmostEqual(
                result["minimumObservedFeatureMm"], 0.3 * np.cos(np.pi / 12), places=6
            )
            self.assertEqual(result["sourceSha256"], before)
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), before)

    def test_in_memory_input_preserved(self):
        mesh = pin(0.3)
        vertices, faces = mesh.vertices.copy(), mesh.faces.copy()
        inspect_feature_geometry(mesh, "MM")
        np.testing.assert_array_equal(vertices, mesh.vertices)
        np.testing.assert_array_equal(faces, mesh.faces)

    def test_settings_validate_and_hash_changes(self):
        for kwargs in (
            {"max_triangles": True},
            {"max_triangles": Limits().max_triangles + 1},
            {"normal_tolerance": float("nan")},
            {"max_cap_vertices": 3},
            {"max_cap_vertices": 257},
            {"normal_tolerance": 0.1},
            {"timeout_seconds": 0},
            {"angular_tolerance_radians": 0.5},
        ):
            with self.assertRaises(ValueError):
                FeatureSettings(**kwargs)
        self.assertNotEqual(
            feature_settings_hash(FeatureSettings()),
            feature_settings_hash(FeatureSettings(max_triangles=10_000)),
        )


if __name__ == "__main__":
    unittest.main()
