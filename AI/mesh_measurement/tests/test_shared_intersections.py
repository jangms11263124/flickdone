from dataclasses import replace
from itertools import permutations, product
import unittest

import numpy as np
import trimesh

from mesh_measurement.exact_intersections import shared_intersection_exact
from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.mesh_diagnostics import geometry_backend
from mesh_measurement.spatial_intersections import check_spatial_intersection
from mesh_measurement.shared_filters import edge_separated, vertex_separated
from shared_contact_oracle import oracle


class SharedIntersectionTests(unittest.TestCase):
    def test_normal_shared_contact_and_abnormal_overlap(self):
        vertices = np.array(
            [
                [0, 0, 0],
                [2, 0, 0],
                [0, 2, 0],
                [-1, 0, 0],
                [0, -1, 0],
                [0.5, 0.5, -1],
                [0.5, 0.5, 1],
                [0, 1, 0],
                [0, 1, 1],
                [1, 0, 0],
            ],
            dtype=float,
        )
        first = [0, 1, 2]
        cases = [
            ([0, 3, 4], False),
            ([0, 5, 6], True),
            ([0, 1, 4], False),
            ([0, 1, 7], True),
            ([0, 1, 8], False),
            ([0, 9, 4], True),
            ([0, 1, 2], True),
        ]
        for other, expected in cases:
            for a, b in product(permutations(first), permutations(other)):
                with self.subTest(a=a, b=b):
                    self.assertEqual(
                        shared_intersection_exact(
                            vertices[list(a)], vertices[list(b)], a, b
                        ),
                        expected,
                    )
                    self.assertEqual(
                        oracle(vertices[list(a)], vertices[list(b)], a, b), expected
                    )

    def test_closed_manifold_with_shared_vertex_internal_crossing(self):
        vertices = [
            [-5, 4, 5],
            [3, -5, 3],
            [5, 3, 2],
            [-5, 0, 3],
            [-3, 2, 3],
            [4, -4, 3],
        ]
        faces = [
            [4, 0, 1],
            [4, 1, 2],
            [4, 2, 3],
            [4, 3, 0],
            [5, 1, 0],
            [5, 2, 1],
            [5, 3, 2],
            [5, 0, 3],
        ]
        mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
        before = mesh.vertices.copy(), mesh.faces.copy()
        result = inspect_geometry(mesh, "MM")
        self.assertTrue(result["isWatertight"])
        self.assertTrue(result["isManifold"])
        self.assertTrue(result["hasSelfIntersection"])
        self.assertEqual(result["repairStatus"], "FAILED")
        self.assertFalse(result["quoteReady"])
        i, j = result["originalDiagnostics"]["selfIntersectionCheck"][
            "intersectionPair"
        ]
        self.assertTrue(
            oracle(mesh.triangles[i], mesh.triangles[j], mesh.faces[i], mesh.faces[j])
        )
        np.testing.assert_array_equal(mesh.vertices, before[0])
        np.testing.assert_array_equal(mesh.faces, before[1])

    def test_exact_predicate_and_certificates_match_independent_fraction_oracle(self):
        rng = np.random.default_rng(170)
        checked = 0
        for shared_count in (1, 2):
            ids_a = [0, 1, 2]
            ids_b = [0, 3, 4] if shared_count == 1 else [0, 1, 3]
            for trial in range(300):
                vertices = rng.integers(-10, 11, size=(5, 3)).astype(float)
                if trial % 3 == 0:
                    vertices[:, 2] = 0
                if trial % 5 == 0:
                    vertices = (vertices + [10, -20, 30]) * 2**-30
                a, b = vertices[ids_a], vertices[ids_b]
                if (
                    np.linalg.norm(np.cross(a[1] - a[0], a[2] - a[0])) == 0
                    or np.linalg.norm(np.cross(b[1] - b[0], b[2] - b[0])) == 0
                ):
                    continue
                expected = oracle(a, b, ids_a, ids_b)
                self.assertEqual(
                    shared_intersection_exact(a, b, ids_a, ids_b), expected
                )
                if shared_count == 1:
                    safe = vertex_separated(
                        vertices, np.array([0]), np.array([[1, 2]]), np.array([[3, 4]])
                    )[0]
                else:
                    safe = edge_separated(
                        vertices, np.array([[0, 1]]), np.array([2]), np.array([3])
                    )[0]
                if safe:
                    self.assertFalse(expected)
                checked += 1
        self.assertGreater(checked, 500)

    def test_shared_resource_budgets_are_unknown_not_false(self):
        mesh = trimesh.creation.icosphere(subdivisions=1)
        for settings, reason in (
            (
                replace(InspectionSettings(), intersection_max_shared_pairs=1),
                "INTERSECTION_SHARED_PAIR_LIMIT",
            ),
            (
                replace(InspectionSettings(), intersection_max_vertex_degree=2),
                "INTERSECTION_VERTEX_DEGREE_LIMIT",
            ),
        ):
            value, record = check_spatial_intersection(
                mesh.vertices, mesh.faces, geometry_backend(), settings
            )
            self.assertIsNone(value)
            self.assertEqual(record["reasonCode"], reason)
            self.assertFalse(record["negativeSearchComplete"])

    def test_shared_crossing_between_separate_bvh_leaves(self):
        vertices = np.array(
            [[0, 0, 0], [2, 0, 0], [0, 2, 0], [0.5, 0.5, -1], [0.5, 0.5, 1]]
        )
        faces = np.array([[0, 1, 2], [0, 3, 4]])
        value, record = check_spatial_intersection(
            vertices,
            faces,
            geometry_backend(),
            replace(InspectionSettings(), intersection_leaf_size=1),
        )
        self.assertTrue(value)
        self.assertFalse(record["sharedVertexPairsExcluded"])

    def test_tiny_and_nearly_coplanar_shared_edge_is_not_falsely_rejected(self):
        for exponent, height, expected in product(
            (0, -30, -500, -900), (0.0, 2**-45), (False, True)
        ):
            vertices = np.array(
                [
                    [0.0, 0.0, 0.0],
                    [2.0, 0.0, 0.0],
                    [0.0, 2.0, 0.0],
                    [0.0, 1.0 if expected else -1.0, height],
                ]
            )
            vertices = np.ldexp(vertices, exponent)
            a, b = [0, 1, 2], [0, 1, 3]
            # A same-side fold off the plane shares only its edge, not area.
            answer = expected and height == 0
            self.assertEqual(
                shared_intersection_exact(vertices[a], vertices[b], a, b), answer
            )
            self.assertEqual(oracle(vertices[a], vertices[b], a, b), answer)
            with np.errstate(under="ignore", invalid="ignore", over="ignore"):
                safe = edge_separated(
                    vertices, np.array([[0, 1]]), np.array([2]), np.array([3])
                )[0]
            if safe:
                self.assertFalse(answer)
