"""Real 112 plug-in across BE160 child-process boundary, no acceptance bypass."""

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

from mesh_measurement.integrated_analysis import ANALYZER_VERSION

ROOT = Path(__file__).resolve().parents[3]
WORKER = ROOT / "backend/worker"
sys.path.insert(0, str(WORKER))
run_analyzer = importlib.import_module("analysis_worker.process").run_analyzer
validate_measurements = importlib.import_module(
    "analysis_worker.results"
).validate_measurements
WorkerError = importlib.import_module("analysis_worker.models").WorkerError


class IntegratedWorkerTests(unittest.TestCase):
    def invoke(self, unit, check):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            trimesh.creation.box().export(source)
            settings = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}
            request = SimpleNamespace(
                unit=unit, settings=settings, analyzer_version=ANALYZER_VERSION
            )
            claim = SimpleNamespace(request=request, remaining=120)
            limit = time.monotonic() + 120

            class Lease:
                deadline = limit

                def check(self):
                    if time.monotonic() >= limit:
                        raise TimeoutError()

            pythonpath = os.pathsep.join(
                (str(ROOT / "AI/mesh_measurement"), str(WORKER))
            )
            with patch.dict(os.environ, {"PYTHONPATH": pythonpath}):
                result = run_analyzer(
                    "analysis_worker.mesh_analyzer:analyze",
                    source,
                    claim,
                    directory,
                    Lease(),
                )
            check(result, directory)

    def test_real_measurements_cross_process_and_keep_current_be_gate(self):
        def check(result, directory):
            self.assertEqual(result["analyzerVersion"], ANALYZER_VERSION)
            self.assertEqual(result["wallThicknessP01Mm"], 1.0)
            self.assertEqual(result["wallLocalMinMm"], 1.0)
            self.assertEqual(result["measurementStatus"]["schemaVersion"], 2)
            self.assertIsNone(result["minFeatureMm"])
            self.assertNotIn("quoteReady", result)
            with self.assertRaises(WorkerError) as error:
                validate_measurements(result)
            self.assertEqual(error.exception.code, "INCOMPLETE_MEASUREMENTS")
            import json

            sent = json.loads((directory / "request.json").read_text())
            self.assertEqual(
                set(sent["settings"]), {"repair", "wallPercentile", "overhangAngleDeg"}
            )
            self.assertIsInstance(sent["execution"]["deadlineMonotonic"], float)

        self.invoke("MM", check)

    def test_inch_child_produces_real_mm_artifact_even_when_feature_unmeasured(self):
        def check(result, directory):
            self.assertTrue((directory / result["outputPath"]).is_file())
            self.assertEqual(result["bboxMm"]["x"], 25.4)
            self.assertEqual(
                result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
            )

        self.invoke("INCH", check)


if __name__ == "__main__":
    unittest.main()
