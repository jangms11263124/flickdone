"""Evaluation must distinguish unknown, incorrect, and absent evidence."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from mesh_measurement.inspection_settings import InspectionSettings
from tools.evaluate_spatial import (
    _complete_summary,
    _evaluate_case,
    _reference_result,
    evaluate,
)


class SpatialEvaluationTests(unittest.TestCase):
    def test_unknown_prediction_or_nonboolean_reference_is_not_a_match(self):
        for prediction, expected in ((None, False), (False, "False"), (True, 1)):
            with self.subTest(prediction=prediction, expected=expected):
                result = _reference_result(
                    prediction, {"references": {"self_intersecting": expected}}
                )
                self.assertFalse(result["evaluated"])
                self.assertIsNone(result["matched"])

    def test_processed_but_unevaluated_cases_have_no_overall_agreement(self):
        record = {
            "planned": 2,
            "results": [
                {
                    "evaluated": True,
                    "matched": True,
                    "prediction": False,
                    "expected": False,
                },
                {
                    "evaluated": False,
                    "matched": None,
                    "prediction": None,
                    "expected": False,
                },
            ],
        }
        _complete_summary(record)
        self.assertEqual(record["completion"], "COMPLETE")
        self.assertEqual(record["evaluated"], 1)
        self.assertEqual(record["unevaluated"], 1)
        self.assertEqual(record["matched"], 1)
        self.assertIsNone(record["referenceAgreement"])

    def test_false_positive_and_false_negative_are_counted_separately(self):
        record = {
            "planned": 3,
            "results": [
                {
                    "evaluated": True,
                    "matched": False,
                    "prediction": True,
                    "expected": False,
                },
                {
                    "evaluated": True,
                    "matched": False,
                    "prediction": False,
                    "expected": True,
                },
                {
                    "evaluated": True,
                    "matched": True,
                    "prediction": True,
                    "expected": True,
                },
            ],
        }
        _complete_summary(record)
        self.assertEqual(record["falsePositives"], 1)
        self.assertEqual(record["falseNegatives"], 1)
        self.assertEqual(record["referenceAgreement"], 1 / 3)

    def test_hash_mismatch_does_not_execute_geometry_or_modify_input(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "inputs").mkdir()
            source = root / "inputs/case.stl"
            source.write_bytes(b"unchanged")
            with patch("tools.evaluate_spatial.load_geometry_file") as loader:
                entry = _evaluate_case(
                    root,
                    {"case_id": "case", "suite": "analytic"},
                    {"sha256": "0" * 64},
                    InspectionSettings(),
                )
            loader.assert_not_called()
            self.assertEqual(entry["state"], "ERROR")
            self.assertEqual(entry["errorType"], "ValueError")
            self.assertNotIn("prediction", entry)
            self.assertEqual(source.read_bytes(), b"unchanged")

    def test_empty_package_is_rejected_instead_of_zero_case_success(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cases = root / "workspace/output/mesh_protocol_v2/20261015T033852Z_460de5"
            (cases / "_sealed").mkdir(parents=True)
            (cases / "cases.json").write_text("[]", encoding="utf-8")
            (cases / "_sealed/gold.json").write_text("[]", encoding="utf-8")
            output = root / "result.json"
            with self.assertRaisesRegex(ValueError, "No analytic or holdout"):
                evaluate(root, output)
            self.assertFalse(output.exists())

    def test_existing_evidence_file_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "result.json"
            output.write_text(json.dumps({"original": True}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Output must be new"):
                evaluate(root, output)
            self.assertEqual(json.loads(output.read_text()), {"original": True})
