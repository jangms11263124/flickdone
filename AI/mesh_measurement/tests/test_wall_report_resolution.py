"""MR !97 P2: float noise near 0.1 mm-scale thresholds must not flip verdicts."""

import io
import unittest

import numpy as np
import trimesh
from trimesh.transformations import rotation_matrix

from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_contract import wall_local_fields
from mesh_measurement.wall_resolution import report_mm
from mesh_measurement.wall_settings import WallMeasurementError, WallSettings
from tools.local_wall_review import verdict
from tools.opposing_wall_fixtures import attached_tetrahedral_tip

FAIL_BELOW, STANDARD_WARN_BELOW = 0.4, 0.6
HALF_STEP = 0.0005
ROTATION = rotation_matrix(0.7, (1, 2, 3))


def plate(thickness):
    return trimesh.creation.box(extents=(20, 20, thickness))


def binary_stl(mesh):
    """Real upload condition: binary STL stores float32 coordinates."""
    data = mesh.export(file_type="stl")
    return trimesh.load(io.BytesIO(data), file_type="stl")


def variants(thickness):
    rotated = plate(thickness).apply_transform(ROTATION)
    moved = rotated.copy().apply_translation((100, 50, 30))
    inch = rotated.copy()
    inch.apply_scale(1 / 25.4)
    return [
        ("axis", plate(thickness), "MM"),
        ("rotated", rotated, "MM"),
        ("rotated-moved", moved, "MM"),
        ("rotated-f32-stl", binary_stl(rotated), "MM"),
        ("rotated-moved-f32-stl", binary_stl(moved), "MM"),
        ("rotated-inch", inch, "INCH"),
    ]


class ReportMmTests(unittest.TestCase):
    def test_noise_rounds_to_resolution(self):
        self.assertEqual(report_mm(0.3999999999999989, 0.001), 0.4)
        self.assertEqual(report_mm(0.4000004325269723, 0.001), 0.4)
        self.assertEqual(report_mm(0.5999999999999982, 0.001), 0.6)

    def test_real_differences_above_resolution_are_kept(self):
        self.assertEqual(report_mm(0.3994, 0.001), 0.399)
        self.assertEqual(report_mm(0.3995, 0.001), 0.4)
        self.assertEqual(report_mm(0.398, 0.001), 0.398)

    def test_positive_value_never_reports_zero(self):
        self.assertEqual(report_mm(0.0003, 0.001), 0.001)
        self.assertIsNone(report_mm(None, 0.001))
        for bad in (0, -0.1, float("nan"), float("inf"), "0.4", True):
            with self.subTest(bad=bad), self.assertRaises(WallMeasurementError):
                report_mm(bad, 0.001)

    def test_resolution_is_fixed_and_hashed(self):
        with self.assertRaises(ValueError):
            WallSettings(report_resolution_mm=0.01)
        self.assertEqual(WallSettings().report_resolution_mm, 0.001)


class BoundaryVerdictTests(unittest.TestCase):
    def check(self, thickness, expected_verdict):
        for name, mesh, unit in variants(thickness):
            with self.subTest(thickness=thickness, case=name):
                result = inspect_wall_geometry(mesh, unit)
                local = result["localWallInspection"]
                self.assertEqual(local["state"], "PROBED")
                p01 = result["wallThicknessP01Mm"]
                accepted = local["minimumObservedMm"]
                self.assertEqual(p01, thickness)
                self.assertEqual(accepted, thickness)
                # Noise must stay under half a step so rounding restores the design.
                raw = result["wallThicknessMeasurement"]["unroundedValueMm"]
                self.assertLess(abs(raw - thickness), HALF_STEP)
                self.assertLess(
                    abs(local["unroundedMinimumObservedMm"] - thickness), HALF_STEP
                )
                self.assertEqual(
                    verdict(min(p01, accepted), FAIL_BELOW, STANDARD_WARN_BELOW),
                    expected_verdict,
                )

    def test_exact_minimum_wall_is_warn_not_fail(self):
        self.check(0.4, "WARN")

    def test_exact_material_wall_is_pass_not_warn(self):
        self.check(0.6, "PASS")

    def test_wall_thinner_than_resolution_step_still_fails(self):
        self.check(0.398, "FAIL")
        self.check(0.399, "FAIL")


class ContractTests(unittest.TestCase):
    def test_be_fragment_uses_rounded_value_and_drops_audit_fields(self):
        result = inspect_wall_geometry(plate(0.4).apply_transform(ROTATION), "MM")
        fragment = wall_local_fields(result)
        self.assertEqual(fragment["wall_local_min_mm"], 0.4)
        text = repr(fragment)
        self.assertNotIn("unrounded", text)
        self.assertNotIn("reportResolutionMm", text)

    def test_rounding_keeps_raw_equal_to_min_of_accepted_and_excluded(self):
        local = inspect_wall_geometry(attached_tetrahedral_tip(), "MM")[
            "localWallInspection"
        ]
        excluded = local["excludedObservation"]
        self.assertIsNotNone(excluded)
        self.assertEqual(
            local["rawMinimumObservedMm"],
            min(local["minimumObservedMm"], excluded["minimumMm"]),
        )
        self.assertEqual(
            excluded["minimumMm"], report_mm(excluded["unroundedMinimumMm"], 0.001)
        )
        self.assertTrue(np.isfinite(local["unroundedRawMinimumObservedMm"]))


if __name__ == "__main__":
    unittest.main()
