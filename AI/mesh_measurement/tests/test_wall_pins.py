"""S15P31D110-265: thin pins leave the wall verdict inputs; walls never do.

These tests pin down the 265 chord split (`pin_split_mode="chord"`), still
available as an option. The default since wall-0.5.3 is the centreline split,
covered by test_wall_pin_skeleton.py; tests below that call
inspect_wall_geometry run the default and must hold for both."""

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

CHORD = WallSettings(pin_split_mode="chord")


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


def bridge(width=0.3, height=0.4):
    """One closed shell: base and two posts joined by a narrow horizontal bar."""
    axes = [
        [-3.5, -2.5, 2.5, 3.5],
        [-1.5, -width / 2, width / 2, 1.5],
        [0, 1, 2.5 - height / 2, 2.5 + height / 2, 3],
    ]
    cells = {
        (i, j, k)
        for i in range(3)
        for j in range(3)
        for k in range(4)
        if k == 0 or i in (0, 2) or (j == 1 and k == 2)
    }
    vertices, faces = [], []
    for cell in sorted(cells):
        for axis in range(3):
            other = [a for a in range(3) if a != axis]
            for step in (-1, 1):
                neighbour = list(cell)
                neighbour[axis] += step
                if tuple(neighbour) in cells:
                    continue
                quad = []
                for a, b in ((0, 0), (1, 0), (1, 1), (0, 1)):
                    point = list(cell)
                    point[axis] += step == 1
                    point[other[0]] += a
                    point[other[1]] += b
                    quad.append([axes[d][point[d]] for d in range(3)])
                offset = len(vertices)
                vertices.extend(quad)
                faces.extend(
                    [[offset, offset + 1, offset + 2], [offset, offset + 2, offset + 3]]
                )
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces)
    mesh.fix_normals()
    assert mesh.is_watertight and mesh.is_volume
    return mesh


def local(mesh, settings=CHORD, clock=None):
    inspection = inspect_geometry(mesh, "MM", InspectionSettings(repair=False))
    args = (
        (mesh, inspection, settings)
        if clock is None
        else (mesh, inspection, settings, clock)
    )
    return inspect_local_wall(*args)


class PinSplitTests(unittest.TestCase):
    def test_p01_preclassification_uses_bounded_batches(self):
        splitter = wall_pins.PinSplitter.__new__(wall_pins.PinSplitter)
        with patch.object(splitter, "_classify") as classify:
            splitter.classify_faces(range(splitter.BLOCK * 2 + 1))
        self.assertEqual(
            [len(call.args[0]) for call in classify.call_args_list],
            [splitter.BLOCK, splitter.BLOCK, 1],
        )

    def test_bridge_attached_at_both_ends_stays_a_wall(self):
        for width, height in ((0.3, 0.4), (0.25, 0.3)):
            for angle in (0, 0.37):
                mesh = bridge(width, height)
                mesh.apply_transform(
                    trimesh.transformations.rotation_matrix(angle, [0, 0, 1])
                )
                result = inspect_wall_geometry(mesh, "MM")
                self.assertLess(result["wallThicknessP01Mm"], 0.4)
                self.assertAlmostEqual(
                    result["localWallInspection"]["minimumObservedMm"], width, places=3
                )

    def test_subdivided_bridge_stays_a_wall(self):
        mesh = bridge()
        vertices, faces = trimesh.remesh.subdivide_to_size(
            mesh.vertices, mesh.faces, max_edge=0.3
        )
        mesh = trimesh.Trimesh(vertices=vertices, faces=faces)
        result = local(mesh)
        self.assertAlmostEqual(result["minimumObservedMm"], 0.3, places=3)

    def test_split_keeps_current_raw_evidence_consistent(self):
        for sides in (5, 24):
            record = local(
                stepped(polygon(0.2, sides)),
                replace(CHORD, local_normal_dot_max=-0.9),
            )
            excluded = record["excludedObservation"]
            minimum = record["minimumObservedMm"]
            if excluded is not None:
                minimum = min(minimum, excluded["minimumMm"])
            self.assertAlmostEqual(record["rawMinimumObservedMm"], minimum)
            if excluded is None:
                self.assertEqual(record["excludedProbeCount"], 0)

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
        record = local(stepped(polygon(0.2)), replace(CHORD, pin_split=False))
        self.assertIsNone(record["pinSplit"])
        self.assertLess(record["minimumObservedMm"], 0.21)

    def test_candidate_limit_abandons_without_loosening(self):
        settings = replace(CHORD, pin_candidate_limit=1)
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

    def test_lone_short_pin_has_no_wall_left_and_keeps_its_value(self):
        # The whole part is one 0.2 x 0.25 pin: every probe is a pin, so the
        # split is abandoned and the wall value stays (operator review as before).
        mesh = trimesh.creation.cylinder(radius=0.1, height=0.25, sections=24)
        record = local(mesh)
        self.assertEqual(record["pinSplit"]["state"], "ABANDONED")
        self.assertEqual(record["pinSplit"]["reasonCode"], "NO_WALL_LEFT")
        self.assertLess(record["minimumObservedMm"], 0.21)

    def test_excluded_observation_on_a_pin_follows_the_split(self):
        # A pentagon has no parallel opposite sides; with a strict normal cutoff
        # its probes become excluded (non-opposing) observations on the pin.
        settings = replace(CHORD, local_normal_dot_max=-0.9)
        record = local(stepped(polygon(0.2, 5)), settings)
        split = record["pinSplit"]
        self.assertEqual(split["state"], "APPLIED")
        self.assertLess(split["unsplitExcludedMinimumMm"], 0.3)
        excluded = record["excludedObservation"]
        self.assertTrue(excluded is None or excluded["minimumMm"] >= 0.6)
        self.assertGreaterEqual(record["minimumObservedMm"], 0.99)

    def test_excluded_observation_off_a_pin_is_kept(self):
        settings = replace(CHORD, local_normal_dot_max=-0.9)
        record = local(stepped(rectangle(0.25, 4.0)), settings)
        self.assertNotEqual(record["pinSplit"]["state"], "APPLIED")
        self.assertAlmostEqual(record["minimumObservedMm"], 0.25, places=4)

    def test_p01_classifies_low_samples_on_faces_the_local_split_skipped(self):
        class Splitter:
            def __init__(self):
                self.decided = {1: True}
                self.asked = []

            def classify_faces(self, faces):
                self.batched = list(faces)

            def is_pin_face(self, face):
                face = int(face)
                self.asked.append(face)
                self.decided.setdefault(face, face == 2)
                return self.decided[face]

            def pin_faces(self):
                return {f for f, pin in self.decided.items() if pin}

        splitter = Splitter()
        values = np.array([0.2, 0.25, 0.3, 1.0, 1.0, 1.0] * 50)
        faces = np.array([1, 2, 3, 4, 4, 4] * 50)
        record = {"evidence": {"sampleP01Mm": 0.2, "sampleMinMm": 0.2}}
        p01, record = wall_pins.split_p01(
            0.2,
            record,
            {"faceIds": faces, "values": values},
            splitter,
            CHORD,
        )
        self.assertEqual(sorted(set(splitter.asked)), [1, 2, 3])
        self.assertEqual(splitter.batched, [1, 2, 3])
        self.assertEqual(record["pinSplit"]["state"], "APPLIED")
        self.assertEqual(record["pinSplit"]["excludedSampleCount"], 100)
        self.assertEqual(record["pinSplit"]["unsplitP01Mm"], 0.2)
        self.assertAlmostEqual(p01, 0.3)  # face 3 (not a pin) stays a wall

    def test_p01_split_abandoned_keeps_the_value(self):
        class Late:
            def classify_faces(self, faces):
                raise wall_pins.PinSplitAbandoned("PIN_TIME_LIMIT")

            def is_pin_face(self, face):
                raise wall_pins.PinSplitAbandoned("PIN_TIME_LIMIT")

        record = {"evidence": {}}
        p01, record = wall_pins.split_p01(
            0.2,
            record,
            {"faceIds": np.array([1]), "values": np.array([0.2])},
            Late(),
            CHORD,
        )
        self.assertEqual(p01, 0.2)
        self.assertEqual(record["pinSplit"]["state"], "ABANDONED")

    def test_p01_all_pin_samples_explain_why_split_is_abandoned(self):
        class AllPins:
            def classify_faces(self, faces):
                pass

            def is_pin_face(self, face):
                return True

            def pin_faces(self):
                return {1}

        value, record = wall_pins.split_p01(
            0.2,
            {"evidence": {}},
            {"faceIds": np.array([1]), "values": np.array([0.2])},
            AllPins(),
            CHORD,
        )
        self.assertEqual(value, 0.2)
        self.assertEqual(record["pinSplit"]["reasonCode"], "NO_WALL_LEFT")

    def test_inch_input_is_split_in_millimetres(self):
        mesh = stepped(polygon(0.2))
        mesh.apply_scale(1 / 25.4)
        result = inspect_wall_geometry(mesh, "INCH")
        split = result["localWallInspection"]["pinSplit"]
        self.assertEqual(split["state"], "APPLIED")
        self.assertAlmostEqual(split["minimumPinWidthMm"], 0.2, delta=0.01)
        self.assertGreaterEqual(result["wallThicknessP01Mm"], 0.99)

    def test_repaired_target_is_split(self):
        mesh = stepped(polygon(0.2))
        mesh.faces[0] = mesh.faces[0][::-1]  # one reversed face: repair needed
        result = inspect_wall_geometry(mesh, "MM")
        self.assertEqual(result["measuredTarget"], "REPAIRED")
        self.assertEqual(result["localWallInspection"]["pinSplit"]["state"], "APPLIED")
        self.assertGreaterEqual(
            result["localWallInspection"]["minimumObservedMm"], 0.99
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
