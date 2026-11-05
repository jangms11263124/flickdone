"""BE 10/30 contract boundaries and exact all-face batching regressions."""

from copy import deepcopy
from dataclasses import replace
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.local_wall import face_probes, inspect_local_wall
from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.measurement import Limits
from mesh_measurement.wall_contract import WITNESS_KEYS, wall_local_fields
from mesh_measurement.wall_settings import WallMeasurementError, WallSettings
from tools.local_wall_review import compare_be_reply
from tools.opposing_wall_fixtures import attached_tetrahedral_tip


class WallBeReplyTests(unittest.TestCase):
    def setUp(self):
        self.mesh = trimesh.creation.box(extents=(20, 20, 0.5))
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
        return compare_be_reply(self.row, result, self.policy)

    def test_batches_preserve_every_probe_global_face_id_and_result(self):
        inspection = inspect_geometry(self.mesh, "MM")
        baseline = inspect_local_wall(self.mesh, inspection, WallSettings())
        for size in (1, 2, 5):
            with self.subTest(size=size):
                observed = inspect_local_wall(
                    self.mesh, inspection, WallSettings(local_batch_faces=size)
                )
                self.assertEqual(observed, baseline)
        points, normals, ids = face_probes(self.mesh)
        chunks = [
            face_probes(self.mesh, start, min(start + 5, 12))
            for start in range(0, 12, 5)
        ]
        for index, expected in enumerate((points, normals, ids)):
            np.testing.assert_array_equal(
                np.concatenate([c[index] for c in chunks]), expected
            )

    def test_local_batches_build_bvh_once(self):
        from mesh_measurement import wall_rays

        inspection = inspect_geometry(self.mesh, "MM")
        with patch(
            "mesh_measurement.wall_rays._prepare_scene", wraps=wall_rays._prepare_scene
        ) as prepare:
            result = inspect_local_wall(
                self.mesh, inspection, WallSettings(local_batch_faces=1)
            )
        self.assertEqual(prepare.call_count, 1)
        self.assertEqual(result["probeCount"], 84)

    def test_failure_after_first_batch_discards_partial_minimum(self):
        from mesh_measurement import local_wall

        inspection = inspect_geometry(self.mesh, "MM")
        original = local_wall._batch_observations
        calls = []

        def fail_second(*args):
            calls.append(args[2])
            if len(calls) == 2:
                raise WallMeasurementError("TEST_BATCH_FAILED")
            return original(*args)

        with patch(
            "mesh_measurement.local_wall._batch_observations", side_effect=fail_second
        ):
            result = inspect_local_wall(
                self.mesh, inspection, WallSettings(local_batch_faces=1)
            )
        self.assertEqual(result["state"], "FAILED")
        self.assertIsNone(result["minimumObservedMm"])
        self.assertIsNone(result["witness"])
        self.assertIsNone(result["excludedObservation"])
        self.assertEqual(result["probeCount"], 0)
        self.assertFalse(result["allFaceProbesCompleted"])

    def test_batch_timeout_discards_partial_minimum(self):
        inspection = inspect_geometry(self.mesh, "MM")
        clock = iter((0, 0, 0, 0, 121)).__next__
        result = inspect_local_wall(
            self.mesh, inspection, WallSettings(local_batch_faces=1), clock
        )
        self.assertEqual(result["reasonCode"], "LOCAL_WALL_TIME_LIMIT")
        self.assertIsNone(result["minimumObservedMm"])
        self.assertFalse(result["allFaceProbesCompleted"])

    def test_batch_size_and_face_limit_validation(self):
        # 261: the default is the common parser limit, no longer a smaller local cap
        self.assertEqual(WallSettings().local_max_faces, Limits().max_triangles)
        self.assertEqual(WallSettings().local_max_faces, 2_097_150)
        for size in (True, 0, 4097, 1.5):
            with self.assertRaises(ValueError):
                WallSettings(local_batch_faces=size)
        self.assertEqual(
            replace(WallSettings(), local_max_faces=2_097_150).local_max_faces,
            2_097_150,
        )
        with self.assertRaises(ValueError):
            WallSettings(local_max_faces=2_097_151)

    def test_default_face_limit_rejects_before_bvh_or_probe_allocation(self):
        from types import SimpleNamespace

        oversized = SimpleNamespace(faces=range(2_097_151))
        with (
            patch("mesh_measurement.local_wall._precondition", return_value=None),
            patch("mesh_measurement.local_wall.WallRayScene") as scene,
        ):
            result = inspect_local_wall(
                oversized, {"measuredTarget": "ORIGINAL"}, WallSettings()
            )
        self.assertEqual(result["reasonCode"], "LOCAL_WALL_FACE_LIMIT")
        self.assertIsNone(result["minimumObservedMm"])
        scene.assert_not_called()

    def test_probed_contract_is_strict_wall_fragment_without_diagnostic_keys(self):
        result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        before = deepcopy(result)
        fields = wall_local_fields(result)
        fragment = fields["wallLocalMinMm"]
        self.assertEqual(
            set(fragment),
            {"state", "method", "reasonCode", "witness", "excludedObservation"},
        )
        self.assertEqual(set(fragment["witness"]), set(WITNESS_KEYS))
        self.assertEqual(
            set(fragment["excludedObservation"]["witness"]), set(WITNESS_KEYS)
        )
        self.assertIsNone(fragment["reasonCode"])
        self.assertEqual(fields["wall_local_min_mm"], 1.0)
        fragment["witness"]["pointMm"][0] += 100
        self.assertEqual(result, before)

    def test_missing_exclusion_key_is_not_safe_null(self):
        result = inspect_wall_geometry(self.mesh, "MM")
        del result["localWallInspection"]["excludedObservation"]
        with self.assertRaises(WallMeasurementError):
            wall_local_fields(result)

    def test_incomplete_contract_keeps_null_value_and_reason(self):
        result = inspect_wall_geometry(
            self.mesh, "MM", wall_settings=WallSettings(local_max_faces=1)
        )
        fragment = wall_local_fields(result)
        self.assertIsNone(fragment["wall_local_min_mm"])
        self.assertIsNone(fragment["wallLocalMinMm"]["witness"])
        self.assertEqual(
            fragment["wallLocalMinMm"]["reasonCode"], "LOCAL_WALL_FACE_LIMIT"
        )

    def test_witness_rejects_bool_empty_ids_and_nonfinite_vectors(self):
        result = inspect_wall_geometry(self.mesh, "MM")
        for key, value in (
            ("sourceFaceId", True),
            ("hitFaceIds", []),
            ("pointMm", [0, float("inf"), 0]),
        ):
            invalid = deepcopy(result)
            invalid["localWallInspection"]["witness"][key] = value
            with self.assertRaises(WallMeasurementError):
                wall_local_fields(invalid)

    def test_probed_requires_valid_numeric_value_and_null_reason(self):
        result = inspect_wall_geometry(self.mesh, "MM")
        for key, value in (("minimumObservedMm", 0), ("reasonCode", "FAILED")):
            invalid = deepcopy(result)
            invalid["localWallInspection"][key] = value
            with self.assertRaises(WallMeasurementError):
                wall_local_fields(invalid)

    def test_known_p01_fail_and_missing_local_keep_both_reasons(self):
        result = inspect_wall_geometry(
            trimesh.creation.box(extents=(20, 20, 0.3)),
            "MM",
            wall_settings=WallSettings(local_max_faces=1),
        )
        decision = self.decision(result)
        self.assertEqual(decision["candidateWallVerdict"], "FAIL")
        self.assertEqual(decision["reviewReasons"], ["DFM_FAIL", "ANALYSIS_FAILED"])
        self.assertFalse(decision["automaticRetryReference"])

    def test_missing_local_cannot_use_p01_to_establish_pass_or_warn(self):
        for thickness in (0.5, 1.0):
            result = inspect_wall_geometry(
                trimesh.creation.box(extents=(20, 20, thickness)),
                "MM",
                wall_settings=WallSettings(local_max_faces=1),
            )
            decision = self.decision(result)
            self.assertIsNone(decision["candidateWallVerdict"])
            self.assertEqual(decision["reviewReasons"], ["ANALYSIS_FAILED"])

    def test_excluded_tip_keeps_candidate_and_item_review_reason_separate(self):
        result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        decision = self.decision(result)
        self.assertEqual(decision["candidateWallVerdict"], "PASS")
        self.assertEqual(decision["proposedWallVerdict"], "PASS")
        self.assertEqual(decision["reviewReasons"], ["MIN_WALL_UNCERTAIN"])
        self.assertEqual(decision["quoteStateReference"], "IN_REVIEW")

    def test_incomplete_excluded_observation_is_retained_only_as_evidence(self):
        result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        local = result["localWallInspection"]
        local.update(
            state="NOT_RUN",
            minimumObservedMm=None,
            witness=None,
            reasonCode="NO_OPPOSING_WALL_OBSERVATION",
        )
        mapped = wall_local_fields(result)
        self.assertIsNotNone(mapped["wallLocalMinMm"]["excludedObservation"])
        self.assertEqual(self.decision(result)["reviewReasons"], ["ANALYSIS_FAILED"])
