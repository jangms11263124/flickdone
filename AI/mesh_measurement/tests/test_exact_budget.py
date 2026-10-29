"""Real shared/nonshared mixed candidates must spend one common exact budget."""

from itertools import product
import unittest

import numpy as np
import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.mesh_diagnostics import geometry_backend
from mesh_measurement.spatial_intersections import _Search, check_spatial_intersection


def mixed_mesh():
    # First pair shares an edge but only folds: one exact shared check, no overlap.
    # Last pair is a known real Open3D positive rejected by the integer predicate.
    vertices = [
        [10, 0, 0],
        [12, 0, 0],
        [10, 2, 0],
        [10, 1, 1],
        [0.046674299985170364, -0.04359447956085205, -0.03610474616289139],
        [0.04670294001698494, -0.04359447956085205, -0.037107471376657486],
        [0.047859326004981995, -0.042470209300518036, -0.03598320111632347],
        [0.047859326004981995, -0.042500585317611694, -0.037107471376657486],
        [0.04898359626531601, -0.041406694799661636, -0.03598320111632347],
        [0.04895322024822235, -0.041406694799661636, -0.03491968661546707],
    ]
    return trimesh.Trimesh(
        vertices, [[0, 1, 2], [0, 1, 3], [4, 5, 6], [7, 8, 9]], process=False
    )


class ExactBudgetTests(unittest.TestCase):
    def test_shared_and_nonshared_candidates_obey_one_cumulative_budget(self):
        mesh = mixed_mesh()
        for limit, leaf_size in product((1, 2), (1, 2, 48)):
            with self.subTest(limit=limit, leaf_size=leaf_size):
                value, record = check_spatial_intersection(
                    mesh.vertices,
                    mesh.faces,
                    geometry_backend(),
                    InspectionSettings(
                        intersection_max_exact_pairs=limit,
                        intersection_leaf_size=leaf_size,
                    ),
                )
                self.assertEqual(record["sharedPairsExactChecked"], 1)
                self.assertEqual(record["exactPairsChecked"], limit)
                if limit == 1:
                    self.assertIsNone(value)
                    self.assertEqual(
                        record["reasonCode"], "INTERSECTION_EXACT_PAIR_LIMIT"
                    )
                    self.assertEqual(record["state"], "NOT_RUN")
                    self.assertFalse(record["negativeSearchComplete"])
                    self.assertEqual(record["nativePositivePairsRejected"], 0)
                else:
                    self.assertIs(value, False)
                    self.assertIsNone(record["reasonCode"])
                    self.assertTrue(record["negativeSearchComplete"])
                    self.assertEqual(record["nativePositivePairsRejected"], 1)

    def test_mixed_budget_exhaustion_withholds_complete_geometry(self):
        result = inspect_geometry(
            mixed_mesh(), "MM", InspectionSettings(intersection_max_exact_pairs=1)
        )
        self.assertIsNone(result["hasSelfIntersection"])
        self.assertFalse(result["diagnosticsComplete"])
        self.assertIsNone(result["volumeMm3"])
        self.assertEqual(result["orientations"], [])
        self.assertFalse(result["quoteReady"])

    def test_duplicate_nonshared_candidates_do_not_spend_budget_again(self):
        mesh = mixed_mesh()
        search = _Search(
            mesh.vertices,
            mesh.faces,
            geometry_backend(),
            InspectionSettings(intersection_max_exact_pairs=1),
            lambda: 0,
        )
        ids = np.arange(len(mesh.faces))
        self.assertFalse(search.confirm_pairs(ids, np.array([[2, 3], [3, 2], [2, 3]])))
        self.assertFalse(search.confirm_pairs(ids, np.array([[3, 2]])))
        self.assertEqual(search.record["exactPairsChecked"], 1)
        self.assertEqual(search.record["nativePositivePairsRejected"], 1)
        self.assertEqual(len(search.checked), 1)
