"""수치 보호 해상도 이하 거리: 인정 표본일 때만 국소 벽 전체가 실패한다 (211 남은 일).

환기구가 있는 얇은 껍질에서 구멍 테두리를 스친 제외 표본 몇 개가 해상도 이하로 나와, 인정 최솟값이
정상(0.8mm)인데도 국소 벽이 WALL_BELOW_NUMERIC_RESOLUTION으로 실패해 판정이 없어졌다.
"""

import unittest
from unittest.mock import patch

import numpy as np

from mesh_measurement import local_wall
from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_settings import WallSettings
from tools.opposing_wall_fixtures import attached_tetrahedral_tip

TINY_MM = 1e-9


def _below_resolution(which):
    """한 표본(인정 또는 제외)의 값을 해상도 이하로 바꾼다."""
    real = local_wall.ray_thickness

    def ray_thickness(*args, **kwargs):
        values, resolution = real(*args, **kwargs)
        evidence = kwargs["evidence_out"]
        opposing = evidence["normalDotMax"] <= WallSettings().local_normal_dot_max
        chosen = np.flatnonzero(opposing if which == "accepted" else ~opposing)[:1]
        values = values.copy()
        values[chosen] = TINY_MM
        below = np.zeros(len(values), dtype=bool)
        below[chosen] = True
        evidence["belowNumericResolution"] = below
        return values, resolution

    return patch.object(local_wall, "ray_thickness", side_effect=ray_thickness)


class LocalWallResolutionTests(unittest.TestCase):
    def test_local_wall_asks_for_the_per_probe_resolution_mask(self):
        calls = []
        real = local_wall.ray_thickness

        def spy(*args, **kwargs):
            calls.append(kwargs.get("defer_resolution_check"))
            return real(*args, **kwargs)

        with patch.object(local_wall, "ray_thickness", side_effect=spy):
            inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        self.assertTrue(calls)
        self.assertTrue(all(calls))

    def test_excluded_probe_below_resolution_is_counted_not_fatal(self):
        mesh = attached_tetrahedral_tip()
        baseline = inspect_wall_geometry(mesh, "MM")["localWallInspection"]
        with _below_resolution("excluded"):
            local = inspect_wall_geometry(mesh, "MM")["localWallInspection"]
        self.assertEqual(local["state"], "PROBED")
        self.assertEqual(local["excludedBelowResolutionCount"], 1)
        self.assertEqual(local["minimumObservedMm"], baseline["minimumObservedMm"])
        self.assertEqual(local["witness"], baseline["witness"])
        # 보고 해상도(0.001mm) 아래 값은 0.001로 올려 보고한다
        self.assertEqual(local["excludedObservation"]["minimumMm"], 0.001)

    def test_accepted_probe_below_resolution_still_fails_without_a_value(self):
        with _below_resolution("accepted"):
            result = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")
        local = result["localWallInspection"]
        self.assertEqual(local["state"], "FAILED")
        self.assertEqual(local["reasonCode"], "WALL_BELOW_NUMERIC_RESOLUTION")
        self.assertIsNone(local["minimumObservedMm"])

    def test_clean_probe_reports_zero_below_resolution(self):
        local = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")[
            "localWallInspection"
        ]
        self.assertEqual(local["state"], "PROBED")
        self.assertEqual(local["excludedBelowResolutionCount"], 0)


if __name__ == "__main__":
    unittest.main()
