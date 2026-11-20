"""107 topology and copied-mesh repair, using real Open3D rather than stubs."""

from dataclasses import replace
import json
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement import Limits, MeasurementError
from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings, settings_hash


class InspectionTests(unittest.TestCase):
    def setUp(self):
        self.box = trimesh.creation.box(extents=[10, 20, 30])

    def test_clean_box_needs_no_repair_and_preserves_source(self):
        original = self.box.vertices.copy(), self.box.faces.copy()
        result = inspect_geometry(self.box, "MM")
        self.assertEqual(result["repairStatus"], "NOT_NEEDED")
        self.assertEqual(result["measuredTarget"], "ORIGINAL")
        self.assertTrue(result["isWatertight"])
        self.assertTrue(result["isManifold"])
        self.assertFalse(result["hasSelfIntersection"])
        self.assertEqual(result["volumeMm3"], 6000)
        self.assertFalse(result["quoteReady"])
        np.testing.assert_array_equal(self.box.vertices, original[0])
        np.testing.assert_array_equal(self.box.faces, original[1])
        json.dumps(result, allow_nan=False)

    def test_missing_triangle_repaired_but_original_diagnosis_stays_open(self):
        mesh = self.box.copy()
        mesh.update_faces(np.arange(12) != 3)
        original = mesh.faces.copy()
        result = inspect_geometry(mesh, "MM")
        self.assertEqual(result["repairStatus"], "SUCCEEDED")
        self.assertEqual(result["measuredTarget"], "REPAIRED")
        self.assertFalse(result["isWatertight"])
        self.assertTrue(result["selectedDiagnostics"]["isWatertight"])
        self.assertAlmostEqual(result["volumeMm3"], 6000)
        np.testing.assert_array_equal(mesh.faces, original)
        self.assertIn(
            "FILL_TRIANGLE_OR_QUAD_HOLES", result["repairAttempt"]["operations"]
        )

    def test_inconsistent_and_inverted_normals_are_fixed_on_copy(self):
        inconsistent = self.box.copy()
        inconsistent.faces[0] = inconsistent.faces[0][::-1]
        inverted = self.box.copy()
        inverted.invert()
        for mesh in (inconsistent, inverted):
            with self.subTest(volume=mesh.volume):
                faces = mesh.faces.copy()
                result = inspect_geometry(mesh, "MM")
                self.assertEqual(result["repairStatus"], "SUCCEEDED")
                self.assertEqual(result["volumeMm3"], 6000)
                np.testing.assert_array_equal(mesh.faces, faces)

    def test_duplicate_and_zero_area_faces_are_explicit_repairs(self):
        for face in (self.box.faces[3], [0, 0, 1]):
            with self.subTest(face=face):
                mesh = trimesh.Trimesh(
                    self.box.vertices, np.vstack((self.box.faces, face)), process=False
                )
                result = inspect_geometry(mesh, "MM")
                self.assertEqual(result["repairStatus"], "SUCCEEDED")
                self.assertEqual(result["triangleCount"], 12)
                self.assertTrue(result["normalization"]["repairApplied"])
                original_check = result["originalDiagnostics"]["selfIntersectionCheck"]
                selected_check = result["selectedDiagnostics"]["selfIntersectionCheck"]
                self.assertEqual(selected_check["sharedDegeneratePairsExcluded"], 0)
                if list(face) == [0, 0, 1]:
                    self.assertGreater(
                        original_check["sharedDegeneratePairsExcluded"], 0
                    )

    def test_removing_many_duplicate_faces_is_not_an_area_change(self):
        # 같은 삼각형 4개가 한 번 더 들어 있으면 예전에는 원본 넓이에 중복이 더해져 '넓이 변화'가
        # 5%를 넘었고 EXCESSIVE_REPAIR_CHANGE로 거절됐다. 모양은 그대로다
        cube = trimesh.creation.box(extents=[20, 20, 20])
        mesh = trimesh.Trimesh(
            cube.vertices, np.vstack((cube.faces, cube.faces[:4])), process=False
        )
        result = inspect_geometry(mesh, "MM")
        self.assertEqual(result["repairStatus"], "SUCCEEDED")
        self.assertIn("REMOVE_DUPLICATE_FACES", result["repairAttempt"]["operations"])
        self.assertEqual(result["repairAttempt"]["changes"]["relativeAreaChange"], 0)
        self.assertEqual(result["triangleCount"], 12)
        self.assertEqual(result["volumeMm3"], 8000)

    def test_filled_hole_area_is_still_compared_with_the_real_surface(self):
        # 중복 제외는 구멍 메우기 넓이 기준을 바꾸지 않는다(12면 상자의 삼각형 1개 = 넓이 9%)
        cube = trimesh.creation.box(extents=[20, 20, 20])
        mesh = cube.copy()
        mesh.update_faces(np.arange(11))
        result = inspect_geometry(mesh, "MM")
        self.assertEqual(result["repairStatus"], "FAILED")
        self.assertIn("EXCESSIVE_REPAIR_CHANGE", result["repairAttempt"]["reasonCodes"])
        self.assertAlmostEqual(
            result["repairAttempt"]["changes"]["relativeAreaChange"], 1 / 11
        )

    def test_self_intersecting_closed_shells_are_not_auto_approved(self):
        second = self.box.copy()
        second.apply_translation([5, 5, 5])
        result = inspect_geometry(trimesh.util.concatenate((self.box, second)), "MM")
        self.assertTrue(result["isWatertight"])
        self.assertTrue(result["hasSelfIntersection"])
        self.assertEqual(result["repairStatus"], "FAILED")
        self.assertIsNone(result["volumeMm3"])
        self.assertIsNone(result["overhangRatio"])
        self.assertEqual(result["orientations"], [])

    def test_vertex_nonmanifold_touching_boxes_are_detected(self):
        other = self.box.copy()
        other.apply_translation([10, 20, 30])
        result = inspect_geometry(trimesh.util.concatenate((self.box, other)), "MM")
        self.assertTrue(result["isWatertight"])
        self.assertFalse(result["isManifold"])
        self.assertFalse(result["originalDiagnostics"]["isVertexManifold"])
        self.assertEqual(result["repairStatus"], "FAILED")

    def test_more_than_two_faces_per_edge_is_nonmanifold(self):
        points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]]
        result = inspect_geometry(
            trimesh.Trimesh(points, [[0, 1, 2], [1, 0, 3], [0, 1, 4]], process=False),
            "MM",
        )
        self.assertFalse(result["originalDiagnostics"]["isEdgeManifold"])
        self.assertFalse(result["isManifold"])
        self.assertEqual(result["repairStatus"], "FAILED")

    def test_nested_nonintersecting_shells_are_not_self_intersections(self):
        inside = trimesh.creation.box(extents=[1, 2, 3])
        inside.invert()
        result = inspect_geometry(trimesh.util.concatenate((self.box, inside)), "MM")
        self.assertFalse(result["hasSelfIntersection"])
        self.assertTrue(result["isManifold"])
        self.assertEqual(result["repairStatus"], "NOT_NEEDED")
        self.assertAlmostEqual(result["volumeMm3"], self.box.volume - 6)
        self.assertEqual(result["volumeStatus"], "VERIFIED_SINGLE_MATERIAL_BODY")
        self.assertIn("enclosedCavity", result["unchecked"])

    def test_excessive_hole_filling_is_rejected(self):
        mesh = self.box.copy()
        mesh.update_faces(np.arange(11))
        settings = InspectionSettings(repair_max_relative_area_change=0.001)
        result = inspect_geometry(mesh, "MM", settings)
        self.assertEqual(result["repairStatus"], "FAILED")
        self.assertIn("EXCESSIVE_REPAIR_CHANGE", result["repairAttempt"]["reasonCodes"])
        self.assertEqual(result["measuredTarget"], "ORIGINAL")
        self.assertIsNone(result["volumeMm3"])

    def test_disabled_repair_and_zero_area_mesh_do_not_succeed(self):
        opened = self.box.copy()
        opened.update_faces(np.arange(11))
        result = inspect_geometry(opened, "MM", InspectionSettings(repair=False))
        self.assertEqual(result["repairAttempt"]["reasonCodes"], ["REPAIR_DISABLED"])
        zero = trimesh.Trimesh(
            [[0, 0, 0], [1, 0, 0], [2, 0, 0]], [[0, 1, 2]], process=False
        )
        result = inspect_geometry(zero, "MM")
        self.assertEqual(result["repairStatus"], "FAILED")
        self.assertIsNone(result["volumeMm3"])

    def test_missing_diagnostic_backend_is_not_reported_as_normal(self):
        with patch(
            "mesh_measurement.mesh_diagnostics.geometry_backend",
            side_effect=MeasurementError("DIAGNOSTICS_UNAVAILABLE"),
        ):
            with self.assertRaises(MeasurementError) as caught:
                inspect_geometry(self.box, "MM")
        self.assertEqual(caught.exception.code, "DIAGNOSTICS_UNAVAILABLE")

    def test_settings_hash_changes_for_every_algorithm_setting_and_limits(self):
        settings, limits = InspectionSettings(), Limits()
        baseline = settings_hash(settings, limits)
        self.assertEqual(baseline, settings_hash(settings, limits))
        values = dict(
            repair=False,
            self_intersection_max_triangles=10_000,
            overhang_angle_deg=44,
            bottom_tolerance_mm=2e-6,
            repair_max_bbox_change_mm=2e-6,
            repair_max_relative_area_change=0.1,
            repair_max_relative_volume_change=0.1,
        )
        for key, value in values.items():
            with self.subTest(key=key):
                self.assertNotEqual(
                    baseline, settings_hash(replace(settings, **{key: value}), limits)
                )
        self.assertNotEqual(
            baseline, settings_hash(settings, replace(limits, max_triangles=1))
        )

    def test_invalid_settings_are_rejected(self):
        for values in (
            {"repair": 1},
            {"self_intersection_max_triangles": 0},
            {"self_intersection_max_triangles": True},
            {"self_intersection_max_triangles": 1.5},
            {"overhang_angle_deg": 90},
            {"bottom_tolerance_mm": float("nan")},
            {"repair_max_bbox_change_mm": 0},
            {"repair_max_relative_area_change": 2},
        ):
            with self.subTest(values=values):
                with self.assertRaises(ValueError):
                    InspectionSettings(**values)
