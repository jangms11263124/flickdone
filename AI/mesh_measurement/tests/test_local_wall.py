from dataclasses import replace
from itertools import product
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.local_wall import face_probes, inspect_local_wall
from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_settings import (
    WALL_VERSION,
    WallSettings,
    wall_settings_hash,
)
from tools.wall_probes import stepped_slab


class LocalWallTests(unittest.TestCase):
    def test_small_thin_patch_is_found_independently_of_area_samples(self):
        for width, seed in product((0.01, 0.001, 0.0001), (0, 17)):
            with self.subTest(width=width, seed=seed):
                result = inspect_wall_geometry(
                    stepped_slab(width), "MM", wall_settings=WallSettings(seed=seed)
                )
                local = result["localWallInspection"]
                self.assertEqual(result["wallThicknessP01Mm"], 1.0)
                if width < 0.01:
                    self.assertEqual(
                        result["wallThicknessMeasurement"]["evidence"]["sampleMinMm"],
                        1.0,
                    )
                self.assertEqual(local["state"], "PROBED")
                self.assertAlmostEqual(local["minimumObservedMm"], 0.3, delta=1e-9)
                self.assertTrue(local["allFaceProbesCompleted"])
                self.assertFalse(local["globalCoverageVerified"])
                self.assertFalse(result["quoteReady"])
                self.assertFalse(result["wallSafetyComplete"])

    def test_every_face_gets_seven_probes_even_when_area_is_tiny(self):
        mesh = stepped_slab(0.001)
        _, _, ids = face_probes(mesh)
        np.testing.assert_array_equal(np.bincount(ids), np.full(len(mesh.faces), 7))

    def test_witness_geometry_and_original_input_are_preserved(self):
        mesh = stepped_slab(0.01)
        vertices, faces = mesh.vertices.copy(), mesh.faces.copy()
        result = inspect_wall_geometry(mesh, "MM")
        local = result["localWallInspection"]
        witness = local["witness"]
        delta = np.array(witness["hitPointMm"]) - witness["pointMm"]
        np.testing.assert_allclose(
            delta, np.array(witness["direction"]) * 0.3, atol=1e-9
        )
        self.assertLess(witness["sourceFaceId"], len(mesh.faces))
        np.testing.assert_array_equal(mesh.vertices, vertices)
        np.testing.assert_array_equal(mesh.faces, faces)

    def test_rotation_translation_face_order_and_subdivision(self):
        original = stepped_slab(0.01)
        transformed = original.copy()
        transformed.apply_transform(
            trimesh.transformations.rotation_matrix(0.37, (1, 2, 3))
        )
        transformed.apply_translation((100, -300, 200))
        reordered = trimesh.Trimesh(
            vertices=original.vertices, faces=original.faces[::-1], process=False
        )
        for mesh in (transformed, reordered, original.subdivide()):
            with self.subTest(faces=len(mesh.faces)):
                result = inspect_wall_geometry(mesh, "MM")
                self.assertAlmostEqual(
                    result["localWallInspection"]["minimumObservedMm"], 0.3, delta=1e-8
                )

    def test_inch_matches_mm_without_modifying_physical_thickness(self):
        mesh = stepped_slab(0.01)
        mesh.apply_scale(1 / 25.4)
        result = inspect_wall_geometry(mesh, "INCH")
        self.assertAlmostEqual(
            result["localWallInspection"]["minimumObservedMm"], 0.3, delta=1e-9
        )

    def test_plane_boundaries_are_measured_without_policy_rounding(self):
        for thickness in (0.399, 0.4, 0.401, 0.599, 0.6, 0.601):
            with self.subTest(thickness=thickness):
                result = inspect_wall_geometry(
                    trimesh.creation.box(extents=(20, 30, thickness)), "MM"
                )
                local = result["localWallInspection"]
                self.assertAlmostEqual(
                    local["minimumObservedMm"], thickness, delta=1e-10
                )
                self.assertFalse(local["globalCoverageVerified"])

    def test_face_limit_boundary_is_inclusive(self):
        # 261: a mesh with exactly local_max_faces faces is probed; one fewer allowed stops
        mesh = stepped_slab(0.01)
        faces = len(mesh.faces)
        at_cap = inspect_wall_geometry(
            mesh, "MM", wall_settings=WallSettings(local_max_faces=faces)
        )["localWallInspection"]
        self.assertNotEqual(at_cap["reasonCode"], "LOCAL_WALL_FACE_LIMIT")
        self.assertEqual(at_cap["state"], "PROBED")
        over = inspect_wall_geometry(
            mesh, "MM", wall_settings=WallSettings(local_max_faces=faces - 1)
        )["localWallInspection"]
        self.assertEqual(over["state"], "NOT_RUN")
        self.assertEqual(over["reasonCode"], "LOCAL_WALL_FACE_LIMIT")

    def test_face_budget_never_becomes_verified_absence(self):
        with patch("mesh_measurement.local_wall.ray_thickness") as ray:
            result = inspect_wall_geometry(
                stepped_slab(0.01), "MM", wall_settings=WallSettings(local_max_faces=1)
            )
        local = result["localWallInspection"]
        self.assertEqual(local["state"], "NOT_RUN")
        self.assertEqual(local["reasonCode"], "LOCAL_WALL_FACE_LIMIT")
        self.assertIsNone(local["minimumObservedMm"])
        self.assertIsNone(local["witness"])
        self.assertFalse(result["wallSafetyComplete"])
        ray.assert_not_called()

    def test_probe_failure_never_removes_p01_or_becomes_safe(self):
        with patch(
            "mesh_measurement.local_wall.ray_thickness",
            side_effect=RuntimeError("private"),
        ):
            result = inspect_wall_geometry(stepped_slab(0.01), "MM")
        self.assertEqual(result["wallThicknessP01Mm"], 1.0)
        self.assertEqual(result["localWallInspection"]["state"], "FAILED")
        self.assertEqual(
            result["localWallInspection"]["reasonCode"], "LOCAL_WALL_PROBE_FAILED"
        )
        self.assertIsNone(result["localWallInspection"]["minimumObservedMm"])
        self.assertIn("globalWallCoverage", result["incompleteMeasurements"])

    def test_timeout_is_cooperative_and_no_numeric_value_survives(self):
        mesh = trimesh.creation.box()
        inspection = inspect_geometry(mesh, "MM")
        clock = iter((0, 121)).__next__
        local = inspect_local_wall(mesh, inspection, WallSettings(), clock)
        self.assertEqual(local["reasonCode"], "LOCAL_WALL_TIME_LIMIT")
        self.assertIsNone(local["minimumObservedMm"])
        self.assertFalse(local["allFaceProbesCompleted"])

    def test_partial_probe_values_cannot_claim_completed_face_probes(self):
        with patch(
            "mesh_measurement.local_wall.ray_thickness",
            return_value=(np.ones(2), 0.00001),
        ):
            result = inspect_wall_geometry(stepped_slab(0.01), "MM")
        local = result["localWallInspection"]
        self.assertEqual(local["reasonCode"], "INVALID_LOCAL_WALL_SAMPLES")
        self.assertIsNone(local["witness"])
        self.assertFalse(local["allFaceProbesCompleted"])

    def test_no_small_observation_is_not_global_absence_proof(self):
        result = inspect_wall_geometry(trimesh.creation.box(), "MM")
        self.assertAlmostEqual(result["localWallInspection"]["minimumObservedMm"], 1.0)
        self.assertFalse(result["localWallInspection"]["globalCoverageVerified"])
        self.assertFalse(result["wallSafetyComplete"])
        self.assertIn("globalWallCoverage", result["unchecked"])
        self.assertNotIn("measurementStatus", result)

    def test_numeric_range_failure_and_multiple_shells_stay_unknown(self):
        large = inspect_wall_geometry(
            trimesh.creation.box(extents=(1000, 1000, 1)), "MM"
        )
        local = large["localWallInspection"]
        self.assertEqual(local["reasonCode"], "NUMERIC_RANGE_UNSUPPORTED")
        self.assertIsNone(local["minimumObservedMm"])
        first = trimesh.creation.box()
        second = first.copy()
        second.apply_translation((3, 0, 0))
        result = inspect_wall_geometry(trimesh.util.concatenate((first, second)), "MM")
        local = result["localWallInspection"]
        self.assertEqual(local["reasonCode"], "MULTIPLE_SHELLS_UNSUPPORTED")
        self.assertIsNone(local["witness"])

    def test_invalid_settings_and_version_binding(self):
        for settings in (
            {"local_max_faces": True},
            {"local_max_faces": 0},
            {"local_timeout_seconds": float("nan")},
            {"local_timeout_seconds": 121},
        ):
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                WallSettings(**settings)
        base = WallSettings()
        self.assertEqual(WALL_VERSION, "wall-0.5.3")
        self.assertNotEqual(
            wall_settings_hash("inspection", base),
            wall_settings_hash("inspection", replace(base, local_max_faces=1)),
        )
