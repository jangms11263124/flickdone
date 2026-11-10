"""S15P31D110-318: `analysisDiagnostics.pinSplit` is a BE contract now.

BE decides whether MIN_FEATURE needs the customer's acknowledgement from the
pin split states (not the width). These tests fail when a field, a state name or
a state combination changes, so the change has to go through BE first.
"""

import json
from pathlib import Path
import tempfile
import time
import unittest

import trimesh

from mesh_measurement.analysis_budget import AnalysisBudget
from mesh_measurement.integrated_analysis import ANALYZER_VERSION, analyze_file
from tests.test_wall_pins import polygon, rectangle, stepped
from tools.cavity_fixtures import closed_box
from tools.pinsplit_cases import NO_PIN_REMOVED, SETTINGS, be_feature_class

ROOT = Path(__file__).resolve().parents[3]
SAMPLE = ROOT / "docs/ai/samples/318-pinsplit/official-100.json"

SUMMARY_KEYS = {"state", "reasonCode", "pinFaceCount", "minimumPinWidthMm", "p01State"}
# Local stage. None = the local wall never reached the split (NOT_RUN, FAILED,
# face limit, split disabled).
LOCAL_STATES = {None, "NOT_NEEDED", "NO_PIN", "ABANDONED", "APPLIED"}
LOCAL_ABANDON_REASONS = {
    "PIN_TIME_LIMIT",
    "PIN_CANDIDATE_LIMIT",
    "PIN_WITNESS_MISMATCH",
    "NO_WALL_LEFT",
}
P01_STATES = {"NOT_APPLIED", "NOT_NEEDED", "ABANDONED", "APPLIED"}


def run(mesh):
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / "source.stl"
        mesh.export(source)
        result = analyze_file(
            source,
            "MM",
            SETTINGS,
            Path(folder),
            budget=AnalysisBudget(time.monotonic() + 120),
        )
    return result["analysisDiagnostics"]["pinSplit"]


def assert_contract(test, split):
    test.assertEqual(set(split), SUMMARY_KEYS)
    test.assertIn(split["state"], LOCAL_STATES)
    test.assertIn(split["p01State"], P01_STATES)
    if split["state"] == "ABANDONED":
        test.assertIn(split["reasonCode"], LOCAL_ABANDON_REASONS)
    else:
        test.assertIsNone(split["reasonCode"])
    if split["state"] != "APPLIED":
        # The P01 split only receives the classifier after a local APPLIED.
        test.assertEqual(split["p01State"], "NOT_APPLIED")
        test.assertEqual(split["pinFaceCount"], 0)
        test.assertIsNone(split["minimumPinWidthMm"])
    else:
        test.assertGreater(split["pinFaceCount"], 0)
        width = split["minimumPinWidthMm"]
        test.assertTrue(width is None or width > 0)


class PinSplitContractTests(unittest.TestCase):
    def test_states_and_be_class_for_each_reachable_case(self):
        cases = [
            # (shape, local state, p01 state, BE handling)
            (
                trimesh.creation.box(extents=(4, 2, 1)),
                "NOT_NEEDED",
                "NOT_APPLIED",
                "NOTICE_NO_ACK",
            ),
            # A 0.25 mm plate is a wall: MIN_WALL judges it, nothing is removed.
            (stepped(rectangle(0.25, 4)), "NO_PIN", "NOT_APPLIED", "NOTICE_NO_ACK"),
            (stepped(polygon(0.2)), "APPLIED", "APPLIED", "WARN_ACK_PIN_BELOW_LIMIT"),
            # The whole part is a pin: the wall values stay (MIN_WALL as before).
            (
                trimesh.creation.cylinder(radius=0.1, height=0.25, sections=24),
                "ABANDONED",
                "NOT_APPLIED",
                "NOTICE_NO_ACK",
            ),
            # An enclosed cavity stops the local wall before the split.
            (closed_box(), None, "NOT_APPLIED", "WARN_ACK_UNKNOWN"),
        ]
        for mesh, state, p01, handling in cases:
            with self.subTest(state=state):
                split = run(mesh)
                assert_contract(self, split)
                self.assertEqual(split["state"], state)
                self.assertEqual(split["p01State"], p01)
                self.assertEqual(be_feature_class(split, 0.3), handling)

    def test_recorded_pin_width_is_near_the_pin_between_flats(self):
        # 24-gon pin of 0.2 mm between flats: the record is near that, never 0.
        width = run(stepped(polygon(0.2)))["minimumPinWidthMm"]
        self.assertGreater(width, 0.15)
        self.assertLess(width, 0.3)

    def test_reference_be_rule_is_conservative_outside_the_list(self):
        self.assertEqual(
            NO_PIN_REMOVED, {"NOT_NEEDED", "NO_PIN", "ABANDONED", "NOT_APPLIED"}
        )
        unknown = [
            None,
            {},
            {"state": None, "p01State": "NOT_APPLIED"},
            {"state": "NOT_NEEDED"},
            {"state": "NOT_NEEDED", "p01State": None},
            {"state": "SOMETHING_NEW", "p01State": "NOT_APPLIED"},
        ]
        for summary in unknown:
            with self.subTest(summary=summary):
                self.assertEqual(be_feature_class(summary, 0.3), "WARN_ACK_UNKNOWN")
        applied = {"state": "APPLIED", "p01State": "NOT_NEEDED"}
        for width, handling in (
            (0.2, "WARN_ACK_PIN_BELOW_LIMIT"),
            (0.3, "WARN_ACK_PIN_UNSIZED"),
            (0.35, "WARN_ACK_PIN_UNSIZED"),
            (None, "WARN_ACK_PIN_UNSIZED"),
        ):
            with self.subTest(width=width):
                summary = dict(applied, minimumPinWidthMm=width)
                self.assertEqual(be_feature_class(summary, 0.3), handling)

    def test_official_sample_matches_the_contract(self):
        data = json.loads(SAMPLE.read_text(encoding="utf-8"))
        self.assertEqual(data["analyzerVersion"], ANALYZER_VERSION)
        self.assertEqual(len(data["cases"]), 100)
        counts = {}
        for row in data["cases"]:
            assert_contract(self, row["pinSplit"])
            self.assertEqual(
                row["beFeatureClass"],
                be_feature_class(row["pinSplit"], data["featureLimitMm"]),
            )
            counts[row["beFeatureClass"]] = counts.get(row["beFeatureClass"], 0) + 1
            if row["category"] == "dfm_fine_feature":
                self.assertEqual(row["beFeatureClass"], "WARN_ACK_PIN_BELOW_LIMIT")
        self.assertEqual(
            counts,
            {
                "NOTICE_NO_ACK": 92,
                "WARN_ACK_PIN_BELOW_LIMIT": 4,
                "WARN_ACK_UNKNOWN": 4,
            },
        )


if __name__ == "__main__":
    unittest.main()
