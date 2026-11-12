"""Contract 5.1 KEYRING_HOLE: where the keyring hole goes and which kind (bundle 40 rules)."""

import unittest

import numpy as np
import trimesh

import _paths  # noqa: F401
from fixtures import box
from nl3d_cpu.keyring_hole import hole_open, keep_holes_open
from nl3d_cpu.precise_ops import OperationError, apply_operations

KEYRING = {"op": "KEYRING_HOLE"}
TILT_BIN = 2.0


def joined(*parts):
    """One closed mesh from overlapping boxes (manifold union)."""
    from nl3d_cpu.precise_ops import from_manifold, to_manifold

    solid = to_manifold(parts[0])
    for part in parts[1:]:
        solid = solid + to_manifold(part)
    return from_manifold(solid)


def dense(mesh, edge=0.5):
    """Candidates are surface vertices: split faces like a real (remeshed) model."""
    v, f = trimesh.remesh.subdivide_to_size(mesh.vertices, mesh.faces, max_edge=edge)
    return trimesh.Trimesh(v, f)


def moved(mesh, xyz):
    mesh = mesh.copy()
    mesh.apply_translation(xyz)
    return mesh


class KeyringHoleTests(unittest.TestCase):
    def test_a_figure_gets_an_eye_pin_hole_from_the_top(self):
        mesh = dense(box(20, 20, 30))
        out, details = apply_operations(mesh, [KEYRING])
        info = details[0]
        self.assertEqual(info["kind"], "BLIND")
        self.assertEqual((info["diameterMm"], info["depthMm"]), (1.2, 6.0))
        # straight above the centre of mass, on the top face
        self.assertAlmostEqual(info["point"][2], 15.0, places=3)
        self.assertLess(info["hangTiltDeg"], TILT_BIN)
        self.assertGreaterEqual(info["bottomFleshMm"], 1.0)
        self.assertTrue(out.is_watertight)
        hole = np.pi * 0.6**2 * 6.0
        self.assertAlmostEqual(mesh.volume - out.volume, hole, delta=hole * 0.05)

    def test_a_cad_box_with_two_triangles_on_top_still_gets_a_hole(self):
        # MR !369 review: candidates were surface vertices only, so a 12-face upload had the
        # four top corners to try and no spot
        _, details = apply_operations(box(20, 20, 30), [KEYRING])
        self.assertEqual(details[0]["kind"], "BLIND")
        self.assertAlmostEqual(details[0]["point"][2], 15.0, places=3)
        self.assertLess(np.linalg.norm(details[0]["point"][:2]), 2.0)

    def test_a_hole_the_second_pass_filled_is_drilled_again(self):
        # MR !369 review: the remesh after the boolean can fill a hole partly back in
        for mesh in (dense(box(20, 20, 30)), box(40, 3, 20)):
            out, details = apply_operations(mesh, [KEYRING])
            self.assertTrue(hole_open(out, details[0]))
            info = details[0]
            plug = trimesh.creation.cylinder(
                radius=info["diameterMm"] / 2 + 0.05, height=40.0
            )
            if info["kind"] == "BLIND":
                plug = trimesh.creation.cylinder(
                    radius=info["diameterMm"] / 2 + 0.05, height=3.0
                )
                plug.apply_translation(np.array(info["point"]) - [0, 0, 1.5])
            else:
                plug.apply_transform(
                    trimesh.geometry.align_vectors([0, 0, 1], info["axis"])
                )
                plug.apply_translation(info["point"])
            closed = joined(out, plug)
            self.assertFalse(hole_open(closed, info))
            reopened = keep_holes_open(closed, details)
            self.assertTrue(hole_open(reopened, info))
            self.assertTrue(info["redrilled"])
            self.assertTrue(reopened.is_watertight)

    def test_an_open_hole_on_a_sloped_top_counts_as_open(self):
        # bundle 46: lines beside the axis hit the sloped surface around the mouth, so open
        # holes were taken for closed and drilled again (walls of 0.29-0.5 mm)
        mesh = dense(box(20, 20, 30))
        mesh.apply_transform(trimesh.transformations.rotation_matrix(0.5, [1, 0, 0]))
        out, details = apply_operations(mesh, [KEYRING])
        self.assertEqual(details[0]["kind"], "BLIND")
        self.assertTrue(hole_open(out, details[0]))
        self.assertIs(keep_holes_open(out, details), out)
        self.assertNotIn("redrilled", details[0])

    def test_only_the_largest_part_is_searched(self):
        # a loose ball above the body (juggling clown): the ring goes on the body
        body = dense(box(20, 20, 30))
        ball = dense(moved(box(8, 8, 8), (0, 0, 30)))
        mesh = trimesh.util.concatenate([body, ball])
        _, details = apply_operations(mesh, [KEYRING])
        self.assertEqual(details[0]["parts"], 2)
        self.assertAlmostEqual(details[0]["point"][2], 15.0, places=3)

    def test_nothing_may_hang_over_the_hole(self):
        # a thick base under a thin roof on a thin pole (frog under its umbrella): the roof
        # has no flesh for a pin and the base has the roof above it
        base = box(20, 20, 20)
        pole = moved(box(1.5, 1.5, 4), (0, 0, 11.5))
        roof = moved(box(30, 30, 1), (0, 0, 13.5))
        # without the roof the top of the base is a fine spot (inside the upper 40 %)
        _, details = apply_operations(dense(joined(base, pole)), [KEYRING])
        self.assertAlmostEqual(details[0]["point"][2], 10.0, places=3)
        with self.assertRaises(OperationError) as caught:
            apply_operations(dense(joined(base, pole, roof)), [KEYRING])
        self.assertIn("자리를 찾지 못했어요", str(caught.exception))

    def test_a_standing_plate_gets_a_through_hole_near_its_top(self):
        # a name tag standing up: thin along Y, so a 3 mm hole goes front to back
        out, details = apply_operations(box(40, 3, 20), [KEYRING])
        info = details[0]
        self.assertEqual(info["kind"], "THROUGH")
        self.assertEqual(info["diameterMm"], 3.0)
        self.assertEqual(info["axis"], [0.0, 1.0, 0.0])
        self.assertEqual(info["upAxis"], "+Z")
        self.assertGreaterEqual(info["rimMm"], 2.0 - 0.05)
        self.assertGreaterEqual(info["point"][2], 10 - 0.4 * 20)
        self.assertTrue(out.is_watertight)

    def test_a_plate_lying_flat_hangs_with_plus_y_up(self):
        _, details = apply_operations(box(40, 30, 4), [KEYRING])
        info = details[0]
        self.assertEqual(info["kind"], "THROUGH")
        self.assertEqual(info["axis"], [0.0, 0.0, 1.0])
        self.assertEqual(info["upAxis"], "+Y")
        self.assertGreater(info["point"][1], 0)

    def test_a_plate_too_thin_for_either_kind_fails(self):
        # a paper airplane: 1 mm is under the 1.5 mm plate minimum and has no flesh for a pin
        with self.assertRaises(OperationError):
            apply_operations(box(40, 1, 20), [KEYRING])


if __name__ == "__main__":
    unittest.main()
