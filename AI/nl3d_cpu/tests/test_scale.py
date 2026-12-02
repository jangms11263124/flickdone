"""F9: 큰 새로 만들기는 40mm에서 정리 후 확대, 형상 손실 검사, 벽 보강 종료 조건, 실패 원인."""

from dataclasses import replace
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

import _paths  # noqa: F401
from fixtures import FAST, box, box_with_fin, to_gltf_y_up
from nl3d_cpu import printable, stage
from nl3d_cpu.printable import (
    DroppedParts,
    PrintableReport,
    PrintableSettings,
    contour_solid,
    keep_main_parts,
    make_printable,
    scale_result,
    shape_loss,
    voxel_solid,
)
from nl3d_cpu.stage import StageRequest, dfm_cause, run_stage

GENERATE = {
    "mode": "GENERATE",
    "promptEn": "a cute small figurine sitting",
    "openings": [],
}


def codes(report_or_result):
    warnings = getattr(report_or_result, "warnings", None)
    if warnings is None:
        warnings = report_or_result["warnings"]
    return [w["code"] for w in warnings]


def inside(mesh, points):
    """Whether each point is inside `mesh` (open3d; trimesh.contains needs rtree)."""
    import open3d as o3d

    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(
        o3d.core.Tensor(np.asarray(mesh.vertices, np.float32)),
        o3d.core.Tensor(np.asarray(mesh.faces, np.uint32)),
    )
    occupied = scene.compute_occupancy(o3d.core.Tensor(points.astype(np.float32)))
    return [bool(v) for v in occupied.numpy()]


def dfm(**verdicts):
    rules = ("BUILD_VOLUME", "MESH_ERROR", "MIN_WALL", "MIN_FEATURE")
    rules += ("ENCLOSED_CAVITY", "OVERHANG")
    checks = [{"ruleCode": r, "verdict": verdicts.get(r, "PASS")} for r in rules]
    return {"verdict": "FAIL", "checks": checks}


class GenerateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def generate(self, mesh, size, operations=(), out="out", **kwargs):
        source = to_gltf_y_up(mesh, self.dir / "baked.glb")
        kwargs.setdefault("printable", FAST)
        request = StageRequest(
            source_path=source,
            source_kind="GPU_BAKED",
            plan={"generative": GENERATE, "operations": list(operations)},
            max_dimension_mm=size,
            **kwargs,
        )
        return run_stage(request, self.dir / out)


class CleanupThenScaleTests(GenerateTest):
    def test_large_generation_is_cleaned_at_40mm_and_scaled(self):
        normalised = box(1, 1, 0.5)
        outcome = self.generate(normalised, 100.0)
        result = outcome["result"]
        report = result["printable"]
        self.assertEqual(report["cleanup_longest_mm"], 40.0)
        self.assertAlmostEqual(report["cleanup_scale"], 2.5, delta=0.01)
        self.assertAlmostEqual(max(result["mesh"]["bboxMm"].values()), 100.0, 3)
        # report lengths are at the final size: the grid seen at 100 mm is 100/64 per cell
        self.assertAlmostEqual(report["voxel_mm"], 100 / 64, delta=0.01)
        self.assertAlmostEqual(report["min_wall_target_mm"], 0.7 * 2.5, delta=0.01)
        remeshed = next(w for w in result["warnings"] if w["code"] == "REMESHED")
        self.assertIn(f"{100 / 64:.2f}mm", remeshed["message"])

    def test_wall_rules_set_the_target_at_the_final_size(self):
        # 73번 후보: A keeps the 40 mm target (x2.5), B/C aim at the final size, D does too but
        # not under 4 cells of the cleanup grid (FAST: 40/64 mm a cell, so 2.5 mm at 40 mm)
        expected = {
            ("CURRENT", 1.0): (0.7 * 2.5, 0.6 * 2.5),
            ("FINAL", 1.0): (1.0, 0.6),
            ("FINAL", 0.7): (0.7, 0.6),
            ("CELL_FLOOR", 1.0): (4 * 100 / 64, 0.6),
        }
        for (rule, final), (target, below) in expected.items():
            with self.subTest(rule=rule, final=final):
                settings = replace(FAST, wall_rule=rule, final_wall_mm=final)
                outcome = self.generate(
                    box(1, 1, 0.5), 100.0, out=f"{rule}{final}", printable=settings
                )
                report = outcome["result"]["printable"]
                self.assertEqual(report["wall_rule"], rule)
                self.assertAlmostEqual(report["wall_upscale"], 2.5, delta=0.001)
                self.assertAlmostEqual(report["min_wall_target_mm"], target, delta=0.01)
                self.assertAlmostEqual(report["extra_pass_below_mm"], below, delta=0.01)

    def test_wall_upscale_includes_the_build_volume_fit(self):
        # 64번: a 200 mm request came out 146 mm; the wall target must follow what is printed
        settings = replace(FAST, wall_rule="FINAL")
        report = self.generate(box(1, 0.9, 0.5), 200.0, printable=settings)["result"]
        printable = report["printable"]
        self.assertLess(printable["fit_factor"], 1.0)
        # expected before the cleanup; the applied scale (cleanup_scale) also takes off the
        # grid surface's overshoot, a voxel on this coarse 64-cell test grid
        self.assertAlmostEqual(
            printable["wall_upscale"] / printable["cleanup_scale"], 1.0, delta=0.02
        )
        self.assertAlmostEqual(printable["min_wall_target_mm"], 1.0, delta=0.01)

    def test_scaled_result_is_the_40mm_result_made_larger(self):
        shape = box_with_fin(0.3)
        shape.apply_scale(1 / 20)
        small = self.generate(shape, 40.0, out="small")["result"]
        large = self.generate(shape, 100.0, out="large")["result"]
        self.assertIsNone(small["printable"]["cleanup_longest_mm"])
        ratio = large["mesh"]["volumeMm3"] / small["mesh"]["volumeMm3"]
        self.assertAlmostEqual(ratio, 2.5**3, delta=2.5**3 * 0.01)
        # the 0.3 mm fin was thickened at 40 mm, so it is 2.5 times that after scaling
        wall = next(
            c for c in large["dfmPreview"]["checks"] if c["ruleCode"] == "MIN_WALL"
        )
        self.assertGreater(wall["measured"], 0.6 * 2)

    def test_actual_size_cleanup_can_be_chosen(self):
        outcome = self.generate(box(1, 1, 0.5), 100.0, cleanup_longest_mm=None)
        report = outcome["result"]["printable"]
        self.assertIsNone(report["cleanup_longest_mm"])
        self.assertIsNone(report["cleanup_scale"])
        self.assertAlmostEqual(report["voxel_mm"], 100 / 64, delta=0.01)

    def test_resize_is_applied_once_and_the_hole_is_cut_at_the_final_size(self):
        operations = [
            {"op": "RESIZE", "axis": "LONGEST", "targetMm": 80.0},
            {"op": "HOLE", "face": "TOP", "diameterMm": 5.0, "through": True},
        ]
        outcome = self.generate(box(1, 1, 0.5), 30.0, operations)
        result = outcome["result"]
        report = result["printable"]
        # the leading RESIZE is folded into the size the result is scaled to (80 mm, not
        # 80/30 times that), and applied again exactly: only the grid's surface offset is left
        # to correct (a few % on this coarse 64-cell test grid)
        self.assertEqual(report["cleanup_longest_mm"], 40.0)
        self.assertAlmostEqual(report["cleanup_scale"], 2.0, delta=0.01)
        self.assertAlmostEqual(max(result["mesh"]["bboxMm"].values()), 80.0, 3)
        self.assertLess(abs(result["operations"][0]["factor"][0] - 1), 0.05)
        stl = trimesh.load(self.dir / "out" / "result.stl", force="mesh")
        centre = stl.bounds.mean(axis=0)
        probes = centre + np.array([[0, 0, 0], [3.0, 0, 0], [0, 3.0, 0]])
        # empty on the hole axis, solid 0.5 mm outside a 5 mm hole: cut at the final size
        self.assertEqual(inside(stl, probes), [False, True, True])

    def test_build_volume_fit_is_judged_at_the_scaled_size(self):
        outcome = self.generate(box(1, 0.9, 0.5), 200.0)
        result = outcome["result"]
        self.assertIn("SCALED_TO_FIT", codes(result))
        self.assertLess(result["printable"]["fit_factor"], 1.0)
        self.assertLessEqual(result["mesh"]["bboxMm"]["y"], 125.0)
        self.assertEqual(result["printable"]["build_volume"], "PASS")

    def test_request_at_the_build_limit_is_not_shrunk(self):
        # 61번 검토 P2: 125 mm along Y (the device limit) came back 123.7 mm and SCALED_TO_FIT,
        # because the fit was judged on the grid surface, a fraction of a cell outside
        deep = box(0.7, 1.0, 0.7)
        for label, kwargs, size, operations in (
            ("scaled", {}, 125.0, ()),
            ("actual", {"cleanup_longest_mm": None}, 125.0, ()),
            (
                "resize",
                {},
                40.0,
                ({"op": "RESIZE", "axis": "LONGEST", "targetMm": 125.0},),
            ),
        ):
            with self.subTest(label):
                outcome = self.generate(deep, size, operations, out=label, **kwargs)
                result = outcome["result"]
                self.assertAlmostEqual(result["mesh"]["bboxMm"]["y"], 125.0, 3)
                self.assertNotIn("SCALED_TO_FIT", codes(result))
                self.assertEqual(result["printable"]["fit_factor"], 1.0)

    def test_target_that_fits_exactly_is_not_failed_by_the_grid_surface(self):
        # 62번 검토: a 160 x 125 x 130 mm target came out 125.14 mm deep and OUT_OF_BUILD_VOLUME
        block = box(1.0, 125 / 160, 130 / 160)
        for label, kwargs in (("scaled", {}), ("actual", {"cleanup_longest_mm": None})):
            with self.subTest(label):
                result = self.generate(block, 160.0, out=label, **kwargs)["result"]
                bbox = result["mesh"]["bboxMm"]
                self.assertLessEqual(bbox["y"], 125.0)
                # shrunk only by the grid surface's overshoot: about a voxel on this coarse
                # 64-cell test grid (2.5 mm), a fraction of 0.4 mm on the real 384-cell grid
                self.assertGreater(bbox["x"], 157.0)
                self.assertLess(result["printable"]["exact_fit_scale"], 1.0)
                self.assertNotIn("SCALED_TO_FIT", codes(result))
                self.assertEqual(result["printable"]["fit_factor"], 1.0)

    def test_repair_that_drops_a_part_is_not_kept(self):
        # 61번 검토 P2: a second pass that dropped a part and lifted the wall check WARN -> PASS
        # was kept, and the final checks passed it
        body = box(60, 30, 40)
        prop = box(6, 13, 14)
        prop.apply_translation((0, 40, 0))
        before_mesh = trimesh.util.concatenate([body, prop])
        lost = PrintableReport(
            path="voxel",
            wrap_reached=True,
            dropped_components=1,
            dropped_volume_share=0.015,
            dropped_pieces=[{"share": 0.015, "extent": 0.22}],
            lost_parts=1,
        )
        before = dfm(MIN_WALL="WARN")
        before["verdict"] = "WARN"
        request = StageRequest(
            source_path=self.dir / "unused.glb",
            source_kind="GPU_BAKED",
            plan={"generative": GENERATE, "operations": []},
            max_dimension_mm=60.0,
        )
        report = PrintableReport(path="voxel")
        ctx = {
            "request": request,
            "workdir": self.dir,
            "report": report,
            "timing": {},
            "details": [],
        }
        with (
            patch.object(stage, "make_printable", return_value=(body, lost)),
            patch.object(stage, "judge") as judged,
        ):
            final, files, verdict, _ = stage._repair_pass(
                ctx, before_mesh, before, [], True, False
            )
        judged.assert_not_called()
        self.assertIs(final, before_mesh)
        self.assertIs(verdict, before)
        self.assertEqual(len(files), 2)
        self.assertFalse(report.repair_pass["kept"])
        self.assertEqual(report.repair_pass["shape_loss"], ["PART_LOST"])

    def test_shape_edit_and_small_generation_keep_the_actual_size(self):
        factor = stage._cleanup_factor
        request = StageRequest(
            source_path=Path("x"),
            source_kind="GPU_BAKED",
            plan={"generative": {**GENERATE, "mode": "SHAPE_EDIT"}},
        )
        self.assertEqual(factor(request, box(1, 1, 1), 100.0), 100.0)
        request = StageRequest(
            source_path=Path("x"),
            source_kind="GPU_BAKED",
            plan={"generative": GENERATE},
        )
        self.assertEqual(factor(request, box(1, 1, 1), 30.0), 30.0)
        self.assertEqual(factor(request, box(1, 1, 1), 100.0), 40.0)


class ShapeLossTests(GenerateTest):
    def report(self, **fields):
        base = dict(
            path="voxel",
            wrap_reached=True,
            filled_interior=2.0,
            hollow_probe_interior=2.0,
            dropped_volume_share=0.0,
            lost_parts=0,
        )
        return PrintableReport(**{**base, **fields})

    def recorded(self, *pairs):
        """A report whose dropped pieces are `pairs` of (volume share, extent ratio)."""
        report = PrintableReport(path="voxel", wrap_reached=True)
        DroppedParts(len(pairs), sum(p[0] for p in pairs), tuple(pairs)).record(
            report, PrintableSettings()
        )
        return report

    def test_signals(self):
        self.assertEqual(shape_loss(self.report()), [])
        hollow = self.report(wrap_reached=False, filled_interior=0.3)
        self.assertEqual(shape_loss(hollow), ["HOLLOW"])
        # an object meant to be open is allowed to be hollow
        self.assertEqual(shape_loss(hollow, closed=False), [])
        # a thin solid has no inside to find: a larger wrap gives none either (61번 P1)
        plate = self.report(
            wrap_reached=False, filled_interior=0.0, hollow_probe_interior=0.0
        )
        self.assertEqual(shape_loss(plate), [])
        # the open-shell fill made it solid although the wrap fell short (A7, B8 in F9)
        self.assertEqual(
            shape_loss(self.report(wrap_reached=False, filled_interior=0.9)), []
        )
        broken = self.report(
            wrap_reached=False, filled_interior=0.9, dropped_volume_share=0.24
        )
        self.assertEqual(shape_loss(broken), ["BODY_BROKEN"])
        # the same share with a wrap that reached its target is a separate check (part lost)
        self.assertEqual(shape_loss(self.report(dropped_volume_share=0.04)), [])
        self.assertEqual(shape_loss(self.recorded((0.01, 0.3))), ["PART_LOST"])
        self.assertEqual(shape_loss(self.recorded((0.01, 0.05))), [])  # a crumb
        # a kept part apart from the body (69번 공룡 머리); one solid with a kept void is not
        self.assertEqual(shape_loss(self.report(solid_parts=2)), ["PART_DETACHED"])
        self.assertEqual(shape_loss(self.report(solid_parts=1)), [])
        self.assertEqual(shape_loss(self.recorded((0.003, 0.3))), [])  # dust
        # a bulky short piece first must not hide a long one behind it (61번 P2)
        second = self.recorded((0.0245, 0.08), (0.0191, 0.2))
        self.assertEqual(shape_loss(second), ["PART_LOST"])
        # judged on unrounded values: 0.004996 rounds to the 0.005 line but is under it
        self.assertEqual(shape_loss(self.recorded((0.004996, 0.3))), [])
        self.assertEqual(shape_loss(self.report(path="keep", wrap_reached=None)), [])

    def test_every_dropped_piece_is_listed(self):
        rod = trimesh.creation.box(extents=(2, 2, 12))
        rod.apply_translation((25, 0, 0))
        crumb = trimesh.creation.icosphere(radius=0.5)
        crumb.apply_translation((-25, 0, 0))
        _, dropped = keep_main_parts(
            trimesh.util.concatenate([box(), rod, crumb]), 0.05
        )
        self.assertEqual(dropped.count, 2)
        # the crumb is under 0.1 % of the volume: noise, counted but not listed
        self.assertEqual(len(dropped.pieces), 1)
        share, extent = dropped.pieces[0]
        self.assertAlmostEqual(share, 48 / (4000 + 48), delta=0.001)
        self.assertAlmostEqual(extent, 12 / 51, delta=0.01)

    def test_second_dropped_piece_is_judged_too(self):
        # 61번 검토: a short bulky piece (2.45 %, 8 % long) and a long thin one (1.91 %, 20 %)
        body = trimesh.creation.box(extents=(100, 20, 10))
        compact = trimesh.creation.box(extents=(8, 8, 8))
        compact.apply_translation((0, 32, 0))
        long_fine = trimesh.creation.box(extents=(20, 10, 2))
        long_fine.apply_translation((0, -32, 0))
        _, dropped = keep_main_parts(
            trimesh.util.concatenate([body, compact, long_fine]), 0.05
        )
        report = PrintableReport(path="voxel", wrap_reached=True)
        dropped.record(report, PrintableSettings())
        self.assertEqual(len(report.dropped_pieces), 2)
        self.assertEqual(shape_loss(report), ["PART_LOST"])

    def test_a_lost_part_behind_twenty_listed_pieces_is_found(self):
        # 62번 검토: twenty short pieces listed first, the 21st a long one (0.53 %, 20 %)
        parts = [box(100, 20, 10)]
        for y in (30, -30):
            for i in range(10):
                cube = box(5, 5, 5)
                cube.apply_translation((-45 + 10 * i, y, 0))
                parts.append(cube)
        rod = box(20, 3, 2)
        rod.apply_translation((0, 50, 0))
        parts.append(rod)
        _, dropped = keep_main_parts(trimesh.util.concatenate(parts), 0.05)
        report = PrintableReport(path="voxel", wrap_reached=True)
        dropped.record(report, PrintableSettings())
        self.assertEqual(dropped.count, 21)
        self.assertEqual(len(report.dropped_pieces), 20)
        self.assertTrue(all(p["extent"] < 0.1 for p in report.dropped_pieces))
        self.assertEqual(report.lost_parts, 1)
        self.assertEqual(shape_loss(report), ["PART_LOST"])

    def test_a_sealed_void_shell_is_filled_not_lost(self):
        # 69번: a wall pass sealed a gap; the void's inner shell (4.2 % of the volume, 30 % long)
        # was blocked as PART_LOST. A real loose rod next to it still counts.
        void = box(6, 6, 10)
        void.invert()
        rod = box(2, 2, 12)
        rod.apply_translation((25, 0, 0))
        kept, dropped = keep_main_parts(
            trimesh.util.concatenate([box(20, 20, 20), void, rod]), 0.05
        )
        self.assertEqual((dropped.count, dropped.voids), (1, 1))
        self.assertAlmostEqual(dropped.void_mm3, 360, delta=1)
        self.assertEqual(len(kept.split()), 1)
        report = PrintableReport(
            path="voxel", wrap_reached=True, cavity_filled_mm3=10.0
        )
        dropped.record(report, PrintableSettings())
        self.assertEqual(report.lost_parts, 1)  # the rod
        self.assertEqual(report.voids_filled, 1)
        self.assertAlmostEqual(report.cavity_filled_mm3, 370, delta=1)
        _, dropped = keep_main_parts(
            trimesh.util.concatenate([box(20, 20, 20), void]), 0.05
        )
        report = PrintableReport(path="voxel", wrap_reached=True)
        dropped.record(report, PrintableSettings())
        self.assertEqual(shape_loss(report), [])
        self.assertEqual(report.dropped_components, 0)

    def test_only_an_inner_shell_inside_the_body_is_a_void(self):
        # 70번 Codex: an upload with a reversed piece outside the body lost its loose-part
        # warning. Inside: a void; outside, reversed or not: a loose piece.
        def upload(center, reverse):
            small = box(2, 2, 2)
            if reverse:
                small.invert()
            small.apply_translation(center)
            return trimesh.util.concatenate([box(10, 10, 10), small])

        cases = {
            "inside reversed": ((0, 0, 0), True, (0, 1)),
            "outside reversed": ((9, 0, 0), True, (1, 0)),
            "outside": ((9, 0, 0), False, (1, 0)),
        }
        for name, (center, reverse, expected) in cases.items():
            with self.subTest(name):
                _, dropped = keep_main_parts(upload(center, reverse), 0.05)
                self.assertEqual((dropped.count, dropped.voids), expected)
                _, report = make_printable(upload(center, reverse), mm_per_unit=1.0)
                self.assertEqual(report.path, "keep")
                codes = [w["code"] for w in report.warnings]
                self.assertEqual("LOOSE_PARTS_REMOVED" in codes, expected[0] == 1)
                self.assertEqual(report.cavity_filled_mm3 > 0, expected[1] == 1)

    def test_a_reversed_bar_across_a_gap_is_not_a_void(self):
        # 71번 Codex: every corner of the bar is inside the U-shaped body, its faces cross the gap
        polygon = [
            (-5, -5),
            (5, -5),
            (5, 5),
            (2, 5),
            (2, -2),
            (-2, -2),
            (-2, 5),
            (-5, 5),
        ]
        faces = [[0, 1, 4], [0, 4, 5], [0, 5, 6], [0, 6, 7], [1, 2, 3], [1, 3, 4]]
        body = trimesh.creation.extrude_triangulation(
            np.asarray(polygon), np.asarray(faces), 10
        )
        bar = box(6, 1, 1)
        bar.apply_translation((0, 2, 5))
        bar.invert()
        _, dropped = keep_main_parts(trimesh.util.concatenate([body, bar]), 0.05)
        self.assertEqual((dropped.count, dropped.voids), (1, 0))
        # the same bar sunk in one leg is a void
        inner = box(1, 1, 3)
        inner.apply_translation((-3.5, 0, 5))
        inner.invert()
        _, dropped = keep_main_parts(trimesh.util.concatenate([body, inner]), 0.05)
        self.assertEqual((dropped.count, dropped.voids), (0, 1))

    def test_no_main_part_drops_nothing(self):
        # 72번 Codex: 68 tiles, none 5 % of the volume, left nothing and failed with TypeError
        tiles = []
        for i in range(25):
            tile = box(4, 4, 2)
            tile.apply_translation((6 * (i % 5), 6 * (i // 5), 0))
            tiles.append(tile)
        mesh = trimesh.util.concatenate(tiles)
        kept, dropped = keep_main_parts(mesh, 0.05)
        self.assertEqual(len(kept.split()), 25)
        self.assertEqual((dropped.count, dropped.voids), (0, 0))

    def test_surface_points_come_in_chunks(self):
        # 72번 Codex: a CAD upload of large triangles made 5.6 GiB of surface points at once
        mesh = box(30, 30, 3)
        pitch = 0.1
        whole = np.concatenate(list(printable.surface_chunks(mesh, pitch)))
        chunks = list(printable.surface_chunks(mesh, pitch, max_points=500))
        self.assertGreater(len(chunks), 3)
        np.testing.assert_array_equal(np.concatenate(chunks), whole)
        np.testing.assert_array_equal(printable.surface_points(mesh, pitch), whole)

    def test_contour_of_a_sealed_void_is_an_inner_shell(self):
        # the contour faces out of the solid, so a void sealed inside comes out as a shell of
        # negative volume, which keep_main_parts fills instead of calling it a lost part
        solid = np.zeros((40, 40, 40), bool)
        solid[4:36, 4:36, 4:36] = True
        solid[18:22, 18:22, 15:25] = False
        mesh, _ = contour_solid(solid, np.zeros(3), 0.5, 300_000, parallel=False)
        self.assertEqual(len(mesh.split(only_watertight=False)), 2)
        _, dropped = keep_main_parts(mesh, 0.05)
        self.assertEqual((dropped.count, dropped.voids), (0, 1))
        self.assertEqual(dropped.pieces, ())

    def test_thin_solid_plate_is_not_hollow(self):
        # 61번 검토 P1: a solid 40 x 22 x 0.36 mm plate has no inside, and was failed as HOLLOW
        plate = trimesh.creation.box(extents=(40, 22, 0.36))
        _, report = make_printable(
            plate,
            mm_per_unit=1.0,
            min_wall_mm=0.6,
            force_remesh=True,
            fill_hollow=True,
            openings=[],
            settings=FAST,
        )
        self.assertFalse(report.wrap_reached)
        self.assertLess(report.filled_interior, 0.5)
        self.assertLess(report.hollow_probe_interior, 0.5)
        self.assertEqual(shape_loss(report), [])
        plate.apply_scale(1 / 40)
        self.assertIn("result", self.generate(plate, 40.0))

    def test_probe_finds_an_inside_the_small_wrap_misses(self):
        # a thin-walled box with 6 mm holes top and bottom: the 2-cell wrap cannot seal the holes,
        # a 12-cell wrap can. (In make_printable the open-shell fill then fills such a void; a
        # hollow the fill leaves is a thin double-shell gap, as in F9 A3 at 100 mm.)
        shell = trimesh.boolean.difference(
            [box(40, 40, 40), box(38, 38, 38)], engine="manifold"
        )
        holed = trimesh.boolean.difference([shell, box(6, 6, 50)], engine="manifold")
        pitch = 40 / 64
        _, _, _, counts = voxel_solid(holed, pitch, probe_cells=12)
        self.assertLess(counts["after"], 0.5 * counts["shell"])
        self.assertGreaterEqual(counts["probe"], 0.5 * counts["shell"])
        _, _, _, counts = voxel_solid(holed, pitch)
        self.assertEqual(counts["probe"], counts["after"])

    def test_wrap_and_interior_are_reported(self):
        _, report = make_printable(
            box(), mm_per_unit=1.0, force_remesh=True, fill_hollow=True, settings=FAST
        )
        self.assertTrue(report.wrap_reached)
        self.assertGreater(report.wrap_interior_before, 0.5)
        self.assertEqual(report.wrap_interior_after, report.wrap_interior_before)
        self.assertGreaterEqual(report.filled_interior, report.wrap_interior_after)
        self.assertEqual(report.shape_loss, [])

    def test_generation_with_a_detached_kept_part_is_not_returned(self):
        # 69번: the head floated 7.2 mm from the body; at 5.5 % of the volume it was kept
        head = box(8, 8, 8)
        head.apply_translation((20, 0, 0))
        shape = trimesh.util.concatenate([box(20, 20, 10), head])
        shape.apply_scale(1 / 40)
        failure = self.generate(shape, 40.0)["failure"]
        self.assertEqual(failure["details"]["cause"], "SHAPE_LOST")
        self.assertEqual(failure["details"]["signals"], ["PART_DETACHED"])
        self.assertEqual(
            failure["message"],
            "만든 모양에서 일부 부품이 몸과 떨어져 있어요. "
            "다시 만들면 다른 모양으로 만들어져요.",
        )

    def test_generation_that_lost_a_part_is_not_returned(self):
        # a part the generator left apart from the body (a drone's basket, a penguin's fish)
        rod = trimesh.creation.box(extents=(2, 2, 12))
        rod.apply_translation((16, 0, 0))
        shape = trimesh.util.concatenate([box(20, 20, 10), rod])
        shape.apply_scale(1 / 40)
        outcome = self.generate(shape, 40.0)
        failure = outcome["failure"]
        self.assertEqual(failure["code"], "NOT_REPAIRABLE")
        self.assertTrue(failure["retryable"])
        self.assertEqual(failure["details"]["cause"], "SHAPE_LOST")
        self.assertEqual(failure["details"]["signals"], ["PART_LOST"])
        self.assertEqual(
            failure["message"],
            "만드는 중에 일부 부품이 몸에서 떨어져 빠졌어요. "
            "다시 만들면 다른 모양으로 만들어져요.",
        )

    def test_shape_edit_only_records_the_signals(self):
        rod = trimesh.creation.box(extents=(2, 2, 12))
        rod.apply_translation((16, 0, 0))
        shape = trimesh.util.concatenate([box(20, 20, 10), rod])
        source = to_gltf_y_up(shape, self.dir / "edit.glb")
        plan = {"generative": {**GENERATE, "mode": "SHAPE_EDIT"}, "operations": []}
        request = StageRequest(
            source_path=source,
            source_kind="GPU_BAKED",
            plan=plan,
            mm_per_unit=1.0,
            printable=FAST,
        )
        result = run_stage(request, self.dir / "edit")["result"]
        self.assertEqual(result["printable"]["shape_loss"], ["PART_LOST"])


class WallTargetTests(unittest.TestCase):
    def test_targets_and_extra_pass_line(self):
        wall_target = printable._wall_target
        pitch = 40 / 384
        current = PrintableSettings()
        self.assertEqual(wall_target(None, pitch, 2.5, current), (None, None))
        self.assertEqual(wall_target(0.6, pitch, 2.5, current), (0.7, 0.6))
        for rule in ("FINAL", "CELL_FLOOR"):
            # not enlarged (40 mm and under): every rule is the current one
            settings = replace(current, wall_rule=rule)
            self.assertEqual(wall_target(0.6, pitch, 1.0, settings), (0.7, 0.6))
        final10 = replace(current, wall_rule="FINAL", final_wall_mm=1.0)
        final07 = replace(current, wall_rule="FINAL", final_wall_mm=0.7)
        for settings, target in ((final10, 0.4), (final07, 0.28)):
            got = wall_target(0.6, pitch, 2.5, settings)
            self.assertAlmostEqual(got[0], target)
            self.assertAlmostEqual(
                got[1], 0.24
            )  # the extra-pass line: 0.6 mm at 100 mm
        floor = replace(current, wall_rule="CELL_FLOOR")
        # 100 mm: 0.28 mm is under 4 cells (0.417 mm), so the floor holds; 1.04 mm when enlarged
        self.assertAlmostEqual(wall_target(0.6, pitch, 2.5, floor)[0], 4 * pitch)
        # 20 mm cleaned at 40 mm would not enlarge; a 41 mm request is above the floor
        self.assertAlmostEqual(
            wall_target(0.6, pitch, 41 / 40, floor)[0], 0.7 * 40 / 41
        )
        with self.assertRaises(ValueError):
            wall_target(0.6, pitch, 2.5, replace(current, wall_rule="THIN"))


class FailingFullBallTests(unittest.TestCase):
    def test_full_ball_only_for_a_thinner_candidate(self):
        full_ball = printable._full_ball
        d = replace(PrintableSettings(), wall_rule="CELL_FLOOR")
        d_prime = replace(d, failing_full_ball=True)
        self.assertIsNone(full_ball(0.6, 0.417, d))
        self.assertAlmostEqual(full_ball(0.6, 0.417, d_prime), 0.7)
        # A (or no enlargement): the target is already the full one
        self.assertIsNone(
            full_ball(0.6, 0.7, replace(PrintableSettings(), failing_full_ball=True))
        )

    def test_failing_probes_get_the_full_ball(self):
        # 73번 D': a probe under the extra-pass line gets the 0.7 mm ball, one only under the
        # candidate's 0.417 mm target keeps the small ball
        pitch = 0.1
        solid = np.zeros((60, 60, 60), bool)
        lo = np.zeros(3)
        points = np.array([[1.5, 3.0, 3.0], [4.5, 3.0, 3.0]])
        inward = np.array([[1.0, 0, 0], [1.0, 0, 0]])
        probes = (points, inward, np.array([0.1, 0.35]))
        _, small = printable._reinforce(
            solid, lo, pitch, probes, 0.417, 0.24, 1.0, None
        )
        _, mixed = printable._reinforce(solid, lo, pitch, probes, 0.417, 0.24, 1.0, 0.7)
        self.assertGreater(mixed, small)
        failing_only = (points[:1], inward[:1], np.array([0.1]))
        _, alone = printable._reinforce(
            solid, lo, pitch, failing_only, 0.417, 0.24, 1.0, 0.7
        )
        _, full = printable.reinforce_thin_spots(
            solid, lo, pitch, failing_only, 0.7, ball=0.7
        )
        self.assertEqual(alone, full)


class WallPassStopTests(unittest.TestCase):
    def test_passes_go_on_while_a_probe_is_thin_even_if_the_share_rounds_to_zero(self):
        real = printable.wall_stats
        calls = []

        def rounded_to_zero(mesh, target):
            stats, probes = real(mesh, target)
            calls.append(len(probes[0]))
            return {**stats, "thin_area_share": 0.0}, probes

        with patch.object(printable, "wall_stats", side_effect=rounded_to_zero):
            _, report = make_printable(
                box_with_fin(0.3),
                mm_per_unit=1.0,
                min_wall_mm=0.6,
                force_remesh=True,
                settings=FAST,
            )
        self.assertGreater(calls[0], 0)
        self.assertGreater(len(report.wall_passes), 1)
        # it stops at the first pass with nothing thin left, or at a cap
        stops = [i for i, n in enumerate(calls) if n == 0]
        if stops:
            self.assertEqual(len(report.wall_passes), stops[0] + 1)
        else:
            self.assertGreaterEqual(len(report.wall_passes), 1 + FAST.extra_wall_passes)

    def passes_for(self, thicknesses):
        """Wall passes run when each measurement finds probes of `thicknesses[i]` mm (scripted)."""
        script = iter(thicknesses)

        def scripted(mesh, target):
            values = np.asarray(next(script, []), float)
            n = len(values)
            stats = {"p01_mm": 1.0, "min_mm": float(values.min()) if n else 1.0}
            stats["thin_area_share"] = 0.0
            return stats, (np.zeros((n, 3)), np.zeros((n, 3)), values)

        with (
            patch.object(printable, "wall_stats", side_effect=scripted),
            patch.object(
                printable, "reinforce_thin_spots", side_effect=lambda s, *a, **k: (s, 0)
            ),
        ):
            _, report = make_printable(
                box(),
                mm_per_unit=1.0,
                min_wall_mm=0.6,
                force_remesh=True,
                settings=FAST,
            )
        return len(report.wall_passes)

    def test_failing_spots_get_more_passes_than_spots_under_the_margin(self):
        usual = 1 + FAST.extra_wall_passes
        # under the 0.7 mm target but over the 0.6 mm minimum: the usual cap
        self.assertEqual(self.passes_for([[0.65]] * 10), usual)
        # still under the material minimum: up to failing_wall_passes more (43번 helmet)
        self.assertEqual(
            self.passes_for([[0.3]] * 10), usual + FAST.failing_wall_passes
        )
        # the extra passes stop once nothing under the minimum is left
        self.assertEqual(self.passes_for([[0.3]] * usual + [[0.65]] * 5), usual + 1)
        # nothing thin: no reinforcement at all
        self.assertEqual(self.passes_for([[]]), 1)


class FailureCauseTests(unittest.TestCase):
    def test_dfm_cause(self):
        self.assertEqual(
            dfm_cause(dfm(MESH_ERROR="WARN", MIN_WALL="FAIL")), "MESH_ERROR"
        )
        self.assertEqual(dfm_cause(dfm(MIN_WALL="FAIL")), "MIN_WALL")
        self.assertEqual(dfm_cause(dfm(BUILD_VOLUME="FAIL")), "BUILD_VOLUME")
        self.assertEqual(dfm_cause(dfm(MIN_WALL="UNMEASURED")), "WALL_UNMEASURED")
        for cause in ("MESH_ERROR", "MIN_WALL", "BUILD_VOLUME", "WALL_UNMEASURED"):
            self.assertIn(cause, stage.FAILURE_CAUSES)

    def test_shape_lost_message_names_the_body_before_a_part(self):
        main = stage._main_signal
        self.assertEqual(main(["HOLLOW", "BODY_BROKEN", "PART_LOST"]), "BODY_BROKEN")
        self.assertEqual(main(["HOLLOW", "PART_LOST"]), "HOLLOW")
        self.assertEqual(main(["PART_LOST"]), "PART_LOST")
        self.assertEqual(main(["PART_DETACHED", "PART_LOST"]), "PART_LOST")
        self.assertEqual(main(["PART_DETACHED"]), "PART_DETACHED")
        self.assertEqual(
            set(stage.SHAPE_LOST_MESSAGES),
            {"HOLLOW", "BODY_BROKEN", "PART_LOST", "PART_DETACHED"},
        )

    def test_scale_result_keeps_the_report_in_final_millimetres(self):
        out, report = make_printable(
            box(), mm_per_unit=1.0, min_wall_mm=0.6, force_remesh=True, settings=FAST
        )
        volume, cell = out.volume, report.voxel_mm
        big = scale_result(out, report, 2.0, box().extents * 2.0)
        applied = big.extents.max() / out.extents.max()
        self.assertAlmostEqual(big.volume, volume * 8, delta=volume * 0.001)
        self.assertAlmostEqual(report.volume_mm3, big.volume, places=1)
        self.assertAlmostEqual(report.voxel_mm, cell * 2, 3)
        self.assertEqual(report.cleanup_scale, 2.0)
        self.assertAlmostEqual(applied, 2.0, 6)
        self.assertEqual(report.fit_factor, 1.0)

    def test_reported_scale_is_the_one_applied_when_fitted(self):
        # 62번 검토: a second fit correction applied 3.4375 while 3.867 was reported
        out, report = make_printable(
            box(), mm_per_unit=1.0, min_wall_mm=0.6, force_remesh=True, settings=FAST
        )
        big = scale_result(out, report, 10.0, box().extents * 10.0)
        applied = big.extents.max() / out.extents.max()
        self.assertAlmostEqual(report.cleanup_scale, applied, 5)
        self.assertLess(report.fit_factor, 1.0)
        self.assertIn("SCALED_TO_FIT", codes(report))
        self.assertEqual(report.build_volume, "PASS")

    def test_side_by_side_or_sequential_distances_give_the_same_mesh(self):
        results = []
        for limit in (None, 0):
            settings = PrintableSettings(
                voxels_per_longest=64,
                min_voxel_mm=0.08,
                target_faces=60_000,
                parallel_distance_max_cells=limit,
            )
            out, report = make_printable(
                box_with_fin(0.3),
                mm_per_unit=1.0,
                min_wall_mm=0.6,
                force_remesh=True,
                settings=settings,
            )
            results.append((out, report))
        (a, ra), (b, rb) = results
        self.assertTrue(ra.parallel_distance)
        self.assertFalse(rb.parallel_distance)
        self.assertGreater(ra.grid_cells, 0)
        np.testing.assert_array_equal(a.vertices, b.vertices)
        np.testing.assert_array_equal(a.faces, b.faces)


if __name__ == "__main__":
    unittest.main()
