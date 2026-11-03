"""Analytic geometry, sampling semantics and unmeasured failures for 108."""

from dataclasses import replace
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.surface_samples import sample_surface
from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_settings import (
    WallMeasurementError,
    WallSettings,
    wall_settings_hash,
)
from mesh_measurement.wall_thickness import summarize_samples
from mesh_measurement.wall_rays import _refine_hits
from tools.wall_probes import stepped_slab


class WallThicknessTests(unittest.TestCase):
    def test_connected_step_preserves_real_minimum_but_p01_ignores_tiny_patch(self):
        for width, expected in ((10.0, 0.3), (0.01, 1.0)):
            with self.subTest(thin_width=width):
                mesh = stepped_slab(width)
                self.assertTrue(mesh.is_watertight)
                self.assertAlmostEqual(mesh.volume, 20 * (20 - width * 0.7))
                result = inspect_wall_geometry(mesh, "MM")
                self.assertEqual(
                    result["wallThicknessMeasurement"]["state"], "MEASURED"
                )
                self.assertAlmostEqual(
                    result["wallThicknessP01Mm"], expected, delta=1e-9
                )
                self.assertFalse(
                    result["wallThicknessMeasurement"]["evidence"]["exactGlobalMinimum"]
                )

    def test_known_plates_and_all_material_boundary_neighborhoods(self):
        values = (
            0.3,
            0.399,
            0.4,
            0.401,
            0.599,
            0.6,
            0.601,
            0.799,
            0.8,
            0.801,
            0.999,
            1.0,
            1.001,
        )
        for value in values:
            with self.subTest(thickness=value):
                result = inspect_wall_geometry(
                    trimesh.creation.box(extents=(20, 30, value)), "MM"
                )
                self.assertAlmostEqual(result["wallThicknessP01Mm"], value, delta=1e-10)
                self.assertEqual(
                    result["wallThicknessMeasurement"]["state"], "MEASURED"
                )
                self.assertFalse(result["quoteReady"])
                self.assertEqual(result["status"], "MESH_WALL_MEASURED")
                self.assertIn("minFeature", result["unchecked"])

    def test_p01_is_not_sample_minimum_or_exact_global_minimum(self):
        summary = summarize_samples(np.r_[0.1, np.ones(199)])
        self.assertEqual(summary["sampleMinMm"], 0.1)
        self.assertEqual(summary["sampleP01Mm"], 1.0)

    def test_same_physical_mm_inch_and_rotated_translated_geometry(self):
        mesh = trimesh.creation.box(extents=(20, 30, 0.5))
        mesh.apply_transform(trimesh.transformations.rotation_matrix(0.43, (1, 2, 3)))
        mesh.apply_translation((10000, -20000, 30000))
        before = mesh.vertices.copy(), mesh.faces.copy()
        mm = inspect_wall_geometry(mesh, "MM")
        inch_mesh = mesh.copy()
        inch_mesh.apply_scale(1 / 25.4)
        inch = inspect_wall_geometry(inch_mesh, "INCH")
        self.assertAlmostEqual(mm["wallThicknessP01Mm"], 0.5, delta=1e-9)
        self.assertAlmostEqual(
            mm["wallThicknessP01Mm"], inch["wallThicknessP01Mm"], delta=1e-9
        )
        np.testing.assert_array_equal(mesh.vertices, before[0])
        np.testing.assert_array_equal(mesh.faces, before[1])

    def test_sampling_is_area_weighted_and_repeatable(self):
        mesh = trimesh.creation.box(extents=(20, 30, 0.5))
        a = sample_surface(mesh, 4096, 17)
        b = sample_surface(mesh, 4096, 17)
        for first, second in zip(a, b):
            np.testing.assert_array_equal(first, second)
        observed = np.bincount(a[2], minlength=len(mesh.faces))
        expected = mesh.area_faces / mesh.area * 4096
        self.assertTrue(np.all(np.abs(observed - expected) <= 1))
        self.assertGreater(observed.max(), observed.min() * 20)

    def test_subdivision_does_not_change_plate_thickness(self):
        mesh = trimesh.creation.box(extents=(20, 30, 0.5))
        for _ in range(2):
            mesh = mesh.subdivide()
        result = inspect_wall_geometry(mesh, "MM")
        self.assertAlmostEqual(result["wallThicknessP01Mm"], 0.5, delta=1e-10)

    def test_curved_sided_solid_has_known_plate_height(self):
        mesh = trimesh.creation.cylinder(radius=5, height=0.5, sections=64)
        result = inspect_wall_geometry(mesh, "MM")
        self.assertAlmostEqual(result["wallThicknessP01Mm"], 0.5, delta=1e-10)

    def test_faceted_tube_reference_is_not_nominal_cad_radius_difference(self):
        mesh = trimesh.creation.annulus(r_min=4, r_max=5, height=30, sections=64)
        result = inspect_wall_geometry(mesh, "MM")
        expected = np.cos(np.pi / 64)
        raw = result["wallThicknessMeasurement"]["unroundedValueMm"]
        self.assertAlmostEqual(raw, expected, delta=1e-10)
        self.assertGreater(abs(raw - 1.0), 0.001)
        self.assertEqual(result["wallThicknessP01Mm"], 0.999)

    def test_adjacent_face_is_refined_without_relaxing_barycentric_bounds(self):
        mesh = trimesh.creation.box(extents=(20, 30, 0.5))
        top = np.flatnonzero(mesh.face_normals[:, 2] == 1)
        # Give the other triangle of the opposite plane as the BVH candidate.
        bottom = np.flatnonzero(mesh.face_normals[:, 2] == -1)
        point = mesh.triangles_center[top[:1]]
        # Strict containment only (no edge tolerance): the neighbor explains the hit.
        distances, unresolved = _refine_hits(
            mesh, point, np.array([[0.0, 0.0, -1.0]]), bottom[:1]
        )
        self.assertFalse(unresolved[0])
        self.assertAlmostEqual(distances[0], 0.5, delta=1e-10)

    def test_repaired_target_is_measured_without_changing_original(self):
        mesh = trimesh.creation.box(extents=(20, 30, 0.5))
        mesh.faces[0] = mesh.faces[0][::-1]
        faces = mesh.faces.copy()
        result = inspect_wall_geometry(mesh, "MM")
        self.assertEqual(result["measuredTarget"], "REPAIRED")
        self.assertEqual(result["repairStatus"], "SUCCEEDED")
        self.assertAlmostEqual(result["wallThicknessP01Mm"], 0.5, delta=1e-10)
        np.testing.assert_array_equal(mesh.faces, faces)

    def test_original_failure_and_incomplete_diagnostics_do_not_run_rays(self):
        mesh = trimesh.creation.box(extents=(20, 30, 0.5))
        with patch("mesh_measurement.wall_thickness.ray_thickness") as ray:
            result = inspect_wall_geometry(
                mesh,
                "MM",
                inspection_settings=InspectionSettings(
                    self_intersection_max_triangles=11
                ),
            )
            self.assertIsNone(result["wallThicknessP01Mm"])
            self.assertEqual(
                result["wallThicknessMeasurement"]["reasonCode"],
                "DIAGNOSTICS_INCOMPLETE",
            )
            mesh.update_faces(np.arange(12) != 0)
            result = inspect_wall_geometry(
                mesh, "MM", inspection_settings=InspectionSettings(repair=False)
            )
            self.assertEqual(
                result["wallThicknessMeasurement"]["reasonCode"], "REPAIR_FAILED"
            )
            ray.assert_not_called()

    def test_multiple_shells_are_unsupported_not_a_zero_wall(self):
        first = trimesh.creation.box(extents=(2, 3, 0.5))
        second = first.copy()
        second.apply_translation((10, 0, 0))
        result = inspect_wall_geometry(trimesh.util.concatenate((first, second)), "MM")
        self.assertIsNone(result["wallThicknessP01Mm"])
        self.assertEqual(
            result["wallThicknessMeasurement"]["reasonCode"],
            "MULTIPLE_SHELLS_UNSUPPORTED",
        )

    def test_ray_failure_never_filters_bad_samples_into_a_success(self):
        for error, code in (
            (
                WallMeasurementError("INCOMPLETE_RAY_COVERAGE"),
                "INCOMPLETE_RAY_COVERAGE",
            ),
            (RuntimeError("private library details"), "WALL_RAYCAST_FAILED"),
        ):
            with (
                self.subTest(code=code),
                patch(
                    "mesh_measurement.wall_thickness.ray_thickness", side_effect=error
                ),
            ):
                result = inspect_wall_geometry(trimesh.creation.box(), "MM")
                self.assertIsNone(result["wallThicknessP01Mm"])
                self.assertEqual(result["wallThicknessMeasurement"]["state"], "FAILED")
                self.assertEqual(result["status"], "MESH_WALL_INCOMPLETE")
                self.assertEqual(result["wallThicknessMeasurement"]["reasonCode"], code)

    def test_precision_range_is_reported_as_failed(self):
        mesh = trimesh.creation.box(extents=(1000, 1000, 1))
        result = inspect_wall_geometry(mesh, "MM")
        self.assertIsNone(result["wallThicknessP01Mm"])
        self.assertEqual(
            result["wallThicknessMeasurement"]["reasonCode"],
            "NUMERIC_RANGE_UNSUPPORTED",
        )

    def test_invalid_settings_and_changed_hash(self):
        for key, value in (
            ("sample_count", True),
            ("sample_count", 100),
            ("seed", -1),
            ("max_numeric_error_mm", float("nan")),
        ):
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                WallSettings(**{key: value})
        original = WallSettings()
        for changed in (
            replace(original, seed=1),
            replace(original, sample_count=8192),
        ):
            self.assertNotEqual(
                wall_settings_hash("base", original),
                wall_settings_hash("base", changed),
            )
        self.assertNotEqual(
            wall_settings_hash("base", original),
            wall_settings_hash("changed", original),
        )
