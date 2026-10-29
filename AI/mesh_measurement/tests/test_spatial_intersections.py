"""Known geometric answers, native comparisons and bounded unknown outcomes."""

from dataclasses import replace
from itertools import product
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.exact_intersections import triangles_intersect_exact
from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings, settings_hash
from mesh_measurement.measurement import Limits
from mesh_measurement.mesh_diagnostics import geometry_backend
from mesh_measurement.spatial_intersections import check_spatial_intersection


class SpatialTests(unittest.TestCase):
    def check_mesh(self, mesh, **settings):
        return check_spatial_intersection(
            np.asarray(mesh.vertices),
            np.asarray(mesh.faces),
            geometry_backend(),
            InspectionSettings(**settings),
        )

    def test_known_pairs_with_scale_translation_and_vertex_order(self):
        first = np.array([[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 2.0, 0.0]])
        cases = [
            ([[0.25, 0.25, -1], [0.25, 0.25, 1], [1, 0.25, 0]], True),
            ([[0.25, 0.25, 0], [0.75, 0.25, 0], [0.25, 0.75, 0]], True),
            ([[2, 0, 0], [3, 0, 0], [2, 1, 0]], True),
            ([[1.5, 1.5, -1], [1.5, 1.5, 1], [1.75, 1.5, 0]], False),
            ([[3, 3, 0], [4, 3, 0], [3, 4, 0]], False),
        ]
        for second, expected in cases:
            for scale, offset in product((1.0, 1e-8, 1e4), ((0, 0, 0), (10, -20, 30))):
                # Scale after translation: tiny separation remains representable.
                a = (first + offset) * scale
                b = (np.array(second) + offset) * scale
                for a, b in ((a, b), (b[::-1], a)):
                    self.assert_pair_result(a, b, expected, scale)

    def assert_pair_result(self, first, second, expected, scale):
        with self.subTest(scale=scale, expected=expected):
            self.assertEqual(triangles_intersect_exact(first, second), expected)
            mesh = trimesh.Trimesh(
                np.vstack((first, second)), [[0, 1, 2], [3, 4, 5]], process=False
            )
            value, record = self.check_mesh(mesh, intersection_leaf_size=1)
            self.assertIs(value, expected)
            self.assertEqual(record["state"], "MEASURED")
            self.assertEqual(record["negativeSearchComplete"], not expected)

    def test_tiny_parallel_gap_remains_noncontact(self):
        a = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
        b = a + [0, 0, 2**-45]
        mesh = trimesh.Trimesh(np.vstack((a, b)), [[0, 1, 2], [3, 4, 5]], process=False)
        self.assertFalse(triangles_intersect_exact(a, b))
        self.assertIs(self.check_mesh(mesh)[0], False)

    def test_native_false_positive_is_not_saved_as_intersection(self):
        a = np.array(
            [
                [0.046674299985170364, -0.04359447956085205, -0.03610474616289139],
                [0.04670294001698494, -0.04359447956085205, -0.037107471376657486],
                [0.047859326004981995, -0.042470209300518036, -0.03598320111632347],
            ]
        )
        b = np.array(
            [
                [0.047859326004981995, -0.042500585317611694, -0.037107471376657486],
                [0.04898359626531601, -0.041406694799661636, -0.03598320111632347],
                [0.04895322024822235, -0.041406694799661636, -0.03491968661546707],
            ]
        )
        mesh = trimesh.Trimesh(np.vstack((a, b)), [[0, 1, 2], [3, 4, 5]], process=False)
        value, record = self.check_mesh(mesh)
        self.assertIs(value, False)
        self.assertGreaterEqual(record["nativePositivePairsRejected"], 1)

    def test_closed_complex_and_nested_or_intersecting_shells(self):
        box = trimesh.creation.box()
        torus = trimesh.creation.torus(
            major_radius=3, minor_radius=1, major_sections=24, minor_sections=12
        )
        separated = box.copy()
        separated.apply_translation([2, 0, 0])
        overlapping = box.copy()
        overlapping.apply_translation([0.4, 0.3, 0.2])
        inner = box.copy()
        inner.apply_scale(0.3)
        for mesh, expected in (
            (torus, False),
            (trimesh.util.concatenate([box, separated]), False),
            (trimesh.util.concatenate([box, overlapping]), True),
            (trimesh.util.concatenate([box, inner]), False),
        ):
            with self.subTest(faces=len(mesh.faces), expected=expected):
                self.assertIs(self.check_mesh(mesh)[0], expected)

    def test_shared_vertex_policy_is_explicit_not_a_general_certificate(self):
        mesh = trimesh.Trimesh(
            [[0, 0, 0], [2, 0, 0], [0, 2, 0], [0.5, 0.5, -1], [0.5, 0.5, 1]],
            [[0, 1, 2], [0, 3, 4]],
            process=False,
        )
        self.assertTrue(triangles_intersect_exact(*mesh.triangles))
        value, record = self.check_mesh(mesh)
        self.assertIs(value, False)
        self.assertTrue(record["sharedVertexPairsExcluded"])
        self.assertFalse(record["negativePredicateVerifiedExactly"])

    def test_each_resource_budget_is_unknown_and_withholds_geometry(self):
        box = trimesh.creation.box()
        cases = [
            {"intersection_max_working_bytes": 1},
            {"intersection_max_tree_nodes": 1, "intersection_leaf_size": 1},
            {"intersection_max_node_pairs": 1, "intersection_leaf_size": 1},
            {"intersection_max_leaf_blocks": 1, "intersection_leaf_size": 1},
        ]
        for settings in cases:
            with self.subTest(settings=settings):
                result = inspect_geometry(box, "MM", InspectionSettings(**settings))
                self.assertIsNone(result["hasSelfIntersection"])
                self.assertFalse(result["diagnosticsComplete"])
                self.assertIsNone(result["volumeMm3"])
                self.assertEqual(result["orientations"], [])
                self.assertFalse(result["quoteReady"])

    def test_timeout_and_memory_error_never_become_negative(self):
        box = trimesh.creation.box()
        clock = iter((0.0, 121.0, 122.0)).__next__
        value, record = check_spatial_intersection(
            box.vertices, box.faces, geometry_backend(), InspectionSettings(), clock
        )
        self.assertIsNone(value)
        self.assertEqual(record["reasonCode"], "INTERSECTION_TIME_LIMIT")
        with patch(
            "mesh_measurement.spatial_intersections._Search.run",
            side_effect=MemoryError,
        ):
            value, record = self.check_mesh(box)
        self.assertIsNone(value)
        self.assertEqual(record["reasonCode"], "INTERSECTION_MEMORY_LIMIT")

    def test_positive_pair_budget_exhaustion_is_not_a_negative(self):
        box = trimesh.creation.box()
        other = box.copy()
        other.apply_translation([0.4, 0.3, 0.2])
        mesh = trimesh.util.concatenate([box, other])
        with patch(
            "mesh_measurement.spatial_intersections.triangles_intersect_exact",
            return_value=False,
        ):
            value, record = self.check_mesh(mesh, intersection_max_exact_pairs=1)
        self.assertIsNone(value)
        self.assertEqual(record["reasonCode"], "INTERSECTION_EXACT_PAIR_LIMIT")

    def test_new_version_settings_hash_and_validation(self):
        settings = InspectionSettings()
        self.assertNotEqual(
            settings_hash(settings, Limits()),
            settings_hash(
                replace(settings, self_intersection_backend="native"), Limits()
            ),
        )
        for kw in (
            {"intersection_leaf_size": True},
            {"intersection_leaf_size": 129},
            {"intersection_timeout_seconds": float("nan")},
            {"intersection_max_node_pairs": 0.5},
            {"self_intersection_backend": "unknown"},
        ):
            with self.assertRaises(ValueError):
                InspectionSettings(**kw)

    def test_above_old_cap_completes_and_preserves_input(self):
        mesh = trimesh.creation.icosphere(subdivisions=6)
        vertices, faces = mesh.vertices.copy(), mesh.faces.copy()
        result = inspect_geometry(mesh, "MM")
        self.assertGreater(len(mesh.faces), 20_000)
        self.assertFalse(result["hasSelfIntersection"])
        self.assertTrue(result["diagnosticsComplete"])
        self.assertEqual(result["analyzerVersion"], "inspection-0.3.0")
        self.assertFalse(result["quoteReady"])
        np.testing.assert_array_equal(mesh.vertices, vertices)
        np.testing.assert_array_equal(mesh.faces, faces)
