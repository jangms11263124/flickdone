"""Interrupted inspection batches must not look like complete success."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from tools.evaluate_inspection import check_result, evaluate


class InspectionEvaluationTests(unittest.TestCase):
    def test_incomplete_diagnostics_cannot_pass_consistency_checks(self):
        result = {
            "sourceSha256": "source",
            "isWatertight": True,
            "quoteReady": False,
            "diagnosticsComplete": False,
            "repairStatus": None,
            "volumeMm3": None,
            "overhangRatio": None,
            "orientations": [],
            "outputRequired": False,
        }
        checks = check_result(result, {"is_watertight": "True"}, "source", Path("."))
        self.assertTrue(checks["failureWithholdsMeasurements"])
        self.assertFalse(checks["diagnosticsComplete"])
        self.assertFalse(all(checks.values()))

    def test_missing_or_wrong_archive_is_incomplete_with_no_overall_rate(self):
        manifest = Path(__file__).parent / "fixtures/official-dataset-v1.json"
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "wrong.zip"
            for exists in (False, True):
                with self.subTest(exists=exists):
                    if exists:
                        archive.write_bytes(b"not the pinned archive")
                    result = evaluate(archive, manifest)
                    self.assertEqual(result["planned"], 100)
                    self.assertEqual(result["executed"], 0)
                    self.assertEqual(result["unexecuted"], 100)
                    self.assertEqual(result["completion"], "INCOMPLETE")
                    self.assertIsNone(result["consistencyPassRate"])

    def test_cli_preserves_existing_report(self):
        module = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "report.json"
            output.write_bytes(b"preserved report")
            result = subprocess.run(
                [
                    sys.executable,
                    str(module / "tools/evaluate_inspection.py"),
                    "--archive",
                    "missing.zip",
                    "--output",
                    str(output),
                ],
                env={**os.environ, "PYTHONPATH": str(module)},
                capture_output=True,
                check=False,
            )
            self.assertEqual(result.returncode, 2)
            self.assertEqual(output.read_bytes(), b"preserved report")
