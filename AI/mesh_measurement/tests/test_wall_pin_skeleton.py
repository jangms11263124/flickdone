"""Medial-skeleton pin split (bent pins, D comparison).

Fixtures are coarse STLs from the shared bent-pin case generator: a 20x20x2 mm
base with a 12-sided tube (width = face-to-face) or a thin plate.
"""

from pathlib import Path
import unittest

import numpy as np
import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.local_wall import inspect_local_wall
from mesh_measurement.wall_pin_skeleton import (
    chord_and_skeleton,
    climb,
    sample_triangles,
)
from mesh_measurement.wall_rays import WallRayScene
from mesh_measurement.wall_settings import WallSettings

FIXTURES = Path(__file__).parent / "fixtures" / "bent_pin"


def local(name, mode):
    mesh = trimesh.load(FIXTURES / f"{name}.stl", force="mesh")
    inspection = inspect_geometry(mesh, "MM", InspectionSettings(repair=False))
    return inspect_local_wall(mesh, inspection, WallSettings(pin_split_mode=mode))


class SkeletonSplitTests(unittest.TestCase):
    def test_tight_bent_pin_is_a_pin_with_its_width(self):
        record = local("G9-tight-w0.2-R0.3-a135", "skeleton")
        split = record["pinSplit"]
        self.assertEqual(split["state"], "APPLIED")
        self.assertGreaterEqual(record["minimumObservedMm"], 0.6)
        self.assertAlmostEqual(split["minimumPinWidthMm"], 0.2, delta=0.002)

    def test_branching_pin_is_a_pin(self):
        record = local("G8-Y-w0.2", "skeleton")
        self.assertEqual(record["pinSplit"]["state"], "APPLIED")
        self.assertGreaterEqual(record["minimumObservedMm"], 0.6)

    def test_walls_stay_walls(self):
        for name, thin in (
            ("G3-arch-w0.3-s2-h1", 0.3),  # both ends in the base
            ("G6-lowplate-t0.3-L2", 0.3),  # attached along its length
            ("G7-neckhead-w0.3-L1", 0.3),  # thin neck under a big head
        ):
            with self.subTest(name=name):
                record = local(name, "skeleton")
                self.assertLess(record["minimumObservedMm"], thin + 0.01)
                self.assertNotEqual(record["pinSplit"]["state"], "APPLIED")

    def test_assist_keeps_every_chord_pin(self):
        chord = local("G8-Y-w0.2", "chord")["pinSplit"]
        assist = local("G8-Y-w0.2", "skeleton-assist")["pinSplit"]
        self.assertGreaterEqual(assist["pinFaceCount"], chord["pinFaceCount"])

    def test_default_mode_has_no_skeleton_diagnostics(self):
        record = local("G9-tight-w0.2-R0.3-a135", "chord")
        self.assertNotIn("skeleton", record["pinSplit"])

    def test_mode_flags_and_validation(self):
        self.assertEqual(chord_and_skeleton("chord"), (True, False))
        self.assertEqual(chord_and_skeleton("skeleton"), (False, True))
        self.assertEqual(chord_and_skeleton("skeleton-assist"), (True, True))
        with self.assertRaises(ValueError):
            WallSettings(pin_split_mode="voxel")


class SkeletonPrimitiveTests(unittest.TestCase):
    def test_sampling_follows_long_thin_triangles(self):
        sliver = np.array([[[0, 0, 0], [4.0, 0, 0], [0, 0.04, 0]]])
        points, owner = sample_triangles(sliver, 0.1)
        self.assertGreaterEqual(len(points), 30)  # one row along 3/4 of the 4 mm edge
        self.assertTrue(np.all(owner == 0))
        self.assertTrue(np.all(points[:, 1] <= 0.04))

    def test_climb_reaches_the_centre_of_a_slab(self):
        mesh = trimesh.creation.box(extents=(10.0, 10.0, 0.4))
        scene = WallRayScene(mesh, WallSettings())
        starts = np.array([[0.0, 0.0, 0.199], [2.0, -1.0, -0.199]])
        centre, radius, ok = climb(scene, starts)
        self.assertTrue(np.all(ok))
        np.testing.assert_allclose(radius, 0.2, atol=0.001)
        np.testing.assert_allclose(centre[:, 2], 0.0, atol=0.001)


if __name__ == "__main__":
    unittest.main()
