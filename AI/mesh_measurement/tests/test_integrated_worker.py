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
process = importlib.import_module("analysis_worker.process")
run_analyzer = process.run_analyzer
ANALYZER_RESERVE_SECONDS = process.ANALYZER_RESERVE_SECONDS
mesh_analyzer = importlib.import_module("analysis_worker.mesh_analyzer")
validate_measurements = importlib.import_module(
    "analysis_worker.results"
).validate_measurements
WorkerError = importlib.import_module("analysis_worker.models").WorkerError


class IntegratedWorkerTests(unittest.TestCase):
    def invoke(self, unit, check, seconds=300, *, extents=(1, 1, 1)):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            trimesh.creation.box(extents=extents).export(source)
            settings = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}
            request = SimpleNamespace(
                unit=unit, settings=settings, analyzer_version=ANALYZER_VERSION
            )
            claim = SimpleNamespace(request=request, remaining=seconds)
            limit = time.monotonic() + seconds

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
                    # like service.py: attempt deadline minus the upload reserve
                    limit - ANALYZER_RESERVE_SECONDS,
                )
            check(result, directory)

    def test_real_measurements_cross_process_accept_global_min_feature(self):
        def check(result, directory):
            self.assertEqual(result["analyzerVersion"], ANALYZER_VERSION)
            self.assertEqual(result["wallThicknessP01Mm"], 1.0)
            self.assertEqual(result["wallLocalMinMm"], 1.0)
            self.assertEqual(result["measurementStatus"]["schemaVersion"], 2)
            # 441: 국소 벽 광선 최솟값이 미세 피처 전체 최솟값으로 저장된다
            self.assertEqual(result["minFeatureMm"], 1.0)
            self.assertEqual(
                result["measurementStatus"]["minFeatureMm"]["state"], "MEASURED"
            )
            self.assertNotIn("quoteReady", result)
            self.assertIs(validate_measurements(result), result)
            # The storage exception must not accept a value under an unmeasured state.
            from copy import deepcopy

            invalid = deepcopy(result)
            invalid["measurementStatus"]["minFeatureMm"].update(
                state="NOT_RUN", reasonCode="PARTIAL_FEATURE_SCOPE"
            )
            with self.assertRaises(WorkerError) as error:
                validate_measurements(invalid)
            self.assertEqual(error.exception.code, "INVALID_MEASUREMENT_STATUS")
            import json

            sent = json.loads((directory / "request.json").read_text())
            self.assertEqual(
                set(sent["settings"]), {"repair", "wallPercentile", "overhangAngleDeg"}
            )
            # !137: an absolute monotonic deadline outside the hashed settings
            self.assertIsInstance(sent["deadline"], float)
            self.assertNotIn("execution", sent)
            self.assertLessEqual(
                sent["deadline"], time.monotonic() + 300 - ANALYZER_RESERVE_SECONDS
            )

        self.invoke("MM", check)

    def test_too_little_time_after_upload_reserve_is_not_measured(self):
        # !137: a short-budget unmeasured result must not be saved and reused
        with self.assertRaises(WorkerError) as error:
            self.invoke("MM", lambda *_: self.fail("measured"), seconds=110)
        self.assertEqual(error.exception.code, "ANALYSIS_TIME_EXHAUSTED")

    def test_mesh_analyzer_declares_and_requires_the_parent_budget(self):
        import inspect

        from mesh_measurement.analysis_budget import AnalysisDeadlineExceeded

        # child.py passes remaining_seconds only to analyzers that declare it
        params = inspect.signature(mesh_analyzer.analyze).parameters
        self.assertIn("remaining_seconds", params)
        for missing in (None, 0, -1, True, "60"):
            with self.subTest(remaining=missing), self.assertRaises(ValueError):
                mesh_analyzer.analyze(
                    Path("x.stl"), "MM", {}, Path("."), remaining_seconds=missing
                )
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            trimesh.creation.box().export(source)
            settings = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}
            with self.assertRaises(AnalysisDeadlineExceeded):
                mesh_analyzer.analyze(
                    source, "MM", settings, directory, remaining_seconds=1e-9
                )

    def test_inch_child_produces_real_mm_artifact_and_mm_feature_value(self):
        def check(result, directory):
            self.assertTrue((directory / result["outputPath"]).is_file())
            self.assertEqual(result["bboxMm"]["x"], 25.4)
            self.assertEqual(
                result["measurementStatus"]["minFeatureMm"]["state"], "MEASURED"
            )
            self.assertEqual(result["minFeatureMm"], 25.4)
            self.assertIs(validate_measurements(result), result)

        self.invoke("INCH", check)

    def test_large_inch_keeps_basic_measurements_when_wall_range_is_unsupported(self):
        def check(result, directory):
            self.assertIs(validate_measurements(result), result)
            self.assertAlmostEqual(result["bboxMm"]["x"], 762)
            self.assertAlmostEqual(result["volumeMm3"], 30 * 20 * 10 * 25.4**3)
            self.assertGreater(result["surfaceAreaMm2"], 0)
            self.assertIsNone(result["wallThicknessP01Mm"])
            self.assertIsNone(result["wallLocalMinMm"])
            self.assertEqual(
                result["measurementStatus"]["wallLocalMinMm"]["reasonCode"],
                "NUMERIC_RANGE_UNSUPPORTED",
            )
            self.assertTrue((directory / result["outputPath"]).is_file())

        self.invoke("INCH", check, extents=(30, 20, 10))

    def test_backend_and_worker_example_versions_match_real_module(self):
        source = (ROOT / "backend/src/files/analysis-request.ts").read_text(
            encoding="utf-8"
        )
        declarations = [
            line
            for line in source.splitlines()
            if line.startswith("export const ANALYZER_VERSION = ")
        ]
        self.assertEqual(
            declarations, [f"export const ANALYZER_VERSION = '{ANALYZER_VERSION}';"]
        )
        example = (ROOT / ".env.example").read_text(encoding="utf-8")
        self.assertIn(f"WORKER_ANALYZER_VERSION={ANALYZER_VERSION}\n", example)
        self.assertIn(
            "WORKER_ANALYZER=analysis_worker.mesh_analyzer:analyze\n", example
        )

    def check_sample(self, sample_name, expected_version):
        import hashlib
        import json

        sample = ROOT / "docs/ai/samples" / sample_name
        result = json.loads((sample / "result.json").read_text(encoding="utf-8"))
        manifest = json.loads((sample / "manifest.json").read_text(encoding="utf-8"))
        self.assertIs(validate_measurements(result), result)
        self.assertEqual(result["analyzerVersion"], expected_version)
        self.assertEqual(manifest["analyzerVersion"], expected_version)
        self.assertEqual(result["bboxMm"], {"x": 25.4, "y": 25.4, "z": 25.4})
        self.assertEqual(
            hashlib.sha256((sample / result["outputPath"]).read_bytes()).hexdigest(),
            manifest["outputSha256"],
        )
        self.assertEqual(
            hashlib.sha256((sample / manifest["sourceFile"]).read_bytes()).hexdigest(),
            manifest["sourceSha256"],
        )

    def test_archived_v2_sample_still_passes_its_original_contract(self):
        self.check_sample("112-v2", "0.2.0")

    def test_218_v2_sample_still_passes_its_original_contract(self):
        self.check_sample("218-v2", "0.2.1")

    def test_240_v2_sample_still_passes_its_original_contract(self):
        self.check_sample("240-v2", "0.2.2")

    def test_261_v2_sample_still_passes_its_original_contract(self):
        self.check_sample("261-v2", "0.2.3")

    def fine_pin_sample(self, name, version):
        import hashlib
        import json

        sample = ROOT / "docs/ai/samples" / name
        result = json.loads((sample / "result.json").read_text(encoding="utf-8"))
        manifest = json.loads((sample / "manifest.json").read_text(encoding="utf-8"))
        self.assertIs(validate_measurements(result), result)
        self.assertEqual(result["analyzerVersion"], version)
        self.assertEqual(manifest["analyzerVersion"], version)
        self.assertEqual(
            hashlib.sha256((sample / manifest["sourceFile"]).read_bytes()).hexdigest(),
            manifest["sourceSha256"],
        )
        self.assertGreaterEqual(result["wallThicknessP01Mm"], 2.9)
        self.assertGreaterEqual(result["wallLocalMinMm"], 2.9)
        split = result["analysisDiagnostics"]["pinSplit"]
        self.assertEqual((split["state"], split["p01State"]), ("APPLIED", "APPLIED"))
        self.assertLess(split["minimumPinWidthMm"], 0.15)
        return result

    def test_441_fine_pin_sample_measures_the_pin_width(self):
        # SHP-081: 0.15 mm pins. 핀 폭(12각 면 사이 최소 폭)이 미세 피처 전체 최솟값이 된다
        # 보존 샘플: 0.2.6 결과(442에서 0.2.7로 올린 뒤에도 그대로 둔다)
        result = self.fine_pin_sample("441-fine-pin", "0.2.6")
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["state"], "MEASURED"
        )
        self.assertEqual(result["minFeatureMm"], 0.145)
        found = result["analysisDiagnostics"]["globalMinFeature"]
        self.assertEqual(found["source"], "pinWidthMm")

    def test_265_fine_pin_sample_splits_pins_from_the_wall(self):
        import hashlib
        import json

        sample = ROOT / "docs/ai/samples/265-fine-pin"
        result = json.loads((sample / "result.json").read_text(encoding="utf-8"))
        manifest = json.loads((sample / "manifest.json").read_text(encoding="utf-8"))
        self.assertIs(validate_measurements(result), result)
        # 보존 샘플: 0.2.4 결과(미세 피처 NOT_RUN)를 그대로 둔다
        self.assertEqual(result["analyzerVersion"], "0.2.4")
        self.assertEqual(
            hashlib.sha256((sample / manifest["sourceFile"]).read_bytes()).hexdigest(),
            manifest["sourceSha256"],
        )
        # SHP-081: 0.15 mm pins on a 3 mm base. The wall inputs no longer see the
        # pins; the fine-feature status stays NOT_RUN (BE: MIN_FEATURE WARN).
        self.assertGreaterEqual(result["wallThicknessP01Mm"], 2.9)
        self.assertGreaterEqual(result["wallLocalMinMm"], 2.9)
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
        )
        split = result["analysisDiagnostics"]["pinSplit"]
        self.assertEqual((split["state"], split["p01State"]), ("APPLIED", "APPLIED"))
        self.assertLess(split["minimumPinWidthMm"], 0.15)

    def test_archived_v2_sample_passes_real_worker_contract(self):
        self.check_sample("265-v2", "0.2.4")

    def test_441_v2_sample_still_passes_its_original_contract(self):
        self.check_sample("441-v2", "0.2.6")


if __name__ == "__main__":
    unittest.main()
