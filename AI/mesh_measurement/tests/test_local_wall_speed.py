"""482: local wall hit refinement reads the triangle and normal arrays once per mesh.

Reading `mesh.triangles` or `mesh.face_normals` makes trimesh hash the whole mesh to
check its cache. The per-probe loops in `wall_rays._refine_hits` and
`recover_hit_evidence` used to read them for every probe whose float32 face was not
confirmed, so the time grew with such probes x faces (a 65 degree frustum at 0.25 mm
edges: 94 s, about 5 s after the change). The values are the same either way, so these
tests pin where the arrays are read from, not only the values.
"""

import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement import wall_rays
from mesh_measurement.local_wall import face_probes
from mesh_measurement.wall_hit_evidence import recover_hit_evidence
from mesh_measurement.wall_rays import HitFaceArrays
from mesh_measurement.wall_settings import WallSettings

PROBES = 100


def _plate():
    """A 20 x 20 x 2 mm plate (z from -1 to 1) with 768 small faces."""
    plate = trimesh.creation.box((20, 20, 2))
    for _ in range(3):
        plate = plate.subdivide()
    return plate


def _probes_with_wrong_faces(mesh):
    """Rays from z = 0 straight up into top faces, each given the hit face of an
    edge neighbor instead of its own face. Every probe then fails the first check and
    `_refine_hits` must search the vertex neighbors (the loop that used to re-hash)."""
    normals = np.asarray(mesh.face_normals)
    top = set(np.flatnonzero(normals[:, 2] > 0.99).tolist())
    bottom = int(np.flatnonzero(normals[:, 2] < -0.99)[0])
    pairs = [(a, b) for a, b in mesh.face_adjacency.tolist() if a in top and b in top]
    faces = np.array([a for a, _ in pairs[:PROBES]])
    wrong = np.array([b for _, b in pairs[:PROBES]])
    points = np.asarray(mesh.triangles_center)[faces].copy()
    points[:, 2] = 0.0
    directions = np.tile([0.0, 0.0, 1.0], (len(faces), 1))
    return points, directions, wrong, np.full(len(faces), bottom)


def _count_cache_checks(mesh, call):
    mesh.face_normals  # build the cache once outside the measured call
    with patch.object(
        trimesh.caching.Cache, "verify", wraps=mesh._cache.verify
    ) as verify:
        result = call()
    return result, verify.call_count


class RefineLoopTests(unittest.TestCase):
    def setUp(self):
        self.mesh = _plate()
        self.points, self.directions, self.wrong, self.sources = (
            _probes_with_wrong_faces(self.mesh)
        )
        self.assertEqual(len(self.wrong), PROBES)

    def test_unconfirmed_probes_do_not_rehash_the_mesh(self):
        arrays = HitFaceArrays(self.mesh)
        (values, unresolved), checks = _count_cache_checks(
            self.mesh,
            lambda: wall_rays._refine_hits(
                self.mesh, self.points, self.directions, self.wrong, face_arrays=arrays
            ),
        )
        self.assertFalse(unresolved.any())
        np.testing.assert_allclose(values, 1.0)  # z = 0 to the top face at z = 1
        # Reading the mesh per probe made about 2 checks per probe (200 here).
        self.assertLess(checks, 10)

    def test_evidence_recovery_does_not_rehash_the_mesh(self):
        arrays = HitFaceArrays(self.mesh)
        values, _ = wall_rays._refine_hits(
            self.mesh, self.points, self.directions, self.wrong, face_arrays=arrays
        )
        evidence, checks = _count_cache_checks(
            self.mesh,
            lambda: recover_hit_evidence(
                self.mesh,
                self.points,
                self.directions,
                self.sources,
                self.wrong,
                values,
                wall_rays._candidate_distances,
                face_arrays=arrays,
            ),
        )
        self.assertEqual(len(evidence["refinedHitCandidates"]), PROBES)
        np.testing.assert_allclose(evidence["normalDotMax"], -1.0)  # bottom vs top
        self.assertLess(checks, 10)

    def test_the_arrays_never_change_a_value(self):
        with_arrays = wall_rays._refine_hits(
            self.mesh,
            self.points,
            self.directions,
            self.wrong,
            face_arrays=HitFaceArrays(self.mesh),
        )
        without = wall_rays._refine_hits(
            self.mesh, self.points, self.directions, self.wrong
        )
        for got, expected in zip(with_arrays, without):
            np.testing.assert_array_equal(got, expected)


class SceneArraysTests(unittest.TestCase):
    def test_ray_thickness_hands_the_scene_arrays_to_every_distance_check(self):
        mesh = _plate()
        points, normals, ids = face_probes(mesh)
        seen = []
        real = wall_rays._candidate_distances

        def recording(faces, *args, **kwargs):
            seen.append(type(faces))
            return real(faces, *args, **kwargs)

        with patch.object(wall_rays, "_candidate_distances", recording):
            wall_rays.ray_thickness(
                mesh, points, normals, ids, WallSettings(), evidence_out={}
            )
        self.assertGreaterEqual(len(seen), 2)  # refinement and evidence recovery
        self.assertEqual(set(seen), {HitFaceArrays})

    def test_the_arrays_are_read_only_views_of_the_mesh(self):
        mesh = _plate()
        arrays = HitFaceArrays(mesh)
        np.testing.assert_array_equal(arrays.triangles, mesh.triangles)
        np.testing.assert_array_equal(arrays.face_normals, mesh.face_normals)
        with self.assertRaises(ValueError):
            arrays.triangles[0, 0, 0] = 1.0
        with self.assertRaises(ValueError):
            arrays.face_normals[0, 0] = 1.0


if __name__ == "__main__":
    unittest.main()
