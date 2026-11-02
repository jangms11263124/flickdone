"""114: analyzer features use the BE print_history keys and never partial values."""

import unittest

import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.shape_features import FEATURE_KEYS, shape_features

BE_HISTORY_KEYS = (
    "bboxXMm",
    "bboxYMm",
    "bboxZMm",
    "volumeMm3",
    "surfaceAreaMm2",
    "overhangRatio",
)


class ShapeFeatureTests(unittest.TestCase):
    def test_keys_match_be_history_import(self):
        self.assertEqual(FEATURE_KEYS, BE_HISTORY_KEYS)

    def test_box_features_in_mm(self):
        mesh = trimesh.creation.box(extents=(20, 10, 5))
        features = shape_features(inspect_geometry(mesh, "MM"))
        self.assertEqual(set(features), set(BE_HISTORY_KEYS))
        self.assertAlmostEqual(features["bboxXMm"], 20)
        self.assertAlmostEqual(features["bboxYMm"], 10)
        self.assertAlmostEqual(features["bboxZMm"], 5)
        self.assertAlmostEqual(features["volumeMm3"], 1000)
        self.assertAlmostEqual(features["surfaceAreaMm2"], 700)
        self.assertEqual(features["overhangRatio"], 0)

    def test_inch_input_reports_mm(self):
        mesh = trimesh.creation.box(extents=(1, 1, 1))
        features = shape_features(inspect_geometry(mesh, "INCH"))
        self.assertAlmostEqual(features["bboxXMm"], 25.4)
        self.assertAlmostEqual(features["volumeMm3"], 25.4**3, places=6)

    def test_incomplete_or_failed_measurements_are_none(self):
        good = shape_features(inspect_geometry(trimesh.creation.box(), "MM"))
        self.assertIsNotNone(good)
        base = inspect_geometry(trimesh.creation.box(), "MM")
        cases = {
            "repair failed": {"repairStatus": "FAILED"},
            "diagnostics incomplete": {"repairStatus": None},
            "volume missing": {"volumeMm3": None},
            "zero area": {"surfaceAreaMm2": 0.0},
            "nan bbox": {"bboxMm": {**base["bboxMm"], "z": float("nan")}},
            "overhang above one": {"overhangRatio": 1.2},
            "overhang missing": {"overhangRatio": None},
            "bool": {"volumeMm3": True},
        }
        for name, patch in cases.items():
            with self.subTest(name):
                self.assertIsNone(shape_features({**base, **patch}))


if __name__ == "__main__":
    unittest.main()
