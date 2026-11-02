"""No automatic PASS from a restricted, unapproved absence profile."""

import unittest
from unittest.mock import patch

import trimesh

from feature_fixtures import attached_rectangle
from mesh_measurement.feature_analysis import inspect_feature_geometry


class FeatureAbsenceTests(unittest.TestCase):
    def test_late_failure_discards_partial_candidates(self):
        with patch(
            "mesh_measurement.feature_analysis.box_absence_candidate",
            side_effect=RuntimeError,
        ):
            result = inspect_feature_geometry(trimesh.creation.box(), "MM")
        self.assertEqual(result["observationState"], "FAILED")
        self.assertEqual(result["observations"], [])
        self.assertIsNone(result["minimumObservedFeatureMm"])
        self.assertIsNone(result["absenceProfileCandidate"])

    def test_exact_box_has_a_proof_candidate_but_not_approved_absence(self):
        for size in ([1, 2, 3], [0.1, 2, 3]):
            result = inspect_feature_geometry(trimesh.creation.box(extents=size), "MM")
            candidate = result["absenceProfileCandidate"]
            self.assertEqual(candidate["state"], "CANDIDATE_NOT_APPROVED")
            self.assertEqual(candidate["proof"]["planarRectangularFaceCount"], 6)
            self.assertFalse(candidate["productionApproved"])
            self.assertEqual(
                result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
            )
            self.assertIsNone(result["minFeatureMm"])
            self.assertFalse(result["quoteReady"])

    def test_rotation_refinement_preserve_profile(self):
        mesh = trimesh.creation.box(extents=[1, 2, 3])
        mesh.apply_transform(trimesh.transformations.rotation_matrix(0.57, [1, 2, 3]))
        mesh.apply_translation([4, 5, 6])
        for target in (mesh, mesh.subdivide()):
            self.assertIsNotNone(
                inspect_feature_geometry(target, "MM")["absenceProfileCandidate"]
            )

    def test_rib_sphere_cylinder_and_sheared_box_are_not_absence_candidates(self):
        sheared = trimesh.creation.box(extents=[1, 2, 3])
        sheared.vertices[:, 0] += sheared.vertices[:, 2] * 0.2
        for mesh in (
            attached_rectangle(),
            trimesh.creation.icosphere(subdivisions=1),
            trimesh.creation.cylinder(radius=1, height=2, sections=12),
            sheared,
        ):
            self.assertIsNone(
                inspect_feature_geometry(mesh, "MM")["absenceProfileCandidate"]
            )

    def test_damaged_mesh_never_produces_absence_proof(self):
        mesh = trimesh.creation.box()
        mesh.update_faces(list(range(11)))
        result = inspect_feature_geometry(mesh, "MM")
        self.assertEqual(result["observationState"], "FAILED")
        self.assertIsNone(result["absenceProfileCandidate"])


if __name__ == "__main__":
    unittest.main()
