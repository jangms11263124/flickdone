"""Previously untested complex shapes and partial-measurement failure modes."""

import json
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.feature_analysis import (
    inspect_feature_geometry,
    inspect_feature_file,
)
from mesh_measurement.feature_settings import FeatureSettings
from tools.feature_adversarial_cases import star_gear, curved_boss, compound_prisms


class FeatureAdversarialTests(unittest.TestCase):
    def test_unfinished_intersection_check_is_not_reported_as_mesh_damage(self):
        mesh = trimesh.creation.cylinder(radius=1, height=2, sections=2200)
        result = inspect_feature_geometry(mesh, "MM")
        self.assertTrue(result["diagnostics"]["isWatertight"])
        self.assertIsNone(result["diagnostics"]["hasSelfIntersection"])
        self.assertEqual(
            result["diagnostics"]["selfIntersectionCheck"]["reasonCode"],
            "INTERSECTION_VERTEX_DEGREE_LIMIT",
        )
        self.assertEqual(result["observationState"], "NOT_RUN")
        self.assertEqual(result["reasonCode"], "FEATURE_DIAGNOSTICS_INCOMPLETE")
        self.assert_incomplete(result)

    def test_real_soft_deadline_and_face_limit_clear_results(self):
        mesh = compound_prisms()
        with patch(
            "mesh_measurement.feature_caps.time",
            SimpleNamespace(monotonic=lambda: float("inf")),
        ):
            result = inspect_feature_geometry(mesh, "MM")
        self.assertEqual(result["reasonCode"], "FEATURE_TIMEOUT")
        self.assertEqual(result["observations"], [])
        self.assert_incomplete(result)
        for settings, reason in (
            (FeatureSettings(max_triangles=1), "FEATURE_TRIANGLE_LIMIT_EXCEEDED"),
        ):
            result = inspect_feature_geometry(mesh, "MM", settings)
            self.assertEqual(result["reasonCode"], reason)
            self.assertEqual(result["observations"], [])
            self.assert_incomplete(result)

    def assert_incomplete(self, result):
        self.assertIsNone(result["minFeatureMm"])
        self.assertFalse(result["quoteReady"])
        self.assertFalse(result["globalFeatureCoverageVerified"])
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
        )
        self.assertIsNone(result["absenceProfileCandidate"])
        json.dumps(result, allow_nan=False)

    def test_concave_gears_are_not_invented_feature_dimensions(self):
        for teeth in (8, 12, 24):
            result = inspect_feature_geometry(star_gear(teeth), "MM")
            self.assertNotEqual(result["observationState"], "FAILED")
            self.assertIsNone(result["minimumAttachedFeatureMm"])
            self.assert_incomplete(result)

    def test_curved_roots_and_tips_remain_unsupported(self):
        for kind in ("dome", "filleted", "cone"):
            with self.subTest(kind=kind):
                result = inspect_feature_geometry(curved_boss(kind), "MM")
                self.assertNotEqual(result["observationState"], "FAILED")
                self.assertIsNone(result["minimumAttachedFeatureMm"])
                self.assert_incomplete(result)

    def test_two_different_prisms_choose_the_smaller(self):
        result = inspect_feature_geometry(compound_prisms(), "MM")
        self.assertEqual(result["attachedObservationCount"], 2)
        self.assertAlmostEqual(result["minimumAttachedFeatureMm"], 0.1, places=9)
        self.assert_incomplete(result)

    def test_partial_supported_large_prism_does_not_hide_unsupported_small_tip(self):
        result = inspect_feature_geometry(compound_prisms(taper_right=True), "MM")
        self.assertEqual(result["attachedObservationCount"], 1)
        self.assertAlmostEqual(result["minimumAttachedFeatureMm"], 0.6, places=9)
        self.assert_incomplete(result)

    def test_compound_rigid_transform_and_refinement(self):
        mesh = compound_prisms()
        mesh.apply_transform(trimesh.transformations.rotation_matrix(1.13, [2, -1, 3]))
        mesh.apply_translation([16, -7, 9])
        for target in (mesh, mesh.subdivide()):
            result = inspect_feature_geometry(target, "MM")
            self.assertEqual(result["attachedObservationCount"], 2)
            self.assertAlmostEqual(result["minimumAttachedFeatureMm"], 0.1, places=8)
            self.assert_incomplete(result)

    def test_stl_obj_and_inch_compound_inputs(self):
        with tempfile.TemporaryDirectory() as directory:
            for unit in ("MM", "INCH"):
                mesh = compound_prisms()
                if unit == "INCH":
                    mesh.apply_scale(1 / 25.4)
                for extension in ("stl", "obj"):
                    path = Path(directory) / f"source-{unit}.{extension}"
                    mesh.export(path)
                    result = inspect_feature_file(path, unit)
                    self.assertEqual(result["attachedObservationCount"], 2)
                    self.assertAlmostEqual(
                        result["minimumAttachedFeatureMm"], 0.1, delta=1e-5
                    )
                    self.assert_incomplete(result)

    def test_torus_does_not_become_confirmed_absence(self):
        mesh = trimesh.creation.torus(
            major_radius=2, minor_radius=0.2, major_sections=32, minor_sections=16
        )
        result = inspect_feature_geometry(mesh, "MM")
        self.assertNotEqual(result["observationState"], "FAILED")
        self.assertIsNone(result["minimumAttachedFeatureMm"])
        self.assert_incomplete(result)

    def test_small_coordinate_noise_does_not_produce_pass(self):
        mesh = compound_prisms()
        noise = np.random.default_rng(110).normal(0, 1e-7, mesh.vertices.shape)
        mesh.vertices += noise
        result = inspect_feature_geometry(mesh, "MM")
        self.assertIsNone(result["minFeatureMm"])
        self.assertFalse(result["quoteReady"])
        self.assertIsNone(result["absenceProfileCandidate"])
        if result["minimumAttachedFeatureMm"] is not None:
            self.assertAlmostEqual(result["minimumAttachedFeatureMm"], 0.1, delta=1e-4)
        json.dumps(result, allow_nan=False)


if __name__ == "__main__":
    unittest.main()
