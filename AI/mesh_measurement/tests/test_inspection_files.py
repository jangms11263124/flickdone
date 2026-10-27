"""Real file/CLI boundaries, output unit fidelity, and original preservation."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
import trimesh

from mesh_measurement import MeasurementError, measure_file
from mesh_measurement.inspection import inspect_file


class InspectionFileTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.folder = Path(self.directory.name)
        self.source = self.folder / "source.stl"
        self.output = self.folder / "normalized.obj"

    def save_box(self, opened=False):
        mesh = trimesh.creation.box(extents=[1.123456789012345, 2, 30])
        if opened:
            mesh.update_faces(np.arange(12) != 3)
        self.source.write_bytes(mesh.export(file_type="stl"))
        return self.source.read_bytes()

    def assert_error(self, code, operation):
        with self.assertRaises(MeasurementError) as caught:
            operation()
        self.assertEqual(caught.exception.code, code)

    def test_normal_mm_source_needs_no_artifact(self):
        original = self.save_box()
        result = inspect_file(self.source, "MM")
        self.assertIsNone(result["outputArtifact"])
        self.assertFalse(result["outputRequired"])
        self.assertEqual(result["sourceSha256"], hashlib.sha256(original).hexdigest())
        self.assertEqual(self.source.read_bytes(), original)

    def test_inch_artifact_reloads_as_same_mm_geometry_without_second_scale(self):
        original = self.save_box()
        result = inspect_file(self.source, "INCH", self.output)
        measured = measure_file(self.output, "MM")
        self.assertEqual(result["bboxMm"], measured["bboxMm"])
        self.assertAlmostEqual(result["volumeMm3"], measured["volumeMm3"], places=9)
        self.assertEqual(result["outputArtifact"]["unit"], "MM")
        self.assertEqual(
            result["outputArtifact"]["sha256"],
            hashlib.sha256(self.output.read_bytes()).hexdigest(),
        )
        self.assertEqual(self.source.read_bytes(), original)

    def test_repaired_artifact_matches_measurement_and_preserves_original(self):
        original = self.save_box(opened=True)
        result = inspect_file(self.source, "MM", self.output)
        self.assertEqual(result["repairStatus"], "SUCCEEDED")
        self.assertFalse(result["isWatertight"])
        measured = measure_file(self.output, "MM")
        self.assertTrue(measured["isWatertight"])
        self.assertEqual(result["bboxMm"], measured["bboxMm"])
        self.assertAlmostEqual(result["volumeMm3"], measured["volumeMm3"])
        self.assertEqual(self.source.read_bytes(), original)

    def test_existing_source_and_output_are_never_overwritten(self):
        self.save_box()
        self.output.write_bytes(b"preserved output")
        self.assert_error(
            "OUTPUT_ALREADY_EXISTS",
            lambda: inspect_file(self.source, "INCH", self.output),
        )
        self.assertEqual(self.output.read_bytes(), b"preserved output")
        self.assert_error(
            "OUTPUT_IS_SOURCE", lambda: inspect_file(self.source, "INCH", self.source)
        )

    def test_required_output_and_suffix_errors(self):
        self.save_box()
        self.assert_error("OUTPUT_REQUIRED", lambda: inspect_file(self.source, "INCH"))
        self.assert_error(
            "OUTPUT_FORMAT_REQUIRED_OBJ",
            lambda: inspect_file(self.source, "INCH", self.folder / "out.stl"),
        )
        self.assert_error(
            "OUTPUT_WRITE_ERROR",
            lambda: inspect_file(self.source, "INCH", self.folder / "missing/out.obj"),
        )

    def test_cli_has_valid_json_and_stable_output_required_code(self):
        self.save_box()
        environment = {
            **os.environ,
            "PYTHONPATH": str(Path(__file__).resolve().parents[1]),
        }
        command = [
            sys.executable,
            "-m",
            "mesh_measurement.inspect_cli",
            str(self.source),
            "--unit",
            "INCH",
        ]
        failed = subprocess.run(
            command, env=environment, capture_output=True, check=False
        )
        self.assertEqual(failed.returncode, 2)
        self.assertEqual(json.loads(failed.stdout)["error"]["code"], "OUTPUT_REQUIRED")
        completed = subprocess.run(
            command + ["--output", str(self.output)],
            env=environment,
            capture_output=True,
            check=False,
        )
        self.assertEqual(completed.returncode, 0)
        self.assertEqual(json.loads(completed.stdout)["outputArtifact"]["unit"], "MM")
