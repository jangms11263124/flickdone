"""Contract 5.1-5.3: RESIZE, HOLE and KEYRING_LOOP keep the mesh closed and land on the numbers."""

import math
import unittest

import numpy as np

import _paths  # noqa: F401
from fixtures import box
from nl3d_cpu.precise_ops import OperationError, apply_operations


class PreciseOpsTests(unittest.TestCase):
    def test_resize_hits_the_target_and_keeps_proportions_by_default(self):
        out, details = apply_operations(
            box(), [{"op": "RESIZE", "axis": "LONGEST", "targetMm": 30}]
        )
        self.assertAlmostEqual(out.extents[0], 30.0, places=6)
        self.assertAlmostEqual(out.extents[2], 15.0, places=6)
        self.assertEqual(details[0]["axis"], "X")
        one_axis = {
            "op": "RESIZE",
            "axis": "Z",
            "targetMm": 4,
            "keepProportions": False,
        }
        out, _ = apply_operations(box(), [one_axis])
        self.assertEqual([round(v, 6) for v in out.extents], [20.0, 20.0, 4.0])

    def test_through_and_blind_holes_remove_the_cylinder(self):
        mesh = box()
        through = {"op": "HOLE", "face": "TOP", "diameterMm": 5.0, "through": True}
        out, details = apply_operations(mesh, [through])
        self.assertTrue(out.is_watertight)
        expected = math.pi * 2.5**2 * 10
        self.assertAlmostEqual(
            mesh.volume - out.volume, expected, delta=expected * 0.01
        )
        self.assertAlmostEqual(details[0]["entryDepthMm"], 0.0, places=3)
        blind = {"op": "HOLE", "face": "FRONT", "diameterMm": 3.0, "depthMm": 3.0}
        out, _ = apply_operations(mesh, [blind])
        expected = math.pi * 1.5**2 * 3
        self.assertAlmostEqual(
            mesh.volume - out.volume, expected, delta=expected * 0.01
        )

    def test_impossible_holes_fail_with_the_operation_index(self):
        cases = [
            {
                "op": "HOLE",
                "face": "TOP",
                "diameterMm": 3.0,
                "through": True,
                "offsetMm": {"u": 50},
            },
            {"op": "HOLE", "face": "TOP", "diameterMm": 3.0, "depthMm": 12.0},
            {"op": "HOLE", "face": "RIGHT", "diameterMm": 10.0, "through": True},
        ]
        resize = {"op": "RESIZE", "axis": "X", "targetMm": 20}
        for op in cases:
            with self.subTest(op=op), self.assertRaises(OperationError) as failure:
                apply_operations(box(), [resize, op])
            self.assertEqual(failure.exception.index, 1)

    def test_results_are_float32_exact(self):
        # manifold3d works in float32; anything else collapsed into broken faces on real meshes
        nudge = {"op": "RESIZE", "axis": "LONGEST", "targetMm": 20.0071}
        loop = {"op": "KEYRING_LOOP"}
        out, _ = apply_operations(box(), [nudge, loop])
        vertices = np.asarray(out.vertices)
        np.testing.assert_array_equal(vertices, vertices.astype(np.float32))
        self.assertTrue(out.is_watertight)

    def test_keyring_loop_joins_the_body_above_the_top(self):
        mesh = box()
        loop = {"op": "KEYRING_LOOP", "holeDiameterMm": 4.0, "bandThicknessMm": 2.0}
        out, details = apply_operations(mesh, [loop])
        self.assertTrue(out.is_watertight)
        self.assertEqual(len(out.split(only_watertight=False)), 1)
        # ring centre sits outer_r - band above the anchor, so the top rises by 2*outer_r - band
        self.assertAlmostEqual(out.bounds[1][2] - mesh.bounds[1][2], 6.0, delta=0.01)
        self.assertEqual(details[0]["outerDiameterMm"], 8.0)


if __name__ == "__main__":
    unittest.main()
