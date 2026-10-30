from copy import deepcopy
from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_hit_evidence import recover_hit_evidence
from mesh_measurement.wall_settings import (
    WallMeasurementError,
    WallSettings,
    wall_settings_hash,
)
from tools.local_wall_review import compare_provisional
from tools.opposing_wall_fixtures import attached_tetrahedral_tip


class ProvisionalWallTests(unittest.TestCase):
    def setUp(self):
        self.row = {
            "category": "synthetic",
            "recommended_material": "GREY",
            "expected_dfm": "UNLABELLED",
        }
        self.policy = {
            "materials": [{"code": "GREY", "min_wall_mm": 0.6}],
            "dfm_rules": {"min_wall_mm": {"fail_below": 0.4}},
        }

    def decision(self, result):
        return compare_provisional(self.row, result, self.policy)

    def test_attached_tip_cannot_become_automatic_pass_after_filtering(self):
        result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        local = result["localWallInspection"]
        self.assertEqual(result["schemaVersion"], "mesh-wall-inspection-v2")
        self.assertEqual(local["state"], "PROBED")
        self.assertLess(local["rawMinimumObservedMm"], 0.4)
        self.assertAlmostEqual(local["minimumObservedMm"], 1)
        self.assertLess(local["excludedObservation"]["minimumMm"], 0.4)
        decision = self.decision(result)
        self.assertEqual(decision["candidateWallVerdict"], "PASS")
        self.assertEqual(decision["unfilteredWallVerdict"], "FAIL")
        self.assertEqual(decision["proposedWallVerdict"], "REVIEW_REQUIRED")
        self.assertEqual(
            decision["reviewReason"], "EXCLUDED_OBSERVATION_IMPROVES_VERDICT"
        )
        self.assertFalse(result["quoteReady"])

    def test_valid_plate_is_not_reviewed_just_for_using_provisional_method(self):
        for thickness, expected in ((0.3, "FAIL"), (0.5, "WARN"), (1.0, "PASS")):
            with self.subTest(thickness=thickness):
                result = inspect_wall_geometry(
                    trimesh.creation.box(extents=(20, 20, thickness)), "MM"
                )
                self.assertEqual(self.decision(result)["proposedWallVerdict"], expected)
                self.assertFalse(self.decision(result)["requiresReview"])

    def test_missing_exclusion_evidence_is_not_treated_as_safe(self):
        result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        del result["localWallInspection"]["excludedObservation"]
        self.assertEqual(
            self.decision(result)["proposedWallVerdict"], "ANALYSIS_FAILED"
        )

    def test_review_thresholds_come_from_policy_and_cover_warn_to_pass(self):
        result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        # Model a validated excluded 0.5mm observation with a 1mm candidate.
        result["localWallInspection"]["rawMinimumObservedMm"] = 0.5
        result["localWallInspection"]["excludedObservation"]["minimumMm"] = 0.5
        self.assertEqual(self.decision(result)["unfilteredWallVerdict"], "WARN")
        self.assertTrue(self.decision(result)["requiresReview"])
        alternate = deepcopy(self.policy)
        alternate["materials"][0]["min_wall_mm"] = 0.45
        self.assertEqual(
            compare_provisional(self.row, result, alternate)["proposedWallVerdict"],
            "PASS",
        )

    def test_existing_fail_is_not_hidden_by_an_exclusion_review(self):
        result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        result["wallThicknessP01Mm"] = 0.3
        self.assertEqual(self.decision(result)["proposedWallVerdict"], "FAIL")
        self.assertFalse(self.decision(result)["requiresReview"])

    def test_cutoff_and_seven_point_layout_are_versioned(self):
        settings = WallSettings()
        self.assertEqual(settings.local_normal_dot_max, -0.5)
        self.assertNotEqual(
            wall_settings_hash("inspection", settings),
            wall_settings_hash(
                "inspection", replace(settings, local_normal_dot_max=-0.7)
            ),
        )
        for value in (True, 0.0, -1.01, float("nan")):
            with self.assertRaises(ValueError):
                WallSettings(local_normal_dot_max=value)

    def test_recovered_fallback_normals_keep_all_equal_distance_candidates(self):
        mesh = SimpleNamespace(
            face_normals=np.array([[1.0, 0, 0], [0, 1.0, 0], [-1.0, 0, 0]]),
            faces=np.array([[0, 1, 2], [0, 1, 3], [0, 2, 3]]),
            vertex_faces=np.tile([0, 1, 2], (4, 1)),
        )
        with patch(
            "mesh_measurement.wall_rays._candidate_distances",
            side_effect=[
                (np.array([3.0]), np.array([False])),
                (np.array([2.0, 2.0, 4.0]), np.array([True, True, False])),
            ],
        ) as candidate:
            evidence = recover_hit_evidence(
                mesh,
                np.zeros((1, 3)),
                np.ones((1, 3)),
                np.array([2]),
                np.array([0]),
                np.array([2.0]),
                candidate,
            )
        self.assertEqual(evidence["refinedHitCandidates"][0], [0, 1])
        self.assertEqual(evidence["normalDotMax"][0], 0)

    def test_hit_recovery_failure_raises_instead_of_guessing(self):
        mesh = SimpleNamespace(
            face_normals=np.array([[1.0, 0, 0], [0, 1.0, 0], [-1.0, 0, 0]]),
            faces=np.array([[0, 1, 2], [0, 1, 3], [0, 2, 3]]),
            vertex_faces=np.tile([0, 1, 2], (4, 1)),
        )
        with patch(
            "mesh_measurement.wall_rays._candidate_distances",
            side_effect=[
                (np.array([3.0]), np.array([False])),
                (np.array([3.0, 4.0, 5.0]), np.array([True, True, True])),
            ],
        ) as candidate:
            with self.assertRaises(WallMeasurementError):
                recover_hit_evidence(
                    mesh,
                    np.zeros((1, 3)),
                    np.ones((1, 3)),
                    np.array([2]),
                    np.array([0]),
                    np.array([2.0]),
                    candidate,
                )

    def test_no_opposing_observation_remains_null_with_raw_evidence_preserved(self):
        mesh = trimesh.Trimesh(
            np.array([[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]]) * 0.1,
            [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]],
            process=False,
        )
        mesh.fix_normals()
        result = inspect_wall_geometry(mesh, "MM")
        local = result["localWallInspection"]
        self.assertEqual(local["state"], "NOT_RUN")
        self.assertEqual(local["reasonCode"], "NO_OPPOSING_WALL_OBSERVATION")
        self.assertIsNone(local["minimumObservedMm"])
        self.assertIsNone(local["witness"])
        self.assertGreater(local["rawMinimumObservedMm"], 0)
        self.assertIsNotNone(local["excludedObservation"])
        self.assertEqual(
            self.decision(result)["proposedWallVerdict"], "ANALYSIS_FAILED"
        )
