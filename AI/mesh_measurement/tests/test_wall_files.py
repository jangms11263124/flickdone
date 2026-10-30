"""Real file/CLI boundary, unit normalization and preserved input artifacts."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import trimesh

from mesh_measurement import MeasurementError
from mesh_measurement.wall_analysis import inspect_wall_file


class WallFileTests(unittest.TestCase):
    def test_real_stl_and_inch_obj(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            mesh = trimesh.creation.box(extents=(20, 30, 0.5))
            stl = folder / "part.stl"
            data = mesh.export(file_type="stl")
            stl.write_bytes(data)
            result = inspect_wall_file(stl, "MM")
            self.assertAlmostEqual(result["wallThicknessP01Mm"], 0.5, delta=1e-8)
            self.assertEqual(result["sourceSha256"], hashlib.sha256(data).hexdigest())
            self.assertEqual(stl.read_bytes(), data)
            mesh.apply_scale(1 / 25.4)
            inch = folder / "inch.obj"
            inch.write_text(mesh.export(file_type="obj", digits=17), encoding="utf-8")
            result = inspect_wall_file(inch, "INCH", folder / "output.obj")
            self.assertAlmostEqual(result["wallThicknessP01Mm"], 0.5, delta=1e-10)
            self.assertEqual(result["outputArtifact"]["unit"], "MM")
            self.assertTrue((folder / "output.obj").exists())

    def test_cli_json_and_missing_input_error(self):
        module = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "part.stl"
            source.write_bytes(
                trimesh.creation.box(extents=(20, 30, 0.5)).export(file_type="stl")
            )
            for path, code in ((source, 0), (source.with_name("missing.stl"), 2)):
                run = subprocess.run(
                    [
                        sys.executable,
                        "-m",
                        "mesh_measurement.wall_cli",
                        str(path),
                        "--unit",
                        "MM",
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                    env={**os.environ, "PYTHONPATH": str(module)},
                )
                self.assertEqual(run.returncode, code, run.stderr)
                data = json.loads(run.stdout)
                if code == 0:
                    self.assertAlmostEqual(data["wallThicknessP01Mm"], 0.5, delta=1e-8)
                else:
                    self.assertEqual(data["error"]["code"], "FILE_READ_ERROR")

    def test_output_failure_stays_an_error_and_never_overwrites_source(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "part.obj"
            data = trimesh.creation.box().export(file_type="obj").encode()
            source.write_bytes(data)
            with self.assertRaises(MeasurementError) as error:
                inspect_wall_file(source, "INCH", source)
            self.assertEqual(error.exception.code, "OUTPUT_IS_SOURCE")
            self.assertEqual(source.read_bytes(), data)
