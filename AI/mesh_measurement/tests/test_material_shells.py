"""Single-body cavities are measured; disconnected or invalid shells stay unknown."""

import unittest
from pathlib import Path
import tempfile
import time
from unittest.mock import patch

import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.wall_thickness import measure_verified_wall
from mesh_measurement.local_wall import inspect_local_wall
from mesh_measurement.wall_settings import WallSettings
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.analysis_budget import AnalysisBudget
from mesh_measurement.integrated_analysis import analyze_file


def hollow():
    outer = trimesh.creation.box(extents=[20, 20, 20])
    inner = trimesh.creation.box(extents=[16, 16, 16])
    inner.invert()
    return trimesh.util.concatenate([outer, inner])


class MaterialShellTests(unittest.TestCase):
    def test_mm_and_inch_outputs_cross_worker_boundary(self):
        import sys

        sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "backend/worker"))
        from analysis_worker.results import validate_measurements

        for unit in ("MM", "INCH"):
            with self.subTest(unit=unit), tempfile.TemporaryDirectory() as folder:
                mesh = hollow()
                if unit == "INCH":
                    mesh.apply_scale(1 / 25.4)
                source = Path(folder) / "input.stl"
                mesh.export(source)
                result = analyze_file(
                    source,
                    unit,
                    {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45},
                    Path(folder),
                    budget=AnalysisBudget(time.monotonic() + 120),
                )
                self.assertIs(validate_measurements(result), result)
                self.assertAlmostEqual(result["volumeMm3"], 3904, delta=0.01)
                self.assertAlmostEqual(result["wallLocalMinMm"], 2, delta=0.001)
                self.assertTrue(result["hasEnclosedCavity"])
                # 441: 국소 벽이 표면 전체를 재므로 미세 피처 전체 최솟값도 벽 2mm로 정해진다
                self.assertAlmostEqual(result["minFeatureMm"], 2, delta=0.001)
                self.assertEqual(
                    result["measurementStatus"]["minFeatureMm"]["state"], "MEASURED"
                )

    def test_crossing_touching_and_open_shells_are_not_accepted(self):
        for translation, opening in (
            ([4, 0, 0], False),
            ([2, 0, 0], False),
            ([0, 0, 0], True),
        ):
            outer = trimesh.creation.box(extents=[20, 20, 20])
            inner = trimesh.creation.box(extents=[16, 16, 16])
            inner.invert()
            inner.apply_translation(translation)
            if opening:
                inner.update_faces(list(range(11)))
            report = inspect_geometry(
                trimesh.util.concatenate([outer, inner]),
                "MM",
                InspectionSettings(repair=False),
            )
            self.assertIsNone(report["volumeMm3"])
            self.assertNotEqual(
                (report.get("materialShells") or {}).get("state"), "VERIFIED"
            )

    def test_material_island_inside_void_is_outside_scope(self):
        island = trimesh.creation.box(extents=[2, 2, 2])
        report = inspect_geometry(trimesh.util.concatenate([hollow(), island]), "MM")
        self.assertIsNone(report["volumeMm3"])
        self.assertEqual(
            report["materialShells"]["reasonCode"],
            "MULTIPLE_MATERIAL_BODIES_UNSUPPORTED",
        )

    def test_hollow_body_volume_and_opposing_wall(self):
        mesh = hollow()
        report = inspect_geometry(mesh, "MM")
        self.assertEqual(report["materialShells"]["state"], "VERIFIED")
        self.assertAlmostEqual(report["volumeMm3"], 3904)
        p01, record = measure_verified_wall(mesh, report)
        self.assertEqual(record["state"], "MEASURED")
        self.assertAlmostEqual(p01, 2)
        local = inspect_local_wall(mesh, report, WallSettings())
        self.assertEqual(local["state"], "PROBED")

    def test_disconnected_solids_remain_unmeasured(self):
        a = trimesh.creation.box()
        b = a.copy()
        b.apply_translation([3, 0, 0])
        mesh = trimesh.util.concatenate([a, b])
        report = inspect_geometry(mesh, "MM")
        self.assertIsNone(report["volumeMm3"])
        self.assertEqual(
            report["materialShells"]["reasonCode"],
            "MULTIPLE_MATERIAL_BODIES_UNSUPPORTED",
        )
        value, record = measure_verified_wall(mesh, report)
        self.assertIsNone(value)
        self.assertEqual(record["reasonCode"], "MULTIPLE_SHELLS_UNSUPPORTED")

    def test_wrong_inner_orientation_is_not_accepted(self):
        mesh = hollow()
        mesh.faces[-12:] = mesh.faces[-12:, ::-1]
        report = inspect_geometry(mesh, "MM")
        self.assertIsNone(report["volumeMm3"])
        self.assertNotEqual(report["materialShells"]["state"], "VERIFIED")

    def test_unknown_intersection_never_opens_measurement(self):
        from mesh_measurement.material_shells import verify_material_shells

        diagnostics = dict(
            isWatertight=True,
            isManifold=True,
            isWindingConsistent=True,
            hasSelfIntersection=None,
        )
        with patch("mesh_measurement.material_shells.classify_shells") as classify:
            result = verify_material_shells(hollow(), diagnostics, 10)
        self.assertEqual(result["state"], "NOT_VERIFIED")
        classify.assert_not_called()
