"""108 real BE child boundary, unit artifacts and partial-result rejection."""

from dataclasses import asdict
import hashlib
import importlib
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import trimesh

from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.wall_settings import WALL_VERSION, WallSettings
from tools.wall_probes import stepped_slab
from tools.opposing_wall_fixtures import attached_tetrahedral_tip

REPO = Path(__file__).resolve().parents[3]
WORKER = REPO / "backend/worker"
sys.path.insert(0, str(WORKER))
models = importlib.import_module("analysis_worker.models")
run_analyzer = importlib.import_module("analysis_worker.process").run_analyzer
validate_measurements = importlib.import_module(
    "analysis_worker.results"
).validate_measurements


class WallWorkerTests(unittest.TestCase):
    def test_excluded_small_tip_evidence_crosses_real_child_boundary(self):
        result = self.invoke(geometry=attached_tetrahedral_tip())
        self.assertEqual(result["schemaVersion"], "mesh-wall-inspection-v2")
        local = result["localWallInspection"]
        self.assertAlmostEqual(local["minimumObservedMm"], 1)
        self.assertLess(local["rawMinimumObservedMm"], 0.4)
        self.assertLess(local["excludedObservation"]["minimumMm"], 0.4)
        self.assertTrue(local["excludedObservation"]["witness"]["hitFaceIds"])

    def invoke(
        self, unit="MM", extents=(20, 30, 0.5), geometry=None, **inspection_settings
    ):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.obj"
            mesh = (
                trimesh.creation.box(extents=extents)
                if geometry is None
                else geometry.copy()
            )
            if unit == "INCH":
                mesh.apply_scale(1 / 25.4)
            data = mesh.export(file_type="obj", digits=17).encode()
            source.write_bytes(data)
            request = SimpleNamespace(
                unit=unit,
                settings={
                    "wall": asdict(WallSettings()),
                    "inspection": asdict(InspectionSettings(**inspection_settings)),
                },
                analyzer_version=WALL_VERSION,
            )
            deadline = time.monotonic() + 60

            class Lease:
                def check(self):
                    if time.monotonic() >= deadline:
                        raise models.LeaseLost()

            pythonpath = os.pathsep.join(
                (str(WORKER), str(REPO / "AI/mesh_measurement"))
            )
            with patch.dict(os.environ, {"PYTHONPATH": pythonpath}):
                result = run_analyzer(
                    "tools.wall_worker_probe:analyze",
                    source,
                    SimpleNamespace(request=request),
                    directory,
                    Lease(),
                )
            self.assertEqual(source.read_bytes(), data)
            self.assertEqual(result["sourceSha256"], hashlib.sha256(data).hexdigest())
            self.assertFalse(result["quoteReady"])
            with self.assertRaises(models.WorkerError) as error:
                validate_measurements(result)
            self.assertEqual(error.exception.code, "INCOMPLETE_MEASUREMENTS")
            if unit == "INCH":
                output = directory / "wall-mm.obj"
                self.assertTrue(output.is_file())
                self.assertEqual(result["outputArtifact"]["unit"], "MM")
                self.assertEqual(
                    result["outputArtifact"]["sha256"],
                    hashlib.sha256(output.read_bytes()).hexdigest(),
                )
            return result

    def test_mm_measurement_crosses_real_child_boundary_and_remains_partial(self):
        result = self.invoke()
        self.assertEqual(result["analyzerVersion"], WALL_VERSION)
        self.assertTrue(result["wallMeasurementComplete"])
        self.assertAlmostEqual(result["wallThicknessP01Mm"], 0.5, delta=1e-9)

    def test_inch_measurement_matches_mm_and_creates_hashed_mm_artifact(self):
        result = self.invoke(unit="INCH")
        self.assertAlmostEqual(result["wallThicknessP01Mm"], 0.5, delta=1e-9)
        self.assertAlmostEqual(result["bboxMm"]["x"], 20)

    def test_unsampled_thin_patch_evidence_crosses_child_boundary(self):
        result = self.invoke(geometry=stepped_slab(0.001))
        self.assertEqual(result["wallThicknessP01Mm"], 1.0)
        self.assertEqual(
            result["wallThicknessMeasurement"]["evidence"]["sampleMinMm"], 1.0
        )
        self.assertAlmostEqual(result["localWallInspection"]["minimumObservedMm"], 0.3)
        self.assertFalse(result["wallSafetyComplete"])
        self.assertEqual(
            result["localWallInspection"]["faceIdSpace"], "SELECTED_NORMALIZED_MM_MESH"
        )

    def test_incomplete_diagnostics_remains_unmeasured_across_child_boundary(self):
        result = self.invoke(self_intersection_max_triangles=11)
        self.assertIsNone(result["wallThicknessP01Mm"])
        self.assertFalse(result["wallMeasurementComplete"])
        self.assertEqual(result["wallThicknessMeasurement"]["state"], "NOT_RUN")
        self.assertEqual(
            result["wallThicknessMeasurement"]["reasonCode"],
            "DIAGNOSTICS_INCOMPLETE",
        )

    def test_numeric_failure_stays_null_and_never_becomes_success(self):
        result = self.invoke(extents=(1000, 1000, 1))
        self.assertIsNone(result["wallThicknessP01Mm"])
        self.assertEqual(result["wallThicknessMeasurement"]["state"], "FAILED")
        self.assertEqual(
            result["wallThicknessMeasurement"]["reasonCode"],
            "NUMERIC_RANGE_UNSUPPORTED",
        )
