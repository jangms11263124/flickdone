"""114: the constants tool follows the TS formula and refuses silent drift."""

import contextlib
import csv
import io
import math
from pathlib import Path
import tempfile
import unittest

from tools.shape_embedding_reference import (
    COMPONENTS,
    constants,
    leave_one_out,
    main,
    raw_components,
    table_features,
    ts_constants,
)

TS_FILE = Path(__file__).resolve().parents[3] / "backend/src/ai/shape-embedding.ts"
SHAPE_HEADER = [
    "shape_id",
    "category",
    "bbox_x_mm",
    "bbox_y_mm",
    "bbox_z_mm",
    "volume_cm3",
    "surface_area_cm2",
    "overhang_ratio",
]


def shape(shape_id, x, y, z, overhang=0.0, category="ok", fill=1.0):
    return {
        "shape_id": shape_id,
        "category": category,
        "bbox_x_mm": str(x),
        "bbox_y_mm": str(y),
        "bbox_z_mm": str(z),
        "volume_cm3": str(fill * x * y * z / 1000),
        "surface_area_cm2": str(2 * (x * y + y * z + z * x) / 100),
        "overhang_ratio": str(overhang),
    }


def history(history_id, shape_id, material, time_ratio, defect="0"):
    return {
        "history_id": history_id,
        "shape_id": shape_id,
        "material_code": material,
        "defect": defect,
        "predicted_print_min": "100",
        "actual_print_min": str(100 * time_ratio),
        "predicted_material_ml": "10",
        "actual_material_ml": str(10 * time_ratio),
    }


class ShapeEmbeddingReferenceTests(unittest.TestCase):
    def test_raw_components_follow_ts_formula(self):
        cube = table_features(shape("C", 10, 10, 10))
        raw = raw_components(cube)
        self.assertEqual(len(raw), len(COMPONENTS))
        self.assertAlmostEqual(raw[0], math.log(10))
        self.assertAlmostEqual(raw[3], math.log(1000))
        self.assertAlmostEqual(raw[6], 1.0)  # box fills its bbox
        self.assertAlmostEqual(raw[7], math.pi / 6)  # 36*pi*V^2/A^3 for a cube

    def test_xy_order_does_not_matter_but_z_does(self):
        a = raw_components(table_features(shape("A", 40, 10, 5)))
        b = raw_components(table_features(shape("B", 10, 40, 5)))
        c = raw_components(table_features(shape("C", 5, 10, 40)))
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)

    def test_constants_skip_shapes_without_volume(self):
        rows = [
            shape("A", 10, 10, 10),
            shape("B", 20, 12, 5, overhang=0.2, fill=0.5),
        ]
        broken = shape("X", 1, 1, 1)
        broken["volume_cm3"] = ""
        count, mean, std = constants(rows + [broken])
        self.assertEqual(count, 2)
        self.assertAlmostEqual(mean[0], (math.log(10) + math.log(5)) / 2, places=5)
        self.assertTrue(all(s > 0 for s in std))

    def test_constants_reject_a_component_without_spread(self):
        # two boxes: fill is 1.0 for both, so it cannot be standardized
        with self.assertRaisesRegex(ValueError, "bboxFill"):
            constants([shape("A", 10, 10, 10), shape("B", 20, 12, 5, overhang=0.2)])

    def test_repo_ts_constants_are_readable(self):
        if not TS_FILE.exists():
            self.skipTest("backend source not present")
        mean, std = ts_constants(TS_FILE)
        self.assertEqual(len(mean), len(COMPONENTS))
        self.assertEqual(len(std), len(COMPONENTS))
        self.assertTrue(all(s > 0 for s in std))

    def test_leave_one_out_uses_similar_shapes_and_drops_defects(self):
        shapes = {
            "S": shape("S", 10, 10, 10, fill=0.9),
            "S2": shape("S2", 11, 12, 11, fill=0.8),
            "T": shape("T", 80, 80, 2, overhang=0.3, category="dfm_sealed_cavity"),
        }
        rows = [
            history("1", "S", "M", 1.10),
            history("2", "S2", "M", 1.10),
            history("3", "T", "M", 1.30),
            history("4", "S2", "M", 1.45, defect="1"),
        ]
        _, mean, std = constants(shapes.values())
        result = leave_one_out(shapes, rows, mean, std)
        self.assertEqual(result["historyRows"], 4)
        self.assertEqual(result["sealedCavityHistoryRows"], 1)
        for key in ("sameShapeAllowed", "sameShapeExcluded"):
            self.assertIn("timeMae", result[key])

    def test_cli_detects_ts_mismatch_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            with open(folder / "shapes_metadata.csv", "w", newline="") as handle:
                writer = csv.DictWriter(handle, SHAPE_HEADER)
                writer.writeheader()
                writer.writerows(
                    [shape("A", 10, 10, 10), shape("B", 20, 12, 5, 0.2, fill=0.5)]
                )
            ts = folder / "shape.ts"
            ts.write_text("const MEAN = [1, 2];\nconst STD = [1, 1];\n")
            existing = folder / "loo.json"
            existing.write_text("{}")
            quiet = io.StringIO()
            with contextlib.redirect_stdout(quiet), contextlib.redirect_stderr(quiet):
                self.assertEqual(main(["--dataset", tmp, "--check-ts", str(ts)]), 1)
                with self.assertRaises(SystemExit):
                    main(["--dataset", tmp, "--loo-output", str(existing)])
            self.assertEqual(existing.read_text(), "{}")


if __name__ == "__main__":
    unittest.main()
