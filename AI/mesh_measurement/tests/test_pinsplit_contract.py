"""S15P31D110-318: `analysisDiagnostics.pinSplit` is a BE contract now.

BE decides whether MIN_FEATURE needs the customer's acknowledgement from the
pin split states (not the width). These tests fail when a field, a state name or
a state combination changes, so the change has to go through BE first.
"""

from dataclasses import replace
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import trimesh

from mesh_measurement import local_wall, wall_pin_skeleton, wall_pins
from mesh_measurement.analysis_budget import AnalysisBudget
from mesh_measurement.integrated_analysis import analyze_file
from mesh_measurement.wall_settings import WallSettings
from tests.test_wall_pins import polygon, rectangle, stepped
from tools.cavity_fixtures import closed_box
from tools.pinsplit_cases import NO_PIN_REMOVED, SETTINGS, be_feature_class

ROOT = Path(__file__).resolve().parents[3]
SAMPLE = ROOT / "docs/ai/samples/318-pinsplit/official-100.json"

SUMMARY_KEYS = {
    "state",
    "reasonCode",
    "pinFaceCount",
    "minimumPinWidthMm",
    "p01State",
    # P01 핀 분리를 포기한 사유. BE가 시간·후보 상한이면 운영자 검토(COMPLEX_MODEL)로 보낸다
    "p01Reason",
}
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


def analyze(mesh, **wall):
    """Real integrated analysis; `wall` overrides WallSettings for this run."""
    settings = replace(WallSettings(), **wall)
    with (
        tempfile.TemporaryDirectory() as folder,
        patch("mesh_measurement.integrated_analysis.WallSettings", lambda: settings),
    ):
        source = Path(folder) / "source.stl"
        mesh.export(source)
        return analyze_file(
            source,
            "MM",
            SETTINGS,
            Path(folder),
            budget=AnalysisBudget(time.monotonic() + 120),
        )


def run(mesh, **wall):
    return analyze(mesh, **wall)["analysisDiagnostics"]["pinSplit"]


def separate_bodies():
    a = trimesh.creation.box(extents=[2, 2, 2])
    b = a.copy()
    b.apply_translation([4, 0, 0])
    return trimesh.util.concatenate([a, b])


def wall_inputs(result):
    """Everything BE reads for MIN_WALL (values, witnesses, excluded observation)."""
    return {
        "wallThicknessP01Mm": result["wallThicknessP01Mm"],
        "wallLocalMinMm": result["wallLocalMinMm"],
        "status": result["measurementStatus"]["wallLocalMinMm"],
    }


def assert_contract(test, split, *, recorded=False):
    """recorded: 0.2.4에 기록한 표본. p01Reason은 그 뒤에 더해 표본에는 없다."""
    test.assertEqual(
        set(split), SUMMARY_KEYS - {"p01Reason"} if recorded else SUMMARY_KEYS
    )
    test.assertIn(split["state"], LOCAL_STATES)
    test.assertIn(split["p01State"], P01_STATES)
    if split["state"] == "ABANDONED":
        test.assertIn(split["reasonCode"], LOCAL_ABANDON_REASONS)
    else:
        test.assertIsNone(split["reasonCode"])
    if recorded:
        pass
    elif split["p01State"] == "ABANDONED":
        test.assertIn(split["p01Reason"], LOCAL_ABANDON_REASONS)
    else:
        test.assertIsNone(split["p01Reason"])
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
            # The centreline split (default since wall-0.5.3) sees no body to stand
            # on and calls it NO_PIN; the chord split abandons (NO_WALL_LEFT).
            (
                trimesh.creation.cylinder(radius=0.1, height=0.25, sections=24),
                "NO_PIN",
                "NOT_APPLIED",
                "NOTICE_NO_ACK",
            ),
            (
                trimesh.creation.cylinder(radius=0.1, height=0.25, sections=24),
                "ABANDONED",
                "NOT_APPLIED",
                "NOTICE_NO_ACK",
                {"pin_split_mode": "chord"},
            ),
            # Verified cavity walls can now be probed; disconnected parts cannot.
            (closed_box(), "NOT_NEEDED", "NOT_APPLIED", "NOTICE_NO_ACK"),
            (separate_bodies(), None, "NOT_APPLIED", "WARN_ACK_UNKNOWN"),
        ]
        for mesh, state, p01, handling, *wall in cases:
            with self.subTest(state=state, wall=wall):
                split = run(mesh, **(wall[0] if wall else {}))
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
        # 기록 당시 버전. 440·441은 핀 분리를 바꾸지 않아 이 핀 분리 요약은 그대로 맞다
        self.assertEqual(data["analyzerVersion"], "0.2.4")
        self.assertEqual(len(data["cases"]), 100)
        counts = {}
        for row in data["cases"]:
            assert_contract(self, row["pinSplit"], recorded=True)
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


class AbandonedKeepsPinsInWallTests(unittest.TestCase):
    """ABANDONED = the split changed nothing BE reads: pins stay in MIN_WALL.

    Each reason is compared with the same file analysed with the split turned
    off (the 0.2.3 wall behaviour), after report rounding, field by field.
    """

    def assert_same_as_split_off(self, mesh, reason, **wall):
        abandoned = analyze(mesh, **wall)
        split = abandoned["analysisDiagnostics"]["pinSplit"]
        assert_contract(self, split)
        self.assertEqual((split["state"], split["reasonCode"]), ("ABANDONED", reason))
        self.assertEqual(split["p01State"], "NOT_APPLIED")
        status = abandoned["measurementStatus"]["wallLocalMinMm"]
        self.assertEqual(status["state"], "PROBED")
        self.assertEqual(
            wall_inputs(abandoned), wall_inputs(analyze(mesh, pin_split=False))
        )
        # The 0.2 mm pin is still the reported wall minimum: MIN_WALL FAIL (< 0.4).
        self.assertLess(abandoned["wallLocalMinMm"], 0.3)
        self.assertEqual(be_feature_class(split, 0.3), "NOTICE_NO_ACK")

    def test_time_limit(self):
        def late(*args, **kwargs):
            raise wall_pins.PinSplitAbandoned("PIN_TIME_LIMIT")

        # centreline split (default): the deadline check inside the climb
        with patch.object(wall_pin_skeleton, "climb", side_effect=late):
            self.assert_same_as_split_off(stepped(polygon(0.2)), "PIN_TIME_LIMIT")
        with patch.object(wall_pins, "pin_probes", side_effect=late):
            self.assert_same_as_split_off(
                stepped(polygon(0.2)), "PIN_TIME_LIMIT", pin_split_mode="chord"
            )

    def test_candidate_limit(self):
        self.assert_same_as_split_off(
            stepped(polygon(0.2)), "PIN_CANDIDATE_LIMIT", pin_candidate_limit=1
        )

    def test_witness_mismatch(self):
        # A 0.5 mm base is a wall below the 0.6 mm cutoff, so its stored
        # witness is cast again (a base of 1 mm never needs that).
        original = local_wall._probe_again

        def moved(*args):
            value, witness, refinement = original(*args)
            return value + 0.01, witness, refinement

        with patch.object(local_wall, "_probe_again", side_effect=moved):
            self.assert_same_as_split_off(
                stepped(polygon(0.2), base=0.5), "PIN_WITNESS_MISMATCH"
            )

    def test_no_wall_left(self):
        # chord split only: the centreline split needs a body for a pin root, so
        # a part that is one pin stays NO_PIN with the same wall values
        pin = trimesh.creation.cylinder(radius=0.1, height=0.25, sections=24)
        self.assert_same_as_split_off(pin, "NO_WALL_LEFT", pin_split_mode="chord")

    def test_split_record_exists_only_after_a_probed_local_wall(self):
        # The split runs only after accepted probes (state PROBED). A NOT_RUN or
        # FAILED local wall, or a disabled split, carries no record: state null.
        cases = (
            (separate_bodies(), {}, "NOT_RUN"),
            (stepped(polygon(0.2)), {"pin_split": False}, "PROBED"),
        )
        for mesh, wall, local_state in cases:
            with self.subTest(local_state=local_state):
                result = analyze(mesh, **wall)
                split = result["analysisDiagnostics"]["pinSplit"]
                self.assertEqual(
                    result["measurementStatus"]["wallLocalMinMm"]["state"], local_state
                )
                self.assertIsNone(split["state"])
                self.assertEqual(be_feature_class(split, 0.3), "WARN_ACK_UNKNOWN")


if __name__ == "__main__":
    unittest.main()
