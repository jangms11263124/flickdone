"""Printable cleanup: clean uploads stay as they are, everything else comes out closed and fixed."""

from pathlib import Path
import tempfile
import unittest
from unittest import mock

import numpy as np
import trimesh

import _paths  # noqa: F401
from fixtures import (
    FAST,
    box,
    box_with_fin,
    box_with_foot_recess,
    closed_bell,
    cup,
    hollow_box,
    open_box,
    open_side_box,
    plate_under,
    shell_pyramid,
    tube,
)
from mesh_measurement.wall_settings import WALL_VERSION
from nl3d_cpu.dfm_preview import preview
from nl3d_cpu.printable import inside_outside, make_printable, wall_stats
from scipy import ndimage


def codes(report):
    return [w["code"] for w in report.warnings]


class PrintableTests(unittest.TestCase):
    def test_side_by_side_distances_equal_one_after_the_other(self):
        solid = np.zeros((40, 36, 30), dtype=bool)
        solid[5:35, 4:30, 6:24] = True
        # an inner void, so both sides have structure
        solid[15:20, 10:14, 10:14] = False
        for cpus in (1, 2):
            with (
                self.subTest(cpus=cpus),
                mock.patch("nl3d_cpu.printable.usable_cpus", return_value=cpus),
            ):
                inside, outside = inside_outside(solid)
                np.testing.assert_array_equal(
                    inside, ndimage.distance_transform_edt(solid)
                )
                np.testing.assert_array_equal(
                    outside, ndimage.distance_transform_edt(~solid)
                )

    def test_clean_upload_keeps_its_geometry(self):
        mesh = box()
        out, report = make_printable(
            mesh, mm_per_unit=1.0, min_wall_mm=0.6, settings=FAST
        )
        self.assertEqual(report.path, "keep")
        self.assertEqual(codes(report), [])
        self.assertAlmostEqual(out.volume, mesh.volume, places=6)
        inch, _ = make_printable(mesh, mm_per_unit=25.4, settings=FAST)
        self.assertAlmostEqual(inch.extents[0], 508.0, places=4)

    def test_open_mesh_is_closed_by_the_grid(self):
        out, report = make_printable(open_box(), mm_per_unit=1.0, settings=FAST)
        self.assertEqual(report.path, "voxel")
        self.assertTrue(report.watertight and report.winding_consistent)
        self.assertIn("REMESHED", codes(report))
        np.testing.assert_allclose(out.extents, [20, 20, 10], atol=2 * report.voxel_mm)

    def test_thin_fin_is_thickened_to_the_material_minimum(self):
        out, report = make_printable(
            box_with_fin(0.3),
            mm_per_unit=1.0,
            min_wall_mm=0.6,
            force_remesh=True,
            settings=FAST,
        )
        self.assertIn("THICKENED", codes(report))
        self.assertGreater(report.thickened_mm3, 0)
        stats, _ = wall_stats(out, 0.6)
        self.assertGreaterEqual(stats["p01_mm"], 0.6)
        self.assertEqual(
            report.wall_passes[report.wall_pass_used - 1]["min_mm"], stats["min_mm"]
        )
        # the probes come from mesh_measurement, so the result names the version it used
        self.assertEqual(report.wall_probe_version, WALL_VERSION)

    def test_wall_pass_measures_what_the_service_measures(self):
        # bundle 26: four probes per face and every hit counted read 0.03-0.11 mm thicker
        # than the service's local wall check, so a "thickened" result still got WARN
        out, report = make_printable(
            box_with_fin(0.3),
            mm_per_unit=1.0,
            min_wall_mm=0.6,
            force_remesh=True,
            settings=FAST,
        )
        stats, _ = wall_stats(out, 0.7)
        with tempfile.TemporaryDirectory() as folder:
            stl = Path(folder) / "result.stl"
            out.export(stl)
            dfm = preview(stl, 0.6)
        wall = next(c for c in dfm["checks"] if c["ruleCode"] == "MIN_WALL")
        self.assertAlmostEqual(wall["measured"], stats["min_mm"], delta=0.002)
        self.assertEqual(wall["verdict"], "PASS")

    def test_enclosed_cavity_is_filled(self):
        mesh = hollow_box()
        out, report = make_printable(
            mesh, mm_per_unit=1.0, force_remesh=True, settings=FAST
        )
        # the void is gone: the result is as full as a solid cube on the same grid
        solid, _ = make_printable(box(20, 20, 20), force_remesh=True, settings=FAST)
        self.assertGreater(report.cavity_filled_mm3, 600)
        self.assertAlmostEqual(out.volume, solid.volume, delta=solid.volume * 0.01)
        self.assertEqual(len(out.split(only_watertight=False)), 1)

    def test_open_upload_keeps_its_size_even_if_only_a_rotation_fits(self):
        # MR !125 review: 180x150x30 fits only turned (service WARN); it must not shrink 17 %
        mesh = open_box(180, 150, 30)
        out, report = make_printable(mesh, mm_per_unit=1.0, settings=FAST)
        self.assertEqual(report.path, "voxel")
        self.assertEqual(report.fit_factor, 1.0)
        self.assertNotIn("SCALED_TO_FIT", codes(report))
        np.testing.assert_allclose(
            out.extents, [180, 150, 30], atol=2 * report.voxel_mm
        )
        self.assertEqual(report.build_volume, "WARN")

    def test_loose_pieces_are_dropped_and_large_output_is_scaled_to_fit(self):
        crumb = trimesh.creation.icosphere(radius=1.5)
        crumb.apply_translation((30, 0, 0))
        mesh = trimesh.util.concatenate([box(), crumb])
        out, report = make_printable(
            mesh, mm_per_unit=1.0, force_remesh=True, settings=FAST
        )
        self.assertIn("LOOSE_PARTS_REMOVED", codes(report))
        self.assertEqual(report.components, 1)
        big, report = make_printable(
            box(), longest_mm=300, force_remesh=True, settings=FAST
        )
        self.assertIn("SCALED_TO_FIT", codes(report))
        self.assertEqual(report.build_volume, "PASS")
        self.assertLessEqual(big.extents.max(), 210)


class OpenShellTests(unittest.TestCase):
    """Generated output: the inside of a shell left open where the object should be closed
    is filled, faces the plan declares open are kept (Dev QA 11/10, bundles 41-42)."""

    def generated(self, mesh, openings=None, fill=True):
        return make_printable(
            mesh,
            mm_per_unit=1.0,
            force_remesh=True,
            fill_hollow=fill,
            openings=openings,
            settings=FAST,
        )

    def full(self, out, mesh):
        """Volume against the solid with the same outside (an open shell is ~15-30 %)."""
        return out.volume / mesh.convex_hull.volume

    def test_open_bottom_shell_is_filled_before_and_after_openings_arrive(self):
        mesh = shell_pyramid()
        hollow, kept = self.generated(mesh, fill=False)
        self.assertLess(self.full(hollow, mesh), 0.5)  # the bug: it stayed hollow
        for openings in (None, []):
            with self.subTest(openings=openings):
                out, report = self.generated(mesh, openings)
                self.assertGreater(self.full(out, mesh), 0.9)
                self.assertGreater(report.hollow_filled_mm3, 0)
                self.assertIn("HOLLOW_FILLED", codes(report))
                self.assertEqual(report.components, 1)
        self.assertEqual(kept.hollow_filled_mm3, 0)

    def test_declared_bottom_opening_is_kept(self):
        # a bell: the interpretation says the bottom is meant to be open
        out, report = self.generated(shell_pyramid(), ["BOTTOM"])
        self.assertLess(self.full(out, shell_pyramid()), 0.5)
        self.assertEqual(report.hollow_filled_mm3, 0)
        self.assertNotIn("OPENING_NOT_FORMED", codes(report))

    def test_tilted_and_ragged_rims_are_filled_too(self):
        for name, mesh in (
            ("tilted", shell_pyramid(rim_tilt_mm=0.4)),
            ("ragged", shell_pyramid(ragged_mm=0.4)),
        ):
            with self.subTest(name):
                out, report = self.generated(mesh)
                self.assertGreater(self.full(out, mesh), 0.85)
                self.assertIn("HOLLOW_FILLED", codes(report))

    def test_loose_plate_under_the_shell_stays_a_separate_part(self):
        # the user's case: the shell is filled, the plate FLUX drew is neither glued nor
        # deleted (a 2 mm gap is already bridged by the wrap in voxel_solid; 5 mm is not)
        mesh = plate_under(shell_pyramid(), gap=5.0)
        out, report = self.generated(mesh)
        self.assertIn("HOLLOW_FILLED", codes(report))
        self.assertEqual(report.components, 2)
        body = max(out.split(only_watertight=False), key=lambda p: p.convex_hull.volume)
        self.assertGreater(body.volume, 0.9 * body.convex_hull.volume)

    def test_open_side_box_is_filled_only_when_the_plan_says_closed(self):
        mesh = open_side_box()
        # before openings arrive only a downward opening is filled: the side door stays
        legacy, report = self.generated(mesh)
        self.assertEqual(report.hollow_filled_mm3, 0)
        closed, report = self.generated(mesh, [])
        self.assertGreater(self.full(closed, mesh), 0.9)
        self.assertIn("HOLLOW_FILLED", codes(report))
        door, report = self.generated(mesh, ["SIDE"])
        self.assertEqual(report.hollow_filled_mm3, 0)
        self.assertLess(self.full(door, mesh), 0.5)

    def test_cup_keeps_its_hollow_unless_the_plan_says_closed(self):
        mesh = cup()
        for openings in (None, ["TOP"]):
            with self.subTest(openings=openings):
                out, report = self.generated(mesh, openings)
                self.assertEqual(report.hollow_filled_mm3, 0)
                self.assertNotIn("OPENING_NOT_FORMED", codes(report))
                self.assertLess(self.full(out, mesh), 0.5)
        # "a closed cup" (a lidded can): the interpretation says nothing is open
        solid, report = self.generated(mesh, [])
        self.assertIn("HOLLOW_FILLED", codes(report))

    def test_tube_open_at_both_ends_is_never_filled(self):
        mesh = tube()
        for openings in (None, [], ["TOP", "BOTTOM"]):
            with self.subTest(openings=openings):
                out, report = self.generated(mesh, openings)
                self.assertEqual(report.hollow_filled_mm3, 0)
                self.assertNotIn("OPENING_NOT_FORMED", codes(report))
                self.assertLess(self.full(out, mesh), 0.5)

    def test_opening_the_generator_closed_is_reported(self):
        # a bell asked open at the bottom came back with a flat bottom (bundle 42 B_101)
        out, report = self.generated(closed_bell(), ["BOTTOM"])
        self.assertEqual(report.hollow_filled_mm3, 0)
        self.assertEqual(report.openings_not_formed, ["BOTTOM"])
        self.assertIn("OPENING_NOT_FORMED", codes(report))
        self.assertFalse([w for w in report.warnings if w["code"] == "HOLLOW_FILLED"])

    def test_small_foot_recess_stays(self):
        mesh = box_with_foot_recess()
        out, report = self.generated(mesh, [])
        plain, _ = self.generated(mesh, fill=False)
        self.assertEqual(report.hollow_filled_mm3, 0)
        self.assertAlmostEqual(out.volume, plain.volume, delta=1.0)


if __name__ == "__main__":
    unittest.main()
