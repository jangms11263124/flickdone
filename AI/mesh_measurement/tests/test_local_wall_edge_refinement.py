"""215: a hit within float32 precision of a triangle edge, or an unexplained hit on a
never-accepted probe, must not fail the whole local wall probe."""

import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement import wall_rays
from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.local_wall import face_probes
from mesh_measurement.wall_settings import WallMeasurementError, WallSettings
from tools.opposing_wall_fixtures import attached_tetrahedral_tip


def _lone_triangle():
    # Normal +z; a ray going up exits through it. Nothing lies beyond its y=0 edge.
    return trimesh.Trimesh(
        vertices=[[0, 0, 0], [10, 0, 0], [0, 10, 0]], faces=[[0, 1, 2]], process=False
    )


def _refine(mesh, outside_mm, tolerance):
    points = np.array([[2.0, -outside_mm, -5.0]])
    directions = np.array([[0.0, 0.0, 1.0]])
    return wall_rays._refine_hits(mesh, points, directions, np.array([0]), tolerance)


class EdgeToleranceTests(unittest.TestCase):
    def test_tolerance_is_two_float32_steps_at_the_largest_coordinate(self):
        mesh = _lone_triangle()
        self.assertEqual(
            wall_rays.edge_tolerance_mm(mesh), 2 * float(np.spacing(np.float32(10)))
        )
        self.assertLess(wall_rays.edge_tolerance_mm(mesh), 0.001 / 100)

    def test_float32_scale_miss_resolves_to_the_same_face(self):
        # Thingi10K: hits 3e-7 to 6e-7 mm outside with no face beyond the edge
        mesh = _lone_triangle()
        tolerance = wall_rays.edge_tolerance_mm(mesh)
        values, unresolved = _refine(mesh, 3e-7, 0.0)
        self.assertTrue(unresolved[0])  # wall-0.4.2 raised here
        values, unresolved = _refine(mesh, 3e-7, tolerance)
        self.assertFalse(unresolved[0])
        self.assertAlmostEqual(values[0], 5.0, places=12)

    def test_a_real_miss_stays_unresolved(self):
        mesh = _lone_triangle()
        values, unresolved = _refine(mesh, 1e-4, wall_rays.edge_tolerance_mm(mesh))
        self.assertTrue(unresolved[0])

    def test_a_back_facing_face_is_never_accepted_by_the_tolerance(self):
        mesh = _lone_triangle()
        points = np.array([[2.0, 2.0, 5.0]])
        directions = np.array([[0.0, 0.0, -1.0]])  # enters through the front
        _, unresolved = wall_rays._refine_hits(
            mesh, points, directions, np.array([0]), 1.0
        )
        self.assertTrue(unresolved[0])


def _unexplained(which):
    """Mark one probe as unexplained by any face, as a float32 BVH pick can be."""
    real = wall_rays._refine_hits

    def refine(mesh, points, directions, hit_ids, edge_tolerance=0.0):
        values, unresolved = real(mesh, points, directions, hit_ids, edge_tolerance)
        dots = np.einsum("ij,ij->i", -directions, mesh.face_normals[hit_ids])
        opposing = dots <= WallSettings().local_normal_dot_max
        chosen = np.flatnonzero(opposing if which == "accepted" else ~opposing)
        unresolved = unresolved.copy()
        unresolved[chosen[:1]] = True
        return values, unresolved

    return patch.object(wall_rays, "_refine_hits", side_effect=refine)


class UnresolvedProbeTests(unittest.TestCase):
    def test_unexplained_excluded_probe_is_counted_not_fatal(self):
        mesh = attached_tetrahedral_tip()
        baseline = inspect_wall_geometry(mesh, "MM")["localWallInspection"]
        with _unexplained("excluded"):
            local = inspect_wall_geometry(mesh, "MM")["localWallInspection"]
        self.assertEqual(local["state"], "PROBED")
        self.assertEqual(local["excludedRefinementUnresolvedCount"], 1)
        self.assertEqual(local["minimumObservedMm"], baseline["minimumObservedMm"])
        self.assertEqual(local["witness"], baseline["witness"])

    def test_unexplained_accepted_probe_still_fails_without_a_value(self):
        with _unexplained("accepted"):
            result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        local = result["localWallInspection"]
        self.assertEqual(local["state"], "FAILED")
        self.assertEqual(local["reasonCode"], "RAY_REFINEMENT_OUTSIDE_TRIANGLE")
        self.assertIsNone(local["minimumObservedMm"])

    def test_other_callers_keep_the_all_probe_check(self):
        # Sampled P01 and the other callers do not defer: any unexplained hit fails.
        mesh = attached_tetrahedral_tip()
        points, normals, ids = face_probes(mesh)
        with (
            _unexplained("excluded"),
            self.assertRaises(WallMeasurementError) as failure,
        ):
            wall_rays.ray_thickness(mesh, points, normals, ids, WallSettings())
        self.assertEqual(str(failure.exception), "RAY_REFINEMENT_OUTSIDE_TRIANGLE")

    def test_excluded_observation_records_where_its_value_came_from(self):
        local = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")[
            "localWallInspection"
        ]
        self.assertEqual(local["excludedObservation"]["refinement"], "MATCHED")
        self.assertEqual(local["excludedRefinementUnresolvedCount"], 0)


if __name__ == "__main__":
    unittest.main()
