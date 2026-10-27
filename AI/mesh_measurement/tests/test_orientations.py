"""Analytic angle/area tests, not expected values inferred from implementation."""

import unittest

import numpy as np
import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.orientations import measure_orientations


class OrientationTests(unittest.TestCase):
    def test_six_exact_bbox_permutations_in_mm_and_inch(self):
        box = trimesh.creation.box(extents=[0.1, 0.2, 0.3])
        permutations = [
            (0, 1, 2),
            (0, 1, 2),
            (0, 2, 1),
            (0, 2, 1),
            (2, 1, 0),
            (2, 1, 0),
        ]
        for unit in ("MM", "INCH"):
            with self.subTest(unit=unit):
                result = inspect_geometry(box, unit)
                original = list(result["bboxMm"].values())
                self.assertEqual(len(result["orientations"]), 6)
                for direction, axes in zip(result["orientations"], permutations):
                    self.assertEqual(
                        list(direction["bboxMm"].values()), [original[i] for i in axes]
                    )
                    self.assertEqual(direction["overhangRatio"], 0)
                self.assertEqual(
                    result["overhangRatio"], result["orientations"][0]["overhangRatio"]
                )

    def test_bottom_excluded_from_numerator_with_total_surface_denominator(self):
        # Independent triangles: bottom area=1, downward area=2, upward area=3.
        points = [
            [0, 0, 0],
            [0, 2, 0],
            [1, 0, 0],
            [0, 0, 1],
            [0, 2, 1],
            [2, 0, 1],
            [0, 0, 2],
            [3, 0, 2],
            [0, 2, 2],
        ]
        faces = [[0, 1, 2], [3, 4, 5], [6, 7, 8]]
        mesh = trimesh.Trimesh(points, faces, process=False)
        result = measure_orientations(mesh, InspectionSettings())
        self.assertAlmostEqual(result[0]["overhangRatio"], 2 / 6)

    def test_45_degree_is_excluded_and_steeper_downward_faces_are_counted(self):
        # A non-bottom downward triangle plus an upward unit-area reference triangle.
        for slope, counted in ((44, False), (45, False), (46, True)):
            angle = np.deg2rad(slope)
            points = [
                [0, 0, 1],
                [0, 2 * np.sin(angle), 1 + 2 * np.cos(angle)],
                [1, 0, 1],
                [0, 0, 0],
                [2, 0, 0],
                [0, 1, 0],
            ]
            mesh = trimesh.Trimesh(points, [[0, 1, 2], [3, 4, 5]], process=False)
            result = measure_orientations(mesh, InspectionSettings())[0]
            self.assertAlmostEqual(result["overhangRatio"], 0.5 if counted else 0)

    def test_centroid_bottom_band_boundary_is_excluded(self):
        for height, expected in ((0.2, 0), (0.200001, 0.5)):
            with self.subTest(height=height):
                points = [
                    [0, 0, height],
                    [0, 2, height],
                    [1, 0, height],
                    [0, 0, 0],
                    [2, 0, 0],
                    [0, 1, 0],
                ]
                mesh = trimesh.Trimesh(points, [[0, 1, 2], [3, 4, 5]], process=False)
                direction = measure_orientations(mesh, InspectionSettings())[0]
                self.assertAlmostEqual(direction["overhangRatio"], expected)

    def test_180_degree_changes_overhang_without_changing_bbox(self):
        mesh = trimesh.creation.cone(radius=5, height=2, sections=32)
        directions = measure_orientations(mesh, InspectionSettings())
        self.assertEqual(directions[0]["bboxMm"], directions[1]["bboxMm"])
        # Cone apex down needs support; apex up has no counted downward side faces.
        self.assertEqual(directions[0]["overhangRatio"], 0)
        self.assertGreater(directions[1]["overhangRatio"], 0.5)
