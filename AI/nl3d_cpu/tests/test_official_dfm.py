"""The stage judges its result with the quote's analyzer and rules (official_dfm.py).

Each case below is a place where the partial preview and the quote used to disagree.
"""

import copy
from pathlib import Path
import re
import tempfile
import time
import unittest
from unittest import mock

import _paths  # noqa: F401
from fixtures import box
from mesh_measurement.measurement import MeasurementError
from nl3d_cpu import official_dfm
from nl3d_cpu.dfm_preview import DfmRules
from nl3d_cpu.official_dfm import OFFICIAL_SETTINGS, judge, preview
from nl3d_cpu import stage
from nl3d_cpu.official_dfm import ANALYSIS_SECONDS
from nl3d_cpu.stage import StageRequest, analysis_seconds, thin_only

BACKEND_REQUEST = (
    Path(__file__).resolve().parents[3] / "backend/src/files/analysis-request.ts"
)


def orientations(x, y, z, overhang=(0.1, 0.1, 0.1, 0.1, 0.1, 0.1)):
    """Six orientations with the bbox each one gives (build-orientation.ts axes)."""
    boxes = {
        "ORIGINAL": (x, y, z),
        "ROT_X_180": (x, y, z),
        "ROT_X_90": (x, z, y),
        "ROT_X_270": (x, z, y),
        "ROT_Y_90": (z, y, x),
        "ROT_Y_270": (z, y, x),
    }
    return [
        {"code": code, "bboxMm": dict(zip("xyz", dims)), "overhangRatio": ratio}
        for (code, dims), ratio in zip(boxes.items(), overhang)
    ]


def analysis(**changes):
    """An integrated analyzer result of a clean 20 x 20 x 10 mm part (the fields judged)."""
    base = {
        "measuredTarget": "ORIGINAL",
        "repairStatus": "NOT_NEEDED",
        "bboxMm": {"x": 20.0, "y": 20.0, "z": 10.0},
        "orientations": orientations(20.0, 20.0, 10.0),
        "overhangRatio": 0.1,
        "isWatertight": True,
        "isManifold": True,
        "hasSelfIntersection": False,
        "hasEnclosedCavity": False,
        "wallThicknessP01Mm": 2.0,
        "wallLocalMinMm": 1.5,
        "minFeatureMm": 1.5,
        "measurementStatus": {
            "schemaVersion": 2,
            "minFeatureMm": {"state": "MEASURED", "reasonCode": None},
            "wallLocalMinMm": {
                "state": "PROBED",
                "reasonCode": None,
                "excludedObservation": None,
            },
        },
        "analysisDiagnostics": {"pinSplit": None},
    }
    result = copy.deepcopy(base)
    for path, value in changes.items():
        target = result
        *parents, last = path.split("__")
        for key in parents:
            target = target[key]
        target[last] = value
    return result


def verdicts(dfm):
    return {c["ruleCode"]: c["verdict"] for c in dfm["checks"]}


class JudgeLikeTheQuoteTests(unittest.TestCase):
    def test_a_clean_part_passes_every_rule(self):
        dfm = judge(analysis(), 0.6)
        self.assertEqual(set(verdicts(dfm).values()), {"PASS"})
        self.assertEqual(dfm["verdict"], "PASS")
        self.assertEqual(dfm["unmeasured"], [])

    def test_a_feature_outside_the_automatic_scope_is_a_warn_not_pending(self):
        # The quote shows a WARN without a value (S15P31D110-243); the partial preview
        # called it unmeasured and the customer only met the warning in the quote.
        dfm = judge(
            analysis(
                minFeatureMm=None,
                measurementStatus__minFeatureMm={
                    "state": "NOT_RUN",
                    "reasonCode": "PARTIAL_FEATURE_SCOPE",
                },
            ),
            0.6,
        )
        self.assertEqual(verdicts(dfm)["MIN_FEATURE"], "WARN")
        self.assertNotIn("MIN_FEATURE", dfm["unmeasured"])

    def test_a_short_excluded_observation_is_a_wall_notice(self):
        status = {
            "state": "PROBED",
            "reasonCode": None,
            "excludedObservation": {"minimumMm": 0.2},
        }
        dfm = judge(analysis(measurementStatus__wallLocalMinMm=status), 0.6)
        wall = next(c for c in dfm["checks"] if c["ruleCode"] == "MIN_WALL")
        self.assertEqual(wall["verdict"], "WARN")
        self.assertEqual(wall["wallNotice"], "EXCLUDED_SHORT")
        self.assertEqual(wall["measured"], 1.5)
        # The wall itself meets the minimum: no second grid pass for it.
        self.assertFalse(thin_only(dfm))

    def test_a_thin_wall_still_asks_for_the_repair_pass(self):
        dfm = judge(analysis(wallLocalMinMm=0.5), 0.6)
        self.assertEqual(verdicts(dfm)["MIN_WALL"], "WARN")
        self.assertTrue(thin_only(dfm))

    def test_the_overhang_of_the_build_orientation_is_judged(self):
        # A 150 x 150 mm footprint does not fit the 200 x 125 mm plate; the quote stands it on
        # a side (lowest height first, then X_UP before Y_UP: ROT_Y_90) and judges the
        # overhang there, not in the original orientation.
        dfm = judge(
            analysis(
                bboxMm={"x": 150.0, "y": 150.0, "z": 100.0},
                orientations=orientations(
                    150.0, 150.0, 100.0, overhang=(0.1, 0.1, 0.2, 0.2, 0.45, 0.4)
                ),
                overhangRatio=0.1,
            ),
            0.6,
        )
        build = next(c for c in dfm["checks"] if c["ruleCode"] == "BUILD_VOLUME")
        overhang = next(c for c in dfm["checks"] if c["ruleCode"] == "OVERHANG")
        self.assertEqual(build["verdict"], "WARN")
        self.assertEqual(build["orientation"], "ROT_Y_90")
        self.assertEqual(overhang["measured"], 0.45)
        self.assertEqual(overhang["verdict"], "WARN")

    def test_six_orientations_that_do_not_fit_fail(self):
        dfm = judge(
            analysis(
                bboxMm={"x": 220.0, "y": 220.0, "z": 220.0},
                orientations=orientations(220.0, 220.0, 220.0),
            ),
            0.6,
        )
        self.assertEqual(verdicts(dfm)["BUILD_VOLUME"], "FAIL")
        self.assertEqual(dfm["verdict"], "FAIL")

    def test_an_unfinished_local_wall_keeps_only_a_proven_fail(self):
        unfinished = {"state": "NOT_RUN", "reasonCode": "LOCAL_WALL_TIME_LIMIT"}
        for p01, expected in ((0.3, "FAIL"), (2.0, "UNMEASURED")):
            with self.subTest(p01=p01):
                dfm = judge(
                    analysis(
                        wallThicknessP01Mm=p01,
                        wallLocalMinMm=None,
                        measurementStatus__wallLocalMinMm=unfinished,
                    ),
                    0.6,
                )
                self.assertEqual(verdicts(dfm)["MIN_WALL"], expected)

    def test_a_repaired_mesh_is_a_warn_and_an_unrepaired_one_fails(self):
        repaired = judge(
            analysis(repairStatus="SUCCEEDED", measuredTarget="REPAIRED"), 0.6
        )
        self.assertEqual(verdicts(repaired)["MESH_ERROR"], "WARN")
        failed = judge(analysis(repairStatus="FAILED"), 0.6)
        self.assertEqual(verdicts(failed)["MESH_ERROR"], "FAIL")

    def test_the_material_minimum_and_policy_rules_are_used(self):
        thick = DfmRules(min_wall_fail_mm=0.4, overhang_warn_ratio=0.05)
        dfm = judge(analysis(wallLocalMinMm=0.7), 0.8, thick)
        self.assertEqual(verdicts(dfm)["MIN_WALL"], "WARN")
        self.assertEqual(verdicts(dfm)["OVERHANG"], "WARN")


class OfficialAnalyzerTests(unittest.TestCase):
    def test_settings_match_what_the_backend_sends_for_generated_results(self):
        text = BACKEND_REQUEST.read_text(encoding="utf-8")
        base = re.search(r"ANALYSIS_SETTINGS = \{(.*?)\} as const", text, re.S)
        display = re.search(
            r"DISPLAY_PREVIEW_SETTINGS = \{(.*?)\} as const", text, re.S
        )
        pairs = dict(re.findall(r"(\w+): ([\w.]+)", base.group(1)))
        pairs.update(re.findall(r"(\w+): ([\w.]+)", display.group(1)))
        expected = {
            key: (value == "true") if value in ("true", "false") else float(value)
            for key, value in pairs.items()
        }
        self.assertEqual(OFFICIAL_SETTINGS, expected)

    def test_a_real_part_is_measured_by_the_integrated_analyzer(self):
        with tempfile.TemporaryDirectory() as folder:
            stl = Path(folder) / "result.stl"
            box(20.0, 20.0, 10.0).export(stl)
            dfm = preview(stl, 0.6, workdir=Path(folder))
            self.assertEqual(dfm["source"], "official")
            self.assertEqual(dfm["verdict"], "PASS")
            self.assertEqual(dfm["unmeasured"], [])
            self.assertEqual(dfm["analysis"]["settings"], OFFICIAL_SETTINGS)
            self.assertEqual(len(dfm["analysis"]["sourceSha256"]), 64)
            # which measurement gave the fine-feature value (it can equal MIN_WALL's)
            self.assertIn("minFeatureSource", dfm["analysis"])

    def test_the_partial_preview_judges_when_the_analyzer_cannot(self):
        with tempfile.TemporaryDirectory() as folder:
            stl = Path(folder) / "result.stl"
            box(20.0, 20.0, 10.0).export(stl)
            with mock.patch.object(
                official_dfm, "analyze", side_effect=MeasurementError("LIMIT_EXCEEDED")
            ):
                dfm = preview(stl, 0.6, workdir=Path(folder))
            self.assertEqual(dfm["source"], "partial")
            self.assertEqual(dfm["fallbackReason"], "LIMIT_EXCEEDED")
            self.assertEqual(dfm["verdict"], "PASS")

    def test_no_integrated_analysis_without_time_for_it(self):
        # Codex 상의: a judgement gets what is left before the job's deadline; under
        # MIN_ANALYSIS_SECONDS the partial preview judges at once
        with tempfile.TemporaryDirectory() as folder:
            stl = Path(folder) / "result.stl"
            box(20.0, 20.0, 10.0).export(stl)
            # MR !484 P4: the analyzer can overrun a 30-70 s budget (it checks only between its
            # stages), and generated results took up to 70.8 s, so under 75 s it is not started
            for seconds in (5.0, 70.0):
                with mock.patch.object(official_dfm, "analyze") as analyze:
                    dfm = preview(stl, 0.6, workdir=Path(folder), seconds=seconds)
                analyze.assert_not_called()
                self.assertEqual(dfm["source"], "partial")
                self.assertEqual(dfm["fallbackReason"], "TIME_BUDGET")
            with mock.patch.object(
                official_dfm, "analyze", side_effect=TimeoutError
            ) as analyze:
                preview(stl, 0.6, workdir=Path(folder), seconds=75.0)
            analyze.assert_called_once()


class AnalysisBudgetTests(unittest.TestCase):
    def request(self, deadline):
        return StageRequest(Path("x.glb"), "GPU_BAKED", {}, deadline=deadline)

    def test_budget_follows_the_job_deadline(self):
        self.assertEqual(analysis_seconds(self.request(None)), ANALYSIS_SECONDS)
        now = time.monotonic()
        # far deadline: the analyzer's own cap
        self.assertEqual(analysis_seconds(self.request(now + 3600)), ANALYSIS_SECONDS)
        # 150 s left: 150 - 60 s kept for the fallback and writing
        self.assertAlmostEqual(
            analysis_seconds(self.request(now + 150)), 90.0, delta=1.0
        )
        # past the reserve: no time, never negative
        self.assertEqual(analysis_seconds(self.request(now + 30)), 0.0)

    def test_the_stage_passes_the_budget_to_each_judgement(self):
        with tempfile.TemporaryDirectory() as folder:
            report = mock.Mock(thickened_mm3=0, fit_factor=1.0, path="voxel")
            report.input_watertight = True
            report.cavity_filled_mm3 = 0
            request = self.request(time.monotonic() + 100)
            dfm = judge(analysis(), 0.6)
            with mock.patch.object(stage, "preview", return_value=dfm) as call:
                stage.judge(box(), Path(folder), request, report, {})
            seconds = call.call_args.kwargs["seconds"]
            self.assertLess(seconds, 41.0)
            self.assertGreater(seconds, 30.0)


if __name__ == "__main__":
    unittest.main()
