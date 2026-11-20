"""211: a grazing, never-accepted ray must not fail the whole local wall probe."""

import unittest
from unittest.mock import patch

import numpy as np

from mesh_measurement import local_wall, wall_rays
from mesh_measurement.local_wall import face_probes
from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_settings import WallMeasurementError, WallSettings
from tools.opposing_wall_fixtures import attached_tetrahedral_tip
from tools.wall_probes import stepped_slab

# Larger than numeric_error (16 float32 eps x size, ~1e-5 mm here) but far below any
# reported precision. Only the float32 BVH distance moves, as with a grazing ray; the
# float64 refinement and the hit evidence stay exact.
SHIFT_MM = 0.0005


class _Array:
    def __init__(self, values):
        self.values = values

    def numpy(self):
        return self.values


class _ShiftedScene:
    """Open3D scene whose float32 distances disagree on chosen rays only."""

    def __init__(self, prepared, which):
        self.real, self.mesh, self.scale = prepared.scene, prepared.mesh, prepared.scale
        self.which = which

    def compute_occupancy(self, *args, **kwargs):
        return self.real.compute_occupancy(*args, **kwargs)

    def compute_closest_points(self, *args, **kwargs):
        # the pin split's centreline climb (wall-0.5.3) asks for closest points
        return self.real.compute_closest_points(*args, **kwargs)

    def cast_rays(self, rays, **kwargs):
        hits = self.real.cast_rays(rays, **kwargs)
        distances = hits["t_hit"].numpy().copy()
        ids = hits["primitive_ids"].numpy()
        directions = rays.numpy()[:, 3:6].astype(np.float64)
        valid = (ids >= 0) & (ids < len(self.mesh.faces))
        dots = np.ones(len(ids))
        dots[valid] = np.einsum(
            "ij,ij->i", -directions[valid], self.mesh.face_normals[ids[valid]]
        )
        opposing = dots <= WallSettings().local_normal_dot_max
        chosen = ~opposing & valid
        if self.which == "accepted":
            chosen = np.zeros(len(ids), bool)
            chosen[np.flatnonzero(opposing)[:1]] = True
        distances[chosen] += SHIFT_MM / self.scale
        return {"t_hit": _Array(distances), "primitive_ids": _Array(ids)}


def _shifted(mesh, which):
    prepared = wall_rays.WallRayScene(mesh, WallSettings())
    prepared.scene = _ShiftedScene(prepared, which)
    return prepared


def _shift(which):
    real = local_wall.WallRayScene

    def factory(mesh, settings):
        prepared = real(mesh, settings)
        prepared.scene = _ShiftedScene(prepared, which)
        return prepared

    return patch.object(local_wall, "WallRayScene", side_effect=factory)


class GrazingRayTests(unittest.TestCase):
    def test_mismatch_only_on_excluded_probes_keeps_local_measurement(self):
        mesh = attached_tetrahedral_tip()
        baseline = inspect_wall_geometry(mesh, "MM")["localWallInspection"]
        with _shift("excluded"):
            local = inspect_wall_geometry(mesh, "MM")["localWallInspection"]
        self.assertEqual(local["state"], "PROBED")
        self.assertIsNone(local["reasonCode"])
        self.assertGreater(local["excludedRefinementMismatchCount"], 0)
        self.assertLessEqual(
            local["excludedRefinementMismatchCount"], local["excludedProbeCount"]
        )
        # The accepted minimum and its witness are untouched by excluded probes.
        self.assertEqual(local["minimumObservedMm"], baseline["minimumObservedMm"])
        self.assertEqual(local["witness"], baseline["witness"])
        # Excluded probes stay conservative candidates instead of being dropped.
        self.assertIsNotNone(local["excludedObservation"])
        self.assertAlmostEqual(
            local["excludedObservation"]["minimumMm"],
            baseline["excludedObservation"]["minimumMm"],
            delta=2 * SHIFT_MM,
        )

    def test_mismatch_on_an_accepted_probe_still_fails_without_a_value(self):
        with _shift("accepted"):
            result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        local = result["localWallInspection"]
        self.assertEqual(local["state"], "FAILED")
        self.assertEqual(local["reasonCode"], "RAY_REFINEMENT_MISMATCH")
        self.assertIsNone(local["minimumObservedMm"])
        self.assertIsNone(local["witness"])

    def test_clean_meshes_report_zero_excluded_mismatches(self):
        local = inspect_wall_geometry(stepped_slab(0.01), "MM")["localWallInspection"]
        self.assertEqual(local["state"], "PROBED")
        self.assertEqual(local["excludedRefinementMismatchCount"], 0)

    def test_other_callers_keep_the_all_probe_check(self):
        mesh = attached_tetrahedral_tip()
        points, normals, ids = face_probes(mesh)
        with self.assertRaises(WallMeasurementError) as failure:
            wall_rays.ray_thickness(
                mesh,
                points,
                normals,
                ids,
                WallSettings(),
                ray_scene=_shifted(mesh, "excluded"),
            )
        self.assertEqual(str(failure.exception), "RAY_REFINEMENT_MISMATCH")

    def test_deferred_check_requires_the_evidence_it_returns(self):
        mesh = stepped_slab(0.01)
        points, normals, ids = face_probes(mesh)
        with self.assertRaises(WallMeasurementError) as failure:
            wall_rays.ray_thickness(
                mesh, points, normals, ids, WallSettings(), defer_refinement_check=True
            )
        self.assertEqual(str(failure.exception), "WALL_REFINEMENT_EVIDENCE_REQUIRED")


if __name__ == "__main__":
    unittest.main()
