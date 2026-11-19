"""핀·단독 막대·얇은 판의 PASS/WARN/FAIL 경계 (실제 통합 분석기, 재질 STD_GREY).

고정 STL은 tools/pin_boundary_cases.py make로 만들었다. 판정은 BE 규칙의 기준값만
옮겨 와 측정값이 어느 구간에 드는지 본다. 실제 BE 판정은
backend/src/dfm/pin-boundary.spec.ts가 같은 모양의 분석 결과로 확인한다.
"""

from pathlib import Path
import unittest

import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.local_wall import inspect_local_wall
from mesh_measurement.wall_settings import WallSettings
from tools.pin_boundary_cases import CASES, analyze

FIXTURES = Path(__file__).parent / "fixtures" / "pin_boundary"
WALL_FAIL_MM, WALL_WARN_MM, FEATURE_WARN_MM = 0.4, 0.6, 0.3  # STD_GREY


def wall_verdict(result):
    # BE MIN_WALL: min(P01, 인정 국소값)
    value = min(result["wallThicknessP01Mm"], result["wallLocalMinMm"])
    if value < WALL_FAIL_MM:
        return "FAIL"
    return "WARN" if value < WALL_WARN_MM else "PASS"


def feature_verdict(result):
    return "WARN" if result["minFeatureMm"] < FEATURE_WARN_MM else "PASS"


class PinBoundaryVerdictTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.results = {name: analyze(FIXTURES / f"{name}.stl") for name in CASES}

    def test_every_case_lands_in_its_expected_band(self):
        for name, (_, _, overall, wall, feature) in CASES.items():
            with self.subTest(name=name):
                result = self.results[name]
                self.assertEqual(
                    result["measurementStatus"]["minFeatureMm"]["state"], "MEASURED"
                )
                got = (wall_verdict(result), feature_verdict(result))
                self.assertEqual(got, (wall, feature))
                worst = "FAIL" if "FAIL" in got else "WARN" if "WARN" in got else "PASS"
                self.assertEqual(worst, overall)

    def test_pin_on_a_body_leaves_the_wall_and_is_judged_as_a_feature(self):
        for width in ("0.20", "0.29", "0.31", "0.50"):
            with self.subTest(width=width):
                result = self.results[f"pin-on-block-w{width}"]
                split = result["analysisDiagnostics"]["pinSplit"]
                self.assertEqual(split["state"], "APPLIED")
                self.assertEqual(result["wallLocalMinMm"], 3.0)  # 상자 두께
                self.assertAlmostEqual(
                    split["minimumPinWidthMm"], float(width), delta=0.002
                )

    def test_rod_without_a_body_is_the_part_itself_and_stays_a_wall(self):
        for width in ("0.20", "0.39", "0.41", "0.59"):
            with self.subTest(width=width):
                result = self.results[f"lone-rod-w{width}"]
                split = result["analysisDiagnostics"]["pinSplit"]
                self.assertEqual(split["state"], "NO_PIN")
                self.assertAlmostEqual(
                    result["wallLocalMinMm"], float(width), delta=0.002
                )

    def test_chord_split_measured_a_lone_rod_along_its_length(self):
        # 0.2.7(chord)은 옆면을 핀으로 빼고 양 끝면에서 막대 길이를 벽으로 쟀다(MR !447 리뷰)
        mesh = trimesh.load(FIXTURES / "lone-rod-w0.20.stl", force="mesh")
        inspection = inspect_geometry(mesh, "MM", InspectionSettings(repair=False))
        chord = inspect_local_wall(
            mesh, inspection, WallSettings(pin_split_mode="chord")
        )
        skeleton = inspect_local_wall(mesh, inspection, WallSettings())
        self.assertEqual(chord["pinSplit"]["state"], "APPLIED")
        self.assertAlmostEqual(chord["minimumObservedMm"], 7.0, delta=0.002)
        self.assertEqual(skeleton["pinSplit"]["state"], "NO_PIN")
        self.assertAlmostEqual(skeleton["minimumObservedMm"], 0.2, delta=0.002)


if __name__ == "__main__":
    unittest.main()
