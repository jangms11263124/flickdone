"""Reference precision, withheld volumes, and incomplete-run counterexamples."""

import csv
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock
import zipfile
import subprocess
import sys

from mesh_measurement import MeasurementError
from mesh_measurement.dataset_evaluation import (
    PREFIX,
    compare_measurement,
    evaluate_archive,
    numeric_check,
    reference_tolerance,
    summarize,
)


def cube_reference():
    return {
        "shape_id": "SHP-001",
        "file_name": "SHP-001_block.stl",
        "bbox_x_mm": "10.0",
        "bbox_y_mm": "10.0",
        "bbox_z_mm": "10.0",
        "surface_area_cm2": "6.0",
        "volume_cm3": "1.0",
        "triangle_count": "12",
        "is_watertight": "True",
    }


def cube_measurement():
    return {
        "sourceSha256": "fixture-hash",
        "bboxMm": dict.fromkeys("xyz", 10.0),
        "surfaceAreaMm2": 600,
        "triangleCount": 12,
        "isWatertight": True,
        "volumeMm3": 1000,
        "volumeStatus": "BASIC_CHECKS_ONLY",
        "quoteReady": False,
    }


class DatasetEvaluationTests(unittest.TestCase):
    def test_precision_and_unit_conversion(self):
        self.assertAlmostEqual(reference_tolerance("0.392", 1000), 0.5001)
        self.assertAlmostEqual(reference_tolerance("3.532", 100), 0.0501)
        self.assertTrue(numeric_check(392.0685, "0.392", 1000)["passed"])
        self.assertFalse(numeric_check(393, "0.392", 1000)["passed"])
        self.assertFalse(numeric_check(0.392, "0.392", 1000)["passed"])

    def test_invalid_measurements_never_match(self):
        for actual in (None, float("nan"), float("inf"), True):
            with self.subTest(actual=actual):
                result = numeric_check(actual, "1")
                self.assertFalse(result["passed"])
                json.dumps(result, allow_nan=False)

    def test_volume_missing_is_not_a_numeric_pass(self):
        measured = cube_measurement()
        measured["volumeMm3"] = None
        checks = compare_measurement(measured, cube_reference(), "BASIC_CHECKS_ONLY")
        self.assertFalse(checks["volume"]["passed"])

    def test_short_decimal_does_not_allow_large_regression(self):
        measured = cube_measurement()
        measured["volumeMm3"] = 1040
        checks = compare_measurement(measured, cube_reference(), "BASIC_CHECKS_ONLY")
        self.assertFalse(checks["volume"]["passed"])
        self.assertAlmostEqual(checks["volume"]["tolerance"], 0.5001)

    def test_withheld_volume_requires_status_and_null(self):
        measured = cube_measurement()
        measured.update(volumeMm3=None, volumeStatus="MULTIPLE_SHELLS_UNVERIFIED")
        checks = compare_measurement(
            measured, cube_reference(), "MULTIPLE_SHELLS_UNVERIFIED"
        )
        self.assertTrue(all(c["passed"] for c in checks.values()))
        measured["volumeMm3"] = 1000
        self.assertFalse(
            compare_measurement(
                measured, cube_reference(), "MULTIPLE_SHELLS_UNVERIFIED"
            )["volumeWithheld"]["passed"]
        )
        measured.update(volumeMm3=None, volumeStatus="OPEN_MESH")
        self.assertFalse(
            compare_measurement(
                measured, cube_reference(), "MULTIPLE_SHELLS_UNVERIFIED"
            )["volumeStatus"]["passed"]
        )

    def test_partial_run_has_no_total_agreement_rate(self):
        report = summarize({"planned": 100, "results": [{"passed": True}]})
        self.assertEqual(report["unexecuted"], 99)
        self.assertEqual(report["completion"], "INCOMPLETE")
        self.assertIsNone(report["referenceAgreementRate"])

    def test_execution_error_prevents_complete_status(self):
        report = summarize(
            {
                "planned": 1,
                "results": [{"passed": True}],
                "runError": "INPUT_OR_EXECUTION_ERROR",
            }
        )
        self.assertEqual(report["completion"], "INCOMPLETE")
        self.assertIsNone(report["referenceAgreementRate"])

    def test_archive_execution_and_failures(self):
        with tempfile.TemporaryDirectory() as directory:
            archive, manifest = self.make_fixture(Path(directory))
            good = evaluate_archive(
                archive, manifest, Mock(return_value=cube_measurement())
            )
            self.assertEqual(
                (good["passed"], good["failed"], good["completion"]), (2, 0, "COMPLETE")
            )
            failed = evaluate_archive(
                archive, manifest, Mock(side_effect=MeasurementError("PARSE_ERROR"))
            )
            self.assertEqual((failed["passed"], failed["failed"]), (0, 2))
            self.assertEqual(failed["results"][0]["error"], "PARSE_ERROR")
            partial = evaluate_archive(
                archive,
                manifest,
                Mock(side_effect=[cube_measurement(), KeyboardInterrupt()]),
            )
            self.assertEqual(partial["executed"], 1)
            self.assertIsNone(partial["referenceAgreementRate"])
            self.assertEqual(partial["runError"], "INTERRUPTED")

    def test_wrong_archive_is_not_an_empty_success(self):
        with tempfile.TemporaryDirectory() as directory:
            archive, manifest = self.make_fixture(Path(directory))
            archive.write_bytes(b"wrong archive")
            report = evaluate_archive(archive, manifest)
            self.assertEqual(report["inputError"], "ARCHIVE_HASH_MISMATCH")
            self.assertEqual(report["unexecuted"], 2)
            self.assertIsNone(report["referenceAgreementRate"])

    def test_missing_archive_preserves_unexecuted_count(self):
        with tempfile.TemporaryDirectory() as directory:
            archive, manifest = self.make_fixture(Path(directory))
            archive.unlink()
            report = evaluate_archive(archive, manifest)
            self.assertEqual(report["inputError"], "ARCHIVE_READ_ERROR")
            self.assertEqual((report["executed"], report["unexecuted"]), (0, 2))
            self.assertIsNone(report["referenceAgreementRate"])

    def test_cli_preserves_existing_report(self):
        with tempfile.TemporaryDirectory() as directory:
            archive, manifest = self.make_fixture(Path(directory))
            output = Path(directory) / "historical.json"
            output.write_bytes(b"historical evidence")
            cli = Path(__file__).resolve().parents[1] / "tools/evaluate_official.py"
            result = subprocess.run(
                [
                    sys.executable,
                    str(cli),
                    "--archive",
                    str(archive),
                    "--manifest",
                    str(manifest),
                    "--output",
                    str(output),
                ],
                capture_output=True,
                check=False,
                env={
                    **os.environ,
                    "PYTHONPATH": str(Path(__file__).resolve().parents[1]),
                },
            )
            self.assertEqual(result.returncode, 2)
            self.assertEqual(output.read_bytes(), b"historical evidence")

    def test_metadata_manifest_mismatch_is_incomplete(self):
        with tempfile.TemporaryDirectory() as directory:
            archive, manifest = self.make_fixture(Path(directory))
            data = json.loads(manifest.read_text())
            data["metadataSha256"] = "wrong"
            manifest.write_text(json.dumps(data))
            report = evaluate_archive(archive, manifest)
            self.assertEqual(report["runError"], "INPUT_OR_EXECUTION_ERROR")
            self.assertEqual(report["executed"], 0)
            self.assertIsNone(report["referenceAgreementRate"])

    @staticmethod
    def make_fixture(directory):
        rows = [
            cube_reference(),
            dict(cube_reference(), shape_id="SHP-002", file_name="SHP-002_block.stl"),
        ]
        stream = io.StringIO()
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
        metadata = stream.getvalue().encode()
        archive = directory / "official.zip"
        with zipfile.ZipFile(archive, "w") as fixture:
            fixture.writestr(PREFIX + "shapes_metadata.csv", metadata)
            for row in rows:
                fixture.writestr(PREFIX + "shapes/" + row["file_name"], b"synthetic")
        manifest = directory / "manifest.json"
        manifest.write_text(
            json.dumps(
                {
                    "archiveSha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                    "metadataSha256": hashlib.sha256(metadata).hexdigest(),
                    "caseCount": 2,
                    "tolerancePolicy": "test-only",
                    "withheldVolumeStatuses": {},
                }
            )
        )
        return archive, manifest
