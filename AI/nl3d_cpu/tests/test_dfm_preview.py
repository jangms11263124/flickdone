"""DFM preview judged like the service: proven FAILs and build orientation (MR !125 review)."""

import unittest

import _paths  # noqa: F401
from nl3d_cpu.dfm_preview import judge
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


def wall_check(p01, local):
    result = judge(
        inspection(),
        {"wallThicknessP01Mm": p01, "localWallInspection": local},
        CAVITY,
        0.6,
    )
    return result, next(c for c in result["checks"] if c["ruleCode"] == "MIN_WALL")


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
                check = judge(inspection(*extents), {}, CAVITY, 0.6)["checks"][0]
                self.assertEqual(check["verdict"], verdict)


if __name__ == "__main__":
    unittest.main()
