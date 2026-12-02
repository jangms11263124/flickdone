"""날카로운 모서리의 P01 오판, 이웃 면 조회 메모리, 단계 상한 (S15P31D110-436)."""

import unittest

import numpy as np
import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.vertex_faces import vertex_face_neighbors
from mesh_measurement.wall_settings import WallSettings
from mesh_measurement.wall_thickness import measure_verified_wall


def tetrahedron(size=1.4):
    points = np.array([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]], float)
    return trimesh.convex.convex_hull(points * size / 2)


def p01(mesh):
    inspection = inspect_geometry(mesh, "MM")
    return measure_verified_wall(mesh, inspection, WallSettings())


class SharpEdgeTests(unittest.TestCase):
    def test_solid_tetrahedron_has_no_opposing_wall_instead_of_a_thin_one(self):
        for size in (1.4, 35.0):
            with self.subTest(size=size):
                value, record = p01(tetrahedron(size))
                self.assertIsNone(value)
                self.assertEqual(
                    (record["state"], record["reasonCode"]),
                    ("NOT_RUN", "NO_OPPOSING_WALL_OBSERVATION"),
                )
                self.assertEqual(record["evidence"]["excludedNonOpposingSamples"], 4096)

    def test_cone_rim_and_tip_no_longer_read_as_a_thin_wall(self):
        value, record = p01(trimesh.creation.cone(radius=10, height=20, sections=64))
        self.assertEqual(record["state"], "MEASURED")
        self.assertGreater(value, 1.0)  # 모서리 옆 표본을 세던 이전 값은 0.162mm
        self.assertGreater(record["evidence"]["excludedNonOpposingSamples"], 0)

    def test_real_thin_walls_are_still_measured(self):
        value, _ = p01(trimesh.creation.box(extents=(20, 20, 0.4)))
        self.assertAlmostEqual(value, 0.4, places=6)
        # 날카로운 칼날(15도)은 마주 보는 면이라 계속 얇게 잡힌다
        blade = trimesh.convex.convex_hull(
            np.array(
                [
                    [0, 0, 0],
                    [1.3, 10, 0],
                    [-1.3, 10, 0],
                    [0, 0, 5],
                    [1.3, 10, 5],
                    [-1.3, 10, 5],
                ],
                float,
            )
        )
        value, record = p01(blade)
        self.assertEqual(record["state"], "MEASURED")
        self.assertLess(value, 0.1)


class NeighborTests(unittest.TestCase):
    def test_same_neighbors_as_trimesh_vertex_faces(self):
        fan = trimesh.creation.cylinder(radius=10, height=5, sections=512)
        sphere = trimesh.creation.icosphere(subdivisions=3)
        for mesh in (fan, sphere, tetrahedron()):
            dense = mesh.vertex_faces
            rng = np.random.default_rng(0)
            for face in rng.integers(0, len(mesh.faces), 50):
                expected = np.unique(dense[mesh.faces[face]])
                expected = expected[expected >= 0]
                np.testing.assert_array_equal(
                    vertex_face_neighbors(mesh, mesh.faces[face]), expected
                )

    def test_index_memory_grows_with_faces_not_vertex_degree(self):
        fan = trimesh.creation.cylinder(radius=10, height=5, sections=4096)
        neighbors = vertex_face_neighbors(fan, fan.faces[0])
        self.assertGreater(len(neighbors), 4000)  # 부채꼴 중심 꼭짓점에 붙은 면
        self.assertNotIn("vertex_faces", fan._cache.cache)  # 꽉 찬 표를 만들지 않았다

    def test_index_is_sorted_once_and_rebuilt_for_new_faces(self):
        from unittest import mock

        from mesh_measurement import vertex_faces

        sphere = trimesh.creation.icosphere(subdivisions=4)
        with mock.patch.object(vertex_faces.np, "argsort", wraps=np.argsort) as argsort:
            for face in range(200):
                vertex_face_neighbors(sphere, sphere.faces[face])
            self.assertEqual(
                argsort.call_count, 1
            )  # 두 번째 호출부터는 색인을 다시 쓴다
            sphere.faces = np.asarray(sphere.faces)[
                ::-1
            ].copy()  # 면을 새로 넣으면 다시 만든다
            neighbors = vertex_face_neighbors(sphere, sphere.faces[1])
            self.assertEqual(argsort.call_count, 2)
        expected = np.unique(sphere.vertex_faces[sphere.faces[1]])
        np.testing.assert_array_equal(neighbors, expected[expected >= 0])


class StageLimitTests(unittest.TestCase):
    def test_tightened_stage_limits(self):
        from mesh_measurement.cavity_settings import CavitySettings

        self.assertEqual(WallSettings().local_timeout_seconds, 60)
        self.assertEqual(CavitySettings().timeout_seconds, 60)
        self.assertEqual(InspectionSettings().intersection_max_leaf_blocks, 3_000_000)
        self.assertEqual(InspectionSettings().intersection_timeout_seconds, 120)


if __name__ == "__main__":
    unittest.main()
