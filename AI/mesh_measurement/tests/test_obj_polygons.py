"""Real parser regression cases for the agreed planar/convex OBJ scope."""

from pathlib import Path
import struct
import tempfile
import unittest

import numpy as np

from mesh_measurement import Limits, MeasurementError, measure_file
from mesh_measurement.measurement import _guard_stl


class ObjPolygonTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.folder = Path(self.directory.name)

    def measure(self, points, faces, limits=Limits()):
        text = "\n".join("v " + " ".join(map(str, p)) for p in points)
        text += "\n" + "\n".join("f " + " ".join(map(str, f)) for f in faces) + "\n"
        path = self.folder / "shape.obj"
        path.write_text(text, encoding="utf-8")
        return measure_file(path, "MM", limits)

    def test_planar_quad_in_both_windings(self):
        points = [[0, 0, 0], [2, 0, 0], [2, 3, 0], [0, 3, 0]]
        for face in ([1, 2, 3, 4], [4, 3, 2, 1], [-4, -3, -2, -1]):
            with self.subTest(face=face):
                result = self.measure(points, [face])
                self.assertEqual(result["triangleCount"], 2)
                self.assertAlmostEqual(result["surfaceAreaMm2"], 6)
                self.assertEqual(result["normalization"]["objPolygonsTriangulated"], 1)

    def test_closed_quad_cube_and_mixed_faces(self):
        points = [
            [0, 0, 0],
            [2, 0, 0],
            [2, 3, 0],
            [0, 3, 0],
            [0, 0, 4],
            [2, 0, 4],
            [2, 3, 4],
            [0, 3, 4],
        ]
        quads = [
            [4, 3, 2, 1],
            [5, 6, 7, 8],
            [1, 2, 6, 5],
            [2, 3, 7, 6],
            [3, 4, 8, 7],
            [4, 1, 5, 8],
        ]
        for faces, count in [(quads, 6), ([[4, 3, 2], [4, 2, 1], *quads[1:]], 5)]:
            with self.subTest(count=count):
                result = self.measure(points, faces)
                self.assertAlmostEqual(result["volumeMm3"], 24)
                self.assertAlmostEqual(result["surfaceAreaMm2"], 52)
                self.assertEqual(result["triangleCount"], 12)
                self.assertEqual(
                    result["normalization"]["objPolygonsTriangulated"], count
                )

    def test_nonplanar_and_concave_reject_entire_mixed_file(self):
        bad = [
            [[0, 0, 0], [2, 0, 0], [2, 2, 0.1], [0, 2, 0]],
            [[0, 0, 0], [2, 0, 0], [0.5, 0.5, 0], [0, 2, 0]],
        ]
        for points in bad:
            with self.subTest(points=points):
                with self.assertRaises(MeasurementError) as caught:
                    self.measure(points, [[1, 2, 3], [1, 2, 3, 4]])
                self.assertEqual(caught.exception.code, "OBJ_TRIANGULATION_REQUIRED")

    def test_self_intersecting_star_is_not_mistaken_for_convex(self):
        angles = np.arange(5) * 2 * np.pi / 5
        points = np.column_stack((np.cos(angles), np.sin(angles), np.zeros(5)))
        with self.assertRaises(MeasurementError) as caught:
            self.measure(points, [[1, 3, 5, 2, 4]])
        self.assertEqual(caught.exception.code, "OBJ_TRIANGULATION_REQUIRED")

    def test_convex_pentagon_and_vertical_quad(self):
        angles = np.arange(5) * 2 * np.pi / 5
        points = np.column_stack((np.cos(angles), np.sin(angles), np.zeros(5)))
        result = self.measure(points, [[1, 2, 3, 4, 5]])
        self.assertEqual(result["triangleCount"], 3)
        self.assertAlmostEqual(result["surfaceAreaMm2"], 5 * np.sin(2 * np.pi / 5) / 2)
        result = self.measure(
            [[0, 5, 0], [2, 5, 0], [2, 5, 3], [0, 5, 3]], [[1, 2, 3, 4]]
        )
        self.assertAlmostEqual(result["surfaceAreaMm2"], 6)

    def test_repeated_vertex_and_collinear_boundary_are_rejected(self):
        points = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]]
        for face in ([1, 2, 3, 4, 5], [1, 3, 4, 5, 1]):
            with self.subTest(face=face):
                with self.assertRaises(MeasurementError) as caught:
                    self.measure(points, [face])
                self.assertEqual(caught.exception.code, "OBJ_TRIANGULATION_REQUIRED")

    def test_relative_plane_tolerance_is_independent_of_scale(self):
        for scale in (0.001, 1, 1000):
            for height, accepted in ((1e-10, True), (1e-5, False)):
                points = (
                    np.array([[0, 0, 0], [1, 0, 0], [1, 1, height], [0, 1, 0]]) * scale
                )
                with self.subTest(scale=scale, height=height):
                    if accepted:
                        self.assertEqual(
                            self.measure(points, [[1, 2, 3, 4]])["triangleCount"], 2
                        )
                    else:
                        with self.assertRaises(MeasurementError) as caught:
                            self.measure(points, [[1, 2, 3, 4]])
                        self.assertEqual(
                            caught.exception.code, "OBJ_TRIANGULATION_REQUIRED"
                        )

    def test_triangulated_faces_count_toward_limits(self):
        with self.assertRaises(MeasurementError) as caught:
            self.measure(
                [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
                [[1, 2, 3, 4]],
                Limits(max_triangles=1),
            )
        self.assertEqual(caught.exception.code, "MESH_LIMIT_EXCEEDED")

    def test_binary_guard_accepts_more_than_old_500k_triangles(self):
        count = 500_001
        triangle = struct.pack("<12fH", 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0)
        data = b"binary".ljust(80, b" ") + struct.pack("<I", count) + triangle * count
        payload, trailing = _guard_stl(data, Limits())
        self.assertEqual(len(payload), 84 + 50 * count)
        self.assertEqual(trailing, 0)
        limits = Limits()
        self.assertLessEqual(84 + 50 * limits.max_triangles, limits.max_file_bytes)
        self.assertGreater(84 + 50 * (limits.max_triangles + 1), limits.max_file_bytes)
        self.assertGreaterEqual(limits.max_vertices, limits.max_triangles * 3)
