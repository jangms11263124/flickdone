"""DFM preview judged like the service: proven FAILs, build orientation and fine features."""

from pathlib import Path
import tempfile
import unittest

import _paths  # noqa: F401
import trimesh
from mesh_measurement.feature_settings import FEATURE_VERSION
from nl3d_cpu.dfm_preview import judge, preview
from nl3d_cpu.limits import build_volume_verdict


def inspection(x=20.0, y=20.0, z=10.0):
    return {
        "repairStatus": "NOT_NEEDED",
        "originalDiagnostics": {
            "isWatertight": True,
            "isManifold": True,
            "hasSelfIntersection": False,
        },
        "bboxMm": {"x": x, "y": y, "z": z},
        "overhangRatio": 0.1,
    }


CAVITY = {"hasEnclosedCavity": False}


def feature(
    state="NOT_RUN",
    value=None,
    reason="NO_SUPPORTED_FEATURE_OBSERVATION",
    evidence=None,
):
    """The parts of a mesh_measurement feature result the service reads."""
    status = {"state": state, "reasonCode": reason, "evidence": evidence}
    return {"minFeatureMm": value, "measurementStatus": {"minFeatureMm": status}}


def absence(**changes):
    """Absence evidence as mesh_measurement feature_absence writes it."""
    return {
        "profileId": "test-profile",
        "inspectionCompleted": True,
        "scopeSupported": True,
        "detectedCount": 0,
        **changes,
    }


FEATURE = feature()


def wall_check(p01, local):
    result = judge(
        inspection(),
        {"wallThicknessP01Mm": p01, "localWallInspection": local},
        CAVITY,
        FEATURE,
        0.6,
    )
    return result, next(c for c in result["checks"] if c["ruleCode"] == "MIN_WALL")


def feature_check(measurement):
    result = judge(inspection(), {}, CAVITY, measurement, 0.6)
    return result, next(c for c in result["checks"] if c["ruleCode"] == "MIN_FEATURE")


class DfmPreviewTests(unittest.TestCase):
    def test_p01_fail_stands_when_the_local_check_did_not_finish(self):
        result, wall = wall_check(0.25, {"state": "FAILED"})
        self.assertEqual(wall["verdict"], "FAIL")
        self.assertEqual(result["verdict"], "FAIL")
        result, wall = wall_check(0.5, {"state": "FAILED"})
        self.assertEqual(wall["verdict"], "UNMEASURED")
        self.assertEqual(result["verdict"], "PASS")
        _, wall = wall_check(0.9, {"state": "PROBED", "minimumObservedMm": 0.55})
        self.assertEqual((wall["verdict"], wall["measured"]), ("WARN", 0.55))

    def test_build_volume_matches_the_service_orientation_rule(self):
        cases = {
            (40, 150, 20): "PASS",  # x and y may swap without turning the model over
            (210, 100, 50): "WARN",  # fits only standing on its side
            (210, 210, 10): "FAIL",
        }
        for extents, verdict in cases.items():
            with self.subTest(extents=extents):
                self.assertEqual(build_volume_verdict(extents), verdict)
                check = judge(inspection(*extents), {}, CAVITY, FEATURE, 0.6)["checks"][
                    0
                ]
                self.assertEqual(check["verdict"], verdict)

    def test_min_feature_is_judged_only_when_measured_like_the_service(self):
        # backend dfm-rules.ts checkMinFeature: WARN only below 0.3 (0.3 itself passes)
        for value, verdict in ((0.299, "WARN"), (0.3, "PASS"), (0.62, "PASS")):
            with self.subTest(value=value):
                result, check = feature_check(feature("MEASURED", value, None))
                self.assertEqual(
                    (check["verdict"], check["measured"]), (verdict, value)
                )
                self.assertEqual(check["threshold"], 0.3)
                self.assertEqual(result["verdict"], verdict)
                self.assertNotIn("MIN_FEATURE", result["unmeasured"])

    def test_min_feature_stays_unmeasured_where_the_service_holds_it(self):
        # backend min-feature-measurement.ts assessMinFeature: these never reach checkMinFeature
        cases = {
            "NOT_RUN: PARTIAL_FEATURE_SCOPE": feature(reason="PARTIAL_FEATURE_SCOPE"),
            "FAILED: FEATURE_INVALID_MESH": feature(
                "FAILED", reason="FEATURE_INVALID_MESH"
            ),
            "UNAPPROVED_ABSENCE_PROFILE": feature(
                "NONE_DETECTED", reason=None, evidence=absence()
            ),
            "ABSENCE_EVIDENCE_INCOMPLETE": feature(
                "NONE_DETECTED", reason=None, evidence=absence(detectedCount=1)
            ),
            "INVALID_MEASURED_VALUE": feature("MEASURED", 0, None),
            "STATE_VALUE_CONFLICT": feature(value=0.25, reason="PARTIAL_FEATURE_SCOPE"),
        }
        for reason, measurement in cases.items():
            with self.subTest(reason=reason):
                result, check = feature_check(measurement)
                self.assertEqual(check["verdict"], "UNMEASURED")
                self.assertNotIn("measured", check)
                self.assertEqual(check["note"], f"미세 피처 측정 미완료({reason})")
                self.assertIn("MIN_FEATURE", result["unmeasured"])
                self.assertEqual(result["verdict"], "PASS")

    def test_a_thin_pin_seen_by_the_partial_measurement_is_not_warned(self):
        # 110 sees the 0.25mm pin but leaves minFeatureMm NOT_RUN (PARTIAL_FEATURE_SCOPE);
        # the service then holds MIN_FEATURE, so the preview must not WARN on it either.
        body = trimesh.creation.box(extents=(20, 20, 6))
        pin = trimesh.creation.box(extents=(0.25, 0.25, 3))
        pin.apply_translation((0, 0, 4.5))
        mesh = trimesh.boolean.union([body, pin], engine="manifold")
        with tempfile.TemporaryDirectory() as tmp:
            stl = Path(tmp) / "pin.stl"
            mesh.export(stl)
            result = preview(stl, Path(tmp) / "checker", 0.6)
        check = next(c for c in result["checks"] if c["ruleCode"] == "MIN_FEATURE")
        self.assertEqual(check["verdict"], "UNMEASURED")
        self.assertEqual(
            check["note"], "미세 피처 측정 미완료(NOT_RUN: PARTIAL_FEATURE_SCOPE)"
        )
        self.assertEqual(result["analyzers"]["feature"], FEATURE_VERSION)


if __name__ == "__main__":
    unittest.main()
