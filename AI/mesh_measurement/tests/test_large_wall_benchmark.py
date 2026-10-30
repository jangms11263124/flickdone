"""The benchmark must accept loader Scenes and retain incomplete denominators."""

from pathlib import Path
import tempfile
import unittest

import trimesh

from tools.benchmark_large_wall import child, summarize


class LargeWallBenchmarkTests(unittest.TestCase):
    def test_real_stl_scene_loader_produces_complete_evidence_without_mutation(self):
        policy = (
            Path(__file__).resolve().parents[2] / "ai_mvp/assets/pricing-policy.json"
        )
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "box.stl"
            data = trimesh.creation.box(extents=(20, 20, 0.5)).export(file_type="stl")
            source.write_bytes(data)
            result = child(source, 100_000, 2, policy)
            self.assertEqual(source.read_bytes(), data)
        self.assertTrue(result["completed"])
        self.assertEqual(result["inputTriangleCount"], 12)
        self.assertEqual(result["local"]["probeCount"], 84)
        self.assertEqual(result["local"]["state"], "PROBED")
        self.assertFalse(result["wallGroundTruthAvailable"])

    def test_partial_run_keeps_planned_and_process_failures_separate(self):
        report = {
            "planned": 6,
            "results": [{"result": {"completed": False}}],
            "runError": "INTERRUPTED",
        }
        summarize(report)
        self.assertEqual(report["executed"], 1)
        self.assertEqual(report["unexecuted"], 5)
        self.assertEqual(report["processFailures"], 1)
        self.assertEqual(report["completion"], "INCOMPLETE")
        self.assertIsNone(report["accuracy"])

    def test_incomplete_local_measurements_stay_in_review_denominator(self):
        result = {
            "completed": True,
            "exitCode": 0,
            "local": {"state": "NOT_RUN"},
            "materialReviewReferences": {
                "GREY": {"reviewReasons": ["ANALYSIS_FAILED"]}
            },
        }
        report = {"planned": 1, "results": [{"result": result}]}
        summarize(report)
        self.assertEqual(report["localProbed"], 0)
        self.assertEqual(report["localNotRun"], 1)
        self.assertEqual(
            report["uncertainByMaterial"]["GREY"],
            {"count": 0, "evaluated": 1, "probed": 0},
        )
