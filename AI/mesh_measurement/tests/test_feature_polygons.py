"""Non-circular thickness and attachment evidence, including rejection cases."""

import unittest

import numpy as np
import trimesh

from feature_fixtures import attached_rectangle
from mesh_measurement.feature_analysis import inspect_feature_geometry


class FeaturePolygonTests(unittest.TestCase):
    def test_square_pin_and_long_rib(self):
        for width, length in ((0.2, 0.2), (0.299, 2), (0.3, 2), (0.301, 2), (0.6, 4)):
            with self.subTest(width=width, length=length):
                result = inspect_feature_geometry(
                    attached_rectangle(width, length), "MM"
                )
                self.assertEqual(result["attachedObservationCount"], 1)
                self.assertAlmostEqual(
                    result["minimumAttachedFeatureMm"], width, places=10
                )
                row = next(
                    r
                    for r in result["observations"]
                    if r["attachment"]["state"] == "ATTACHED_PRISM"
                )
                self.assertEqual(
                    row["measurementDefinition"], "CONVEX_MIN_CALIPER_WIDTH"
                )
                self.assertIsNone(row["diameterMm"])
                self.assertAlmostEqual(row["attachment"]["heightMm"], 1.5)
                self.assertTrue(row["attachment"]["rootFaceIds"])

    def test_rotated_and_refined_rib(self):
        mesh = attached_rectangle(0.2, 2)
        mesh.apply_transform(trimesh.transformations.rotation_matrix(0.81, [1, 2, 3]))
        mesh.apply_translation([11, -6, 3])
        for target in (mesh, mesh.subdivide(), mesh.subdivide().subdivide()):
            result = inspect_feature_geometry(target, "MM")
            self.assertEqual(result["attachedObservationCount"], 1)
            self.assertAlmostEqual(result["minimumAttachedFeatureMm"], 0.2, places=9)

    def test_isolated_bodies_are_not_attached_protrusions(self):
        for mesh in (
            trimesh.creation.box(extents=[0.2, 2, 3]),
            trimesh.creation.cylinder(radius=0.1, height=2, sections=12),
        ):
            result = inspect_feature_geometry(mesh, "MM")
            self.assertTrue(result["observations"])
            self.assertEqual(result["attachedObservationCount"], 0)
            self.assertIsNone(result["minimumAttachedFeatureMm"])
            self.assertIsNone(result["minFeatureMm"])

    def test_tapered_protrusion_is_not_constant_section(self):
        mesh = attached_rectangle(0.2, 2)
        mesh.vertices[12:16, :2] *= 0.5
        result = inspect_feature_geometry(mesh, "MM")
        self.assertEqual(result["attachedObservationCount"], 0)
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
        )

    def test_minimum_width_not_diagonal_or_mesh_bbox(self):
        mesh = attached_rectangle(0.2, 2)
        mesh.apply_transform(
            trimesh.transformations.rotation_matrix(np.pi / 4, [0, 0, 1])
        )
        result = inspect_feature_geometry(mesh, "MM")
        self.assertGreater(min(mesh.extents), 2)
        self.assertAlmostEqual(result["minimumAttachedFeatureMm"], 0.2, places=10)

    def test_input_and_aggregate_completion_remain_safe(self):
        mesh = attached_rectangle()
        vertices = mesh.vertices.copy()
        result = inspect_feature_geometry(mesh, "MM")
        np.testing.assert_array_equal(mesh.vertices, vertices)
        self.assertFalse(result["quoteReady"])
        self.assertFalse(result["globalFeatureCoverageVerified"])
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
        )


if __name__ == "__main__":
    unittest.main()
