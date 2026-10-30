from copy import deepcopy
import unittest

from tools.local_wall_review import compare, summarize


class LocalWallReviewTests(unittest.TestCase):
    def setUp(self):
        self.row = {
            "category": "dfm_thin_wall",
            "recommended_material": "GREY",
            "expected_dfm": "FAIL",
        }
        self.policy = {
            "materials": [{"code": "GREY", "min_wall_mm": 0.6}],
            "dfm_rules": {"min_wall_mm": {"fail_below": 0.4}},
        }
        self.result = {
            "wallThicknessP01Mm": 1.0,
            "wallThicknessMeasurement": {"state": "MEASURED"},
            "localWallInspection": {
                "state": "PROBED",
                "minimumObservedMm": 0.3,
                "globalCoverageVerified": False,
            },
        }

    def test_valid_local_minimum_overrides_p01_with_strict_boundaries(self):
        for value, expected in (
            (0.3, "FAIL"),
            (0.4, "WARN"),
            (0.5, "WARN"),
            (0.6, "PASS"),
        ):
            self.result["localWallInspection"]["minimumObservedMm"] = value
            actual = compare(self.row, self.result, self.policy)
            self.assertEqual(actual["proposedWallVerdict"], expected)
        self.result["wallThicknessP01Mm"] = 0.2
        self.assertEqual(
            compare(self.row, self.result, self.policy)["proposedWallVerdict"], "FAIL"
        )

    def test_missing_failed_or_nonfinite_observation_never_passes(self):
        for state in ("NOT_RUN", "FAILED"):
            self.result["localWallInspection"]["state"] = state
            self.assertEqual(
                compare(self.row, self.result, self.policy)["proposedWallVerdict"],
                "ANALYSIS_FAILED",
            )
        self.result["localWallInspection"]["state"] = "PROBED"
        for value in (None, float("nan"), float("inf"), True, 0.0, -1.0):
            self.result["localWallInspection"]["minimumObservedMm"] = value
            self.assertEqual(
                compare(self.row, self.result, self.policy)["proposedWallVerdict"],
                "ANALYSIS_FAILED",
            )

    def test_reference_label_cannot_change_measurement_or_simulated_rule(self):
        before = deepcopy(self.result)
        self.row.update(category="sphere", expected_dfm="PASS")
        actual = compare(self.row, self.result, self.policy)
        self.assertTrue(actual["newFail"])
        self.assertTrue(actual["conflictsWithOverallPassLabel"])
        self.assertIsNone(actual["thinWallReferenceMatched"])
        self.assertEqual(self.result, before)

    def test_incomplete_report_has_no_accuracy_or_acceptance_claim(self):
        row = {
            "file": "thin",
            "category": "dfm_thin_wall",
            "local": self.result["localWallInspection"],
            "comparison": compare(self.row, self.result, self.policy),
        }
        report = {"planned": 100, "results": [row]}
        summarize(report)
        self.assertEqual(report["completion"], "INCOMPLETE")
        self.assertEqual(report["unexecuted"], 99)
        self.assertIsNone(report["globalDfmAccuracy"])
        self.assertFalse(report["measurementAcceptedForProduction"])

    def test_unknown_material_does_not_silently_use_default(self):
        self.row["recommended_material"] = "MISSING"
        with self.assertRaises(ValueError):
            compare(self.row, self.result, self.policy)
