"""Actual BE160 child process with real STL/OBJ inspection, no complete DFM claim."""

from dataclasses import asdict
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

from mesh_measurement.inspection_settings import INSPECTOR_VERSION, InspectionSettings

REPO = Path(__file__).resolve().parents[3]
WORKER = REPO / "backend/worker"
sys.path.insert(0, str(WORKER))
_models = importlib.import_module("analysis_worker.models")
LeaseLost, WorkerError = _models.LeaseLost, _models.WorkerError
run_analyzer = importlib.import_module("analysis_worker.process").run_analyzer
validate_measurements = importlib.import_module(
    "analysis_worker.results"
).validate_measurements


class SpatialWorkerTests(unittest.TestCase):
    def invoke(self, unit="MM", timeout=30, **settings):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            source = directory / "source.stl"
            source.write_bytes(
                trimesh.creation.box(extents=[2, 3, 4]).export(file_type="stl")
            )
            request = SimpleNamespace(
                unit=unit,
                settings={"inspection": asdict(InspectionSettings(**settings))},
                analyzer_version=INSPECTOR_VERSION,
            )
            deadline = time.monotonic() + timeout

            class Lease:
                def check(self):
                    if time.monotonic() >= deadline:
                        raise LeaseLost()

            pythonpath = os.pathsep.join(
                (str(WORKER), str(REPO / "AI/mesh_measurement"))
            )
            with patch.dict(os.environ, {"PYTHONPATH": pythonpath}):
                result = run_analyzer(
                    "tools.inspection_worker_probe:analyze",
                    source,
                    SimpleNamespace(request=request),
                    directory,
                    Lease(),
                )
            if unit == "INCH":
                self.assertTrue((directory / "inspection-mm.obj").exists())
                self.assertAlmostEqual(result["bboxMm"]["x"], 50.8)
            return result

    def test_real_stl_runs_in_actual_worker_child_and_remains_partial(self):
        result = self.invoke()
        self.assertEqual(result["analyzerVersion"], INSPECTOR_VERSION)
        self.assertFalse(result["hasSelfIntersection"])
        self.assertTrue(result["diagnosticsComplete"])
        self.assertEqual(
            result["selectedDiagnostics"]["selfIntersectionCheck"]["method"],
            "aabb-o3d019-exact-dyadic-positive-v1",
        )
        with self.assertRaises(WorkerError) as error:
            validate_measurements(result)
        self.assertEqual(error.exception.code, "INCOMPLETE_MEASUREMENTS")

    def test_inch_output_is_real_mm_obj_not_a_fake_worker_result(self):
        self.invoke(unit="INCH")

    def test_budget_exhaustion_crosses_process_boundary_as_unknown(self):
        result = self.invoke(intersection_max_working_bytes=1)
        self.assertIsNone(result["hasSelfIntersection"])
        self.assertIsNone(result["repairStatus"])
        self.assertFalse(result["diagnosticsComplete"])
        self.assertIsNone(result["volumeMm3"])
        with self.assertRaises(WorkerError):
            validate_measurements(result)

    def test_actual_worker_deadline_cancels_child(self):
        started = time.monotonic()
        with self.assertRaises(LeaseLost):
            self.invoke(timeout=0.2)
        self.assertLess(time.monotonic() - started, 5)
