"""Printable cleanup: clean uploads stay as they are, everything else comes out closed and fixed."""

from pathlib import Path
import tempfile
import unittest

import numpy as np
import trimesh

import _paths  # noqa: F401
from fixtures import FAST, box, box_with_fin, hollow_box, open_box
from mesh_measurement.wall_settings import WALL_VERSION
from nl3d_cpu.dfm_preview import preview
from nl3d_cpu.printable import make_printable, wall_stats


def codes(report):
    return [w["code"] for w in report.warnings]


class PrintableTests(unittest.TestCase):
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
            dfm = preview(stl, Path(folder) / "checker", 0.6)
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


if __name__ == "__main__":
    unittest.main()
