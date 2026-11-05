"""S15P31D110-265: thin pins leave the wall verdict inputs; walls never do."""

import unittest
from dataclasses import replace
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement import wall_pins
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.local_wall import inspect_local_wall
from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_settings import WallSettings

from mesh_measurement.inspection import inspect_geometry


def stepped(inner, base=1.0, height=1.5, half=3.0):
    """Exact one-shell extrusion: a square base with a prism of `inner` on top."""
    outer = np.array([[-half, -half], [half, -half], [half, half], [-half, half]])
    inner = np.asarray(inner, dtype=float)
    n = len(inner)
    vertices = np.vstack(
        [
            np.column_stack((outer, np.zeros(4))),
            np.column_stack((outer, np.full(4, base))),
            np.column_stack((inner, np.full(n, base))),
            np.column_stack((inner, np.full(n, base + height))),
        ]
    )
    o0, o1, i0, i1 = 0, 4, 8, 8 + n
    faces = [[o0, o0 + 2, o0 + 1], [o0, o0 + 3, o0 + 2]]
    faces += [[i1, i1 + k, i1 + k + 1] for k in range(1, n - 1)]
    for i in range(4):
        j = (i + 1) % 4
        faces += [[o0 + i, o0 + j, o1 + j], [o0 + i, o1 + j, o1 + i]]
    for i in range(n):
        j = (i + 1) % n
        faces += [[i0 + i, i0 + j, i1 + j], [i0 + i, i1 + j, i1 + i]]
    # Top of the base: ring between the outer square and the prism outline.
    ring = trimesh.Trimesh(
        vertices=np.vstack((outer, inner)),
        faces=_ring_faces(outer, inner),
        process=False,
    )
    faces += [[o1 + a if a < 4 else i0 + a - 4 for a in face] for face in ring.faces]
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.merge_vertices()
    mesh.fix_normals()
    assert mesh.is_watertight and mesh.is_volume
    return mesh


def _ring_faces(outer, inner):
    """Triangulate the annulus by joining each inner vertex to its nearest corner."""
    n = len(inner)
    angle = np.arctan2(inner[:, 1], inner[:, 0])
    corner_angle = np.arctan2(outer[:, 1], outer[:, 0])
    owner = [
        int(np.argmin(np.abs(np.angle(np.exp(1j * (a - corner_angle)))))) for a in angle
    ]
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.append([owner[i], 4 + j, 4 + i])
        if owner[j] != owner[i]:
            for c in _corners_between(owner[i], owner[j]):
                faces.append([c, (c + 1) % 4, 4 + j])
    return faces


def _corners_between(a, b):
    corners = []
    while a != b:
        corners.append(a)
        a = (a + 1) % 4
    return corners


def polygon(width, sides=24):
    angle = np.arange(sides) * 2 * np.pi / sides + np.pi / sides
    radius = width / 2 / np.cos(np.pi / sides)
    return np.column_stack((radius * np.cos(angle), radius * np.sin(angle)))


def rectangle(width, length):
    return np.array(
        [
            [-width / 2, -length / 2],
            [width / 2, -length / 2],
            [width / 2, length / 2],
            [-width / 2, length / 2],
        ]
    )


def local(mesh, settings=WallSettings(), clock=None):
    inspection = inspect_geometry(mesh, "MM", InspectionSettings(repair=False))
    args = (
        (mesh, inspection, settings)
        if clock is None
        else (mesh, inspection, settings, clock)
    )
    return inspect_local_wall(*args)


class PinSplitTests(unittest.TestCase):
    def test_fixture_is_one_closed_shell(self):
        for inner in (polygon(0.2), rectangle(0.25, 4)):
            mesh = stepped(inner)
            self.assertEqual(len(mesh.split(only_watertight=False)), 1)

    def test_thin_pin_leaves_the_wall_minimum(self):
        for shape in (polygon(0.2), polygon(0.2, 6), rectangle(0.2, 0.2)):
            with self.subTest(sides=len(shape)):
                record = local(stepped(shape))
                split = record["pinSplit"]
                self.assertEqual(record["state"], "PROBED")
                self.assertEqual(split["state"], "APPLIED")
                self.assertLess(split["unsplitMinimumObservedMm"], 0.21)
                self.assertGreaterEqual(record["minimumObservedMm"], 0.99)
                self.assertGreater(split["pinFaceCount"], 0)
                self.assertLess(split["minimumPinWidthMm"], 0.3)
                self.assertGreater(split["minimumPinWidthMm"], 0.15)

    def test_plate_and_rib_stay_walls(self):
        for width, length in ((0.25, 4.0), (0.35, 2.0), (0.25, 0.5)):
            with self.subTest(width=width, length=length):
                record = local(stepped(rectangle(width, length)))
                self.assertIn(record["pinSplit"]["state"], {"NO_PIN"})
                self.assertAlmostEqual(record["minimumObservedMm"], width, places=4)

    def test_short_low_plates_never_lose_their_wall_value(self):
        # Large two-triangle sides: corner probes look like a pin, interior ones
        # do not, so a plate must keep its thickness (265 grid test).
        for width, length, height in (
            (0.3, 1.0, 0.3),
            (0.35, 1.0, 0.5),
            (0.35, 2.0, 1.5),
            (0.45, 1.0, 0.3),
            (0.55, 2.0, 0.5),
        ):
            with self.subTest(width=width, length=length, height=height):
                record = local(stepped(rectangle(width, length), height=height))
                self.assertAlmostEqual(record["minimumObservedMm"], width, places=4)

    def test_nearly_square_post_is_a_pin(self):
        record = local(stepped(rectangle(0.32, 0.4)))
        self.assertEqual(record["pinSplit"]["state"], "APPLIED")
        self.assertAlmostEqual(record["pinSplit"]["minimumPinWidthMm"], 0.32, places=3)

    def test_thin_base_under_a_pin_is_still_the_wall(self):
        record = local(stepped(polygon(0.2), base=0.3))
        self.assertEqual(record["pinSplit"]["state"], "APPLIED")
        self.assertAlmostEqual(record["minimumObservedMm"], 0.3, places=4)

    def test_thick_values_are_not_classified(self):
        record = local(stepped(polygon(1.0)))
        self.assertEqual(record["pinSplit"]["state"], "NOT_NEEDED")
        self.assertEqual(record["pinSplit"]["classifiedProbeCount"], 0)

    def test_disabled_split_keeps_wall_0_4_behavior(self):
        record = local(stepped(polygon(0.2)), replace(WallSettings(), pin_split=False))
        self.assertIsNone(record["pinSplit"])
        self.assertLess(record["minimumObservedMm"], 0.21)

    def test_candidate_limit_abandons_without_loosening(self):
        settings = replace(WallSettings(), pin_candidate_limit=1)
        record = local(stepped(polygon(0.2)), settings)
        self.assertEqual(record["pinSplit"]["state"], "ABANDONED")
        self.assertEqual(record["pinSplit"]["reasonCode"], "PIN_CANDIDATE_LIMIT")
        self.assertLess(record["minimumObservedMm"], 0.21)

    def test_time_limit_abandons_split_not_measurement(self):
        now = [0.0]
        original = wall_pins.pin_probes

        def slow(*args):
            now[0] = 1000.0  # the split runs past the local deadline
            return original(*args)

        with patch.object(wall_pins, "pin_probes", side_effect=slow):
            record = local(stepped(polygon(0.2)), clock=lambda: now[0])
        self.assertEqual(record["state"], "PROBED")
        self.assertEqual(record["pinSplit"]["state"], "ABANDONED")
        self.assertEqual(record["pinSplit"]["reasonCode"], "PIN_TIME_LIMIT")
        self.assertLess(record["minimumObservedMm"], 0.21)

    def test_p01_drops_pin_samples_and_keeps_unsplit_value(self):
        result = inspect_wall_geometry(stepped(polygon(0.2)), "MM")
        record = result["wallThicknessMeasurement"]
        self.assertEqual(record["pinSplit"]["state"], "APPLIED")
        self.assertGreater(record["pinSplit"]["excludedSampleCount"], 0)
        self.assertGreaterEqual(result["wallThicknessP01Mm"], 0.99)

    def test_p01_unchanged_for_a_plate(self):
        result = inspect_wall_geometry(stepped(rectangle(0.25, 4)), "MM")
        self.assertEqual(
            result["wallThicknessMeasurement"]["pinSplit"]["state"], "NOT_APPLIED"
        )

    def test_settings_validation(self):
        for field, value in (
            ("pin_split", 1),
            ("pin_candidate_max_mm", 0),
            ("pin_candidate_max_mm", 2.5),
            ("pin_width_ratio", 0.9),
            ("pin_width_ratio", 3.5),
            ("pin_directions", 3),
            ("pin_directions", 8.0),
            ("pin_candidate_limit", 0),
        ):
            with self.subTest(field=field, value=value):
                with self.assertRaises(ValueError):
                    WallSettings(**{field: value})


if __name__ == "__main__":
    unittest.main()
