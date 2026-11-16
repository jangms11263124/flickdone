"""S15P31D110-422: MESH_ERROR details in `analysisDiagnostics.meshErrors`.

Diagnostics only: the counts never change a measurement or a verdict. BE shows
them to the operator, so the key set is fixed here.
"""

import unittest

import numpy as np
import trimesh

from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.mesh_diagnostics import diagnose_mesh, mesh_error_counts
from tests.test_pinsplit_contract import analyze

KEYS = {
    "boundaryEdgeCount",
    "holeCount",
    "nonManifoldEdgeCount",
    "nonManifoldVertexCount",
    "selfIntersection",
    "selfIntersectionPair",
    "selfIntersectionPointMm",
}
SETTINGS = InspectionSettings(repair=False)


def counts(mesh):
    return mesh_error_counts(mesh, diagnose_mesh(mesh, SETTINGS))


def without_faces(mesh, ids):
    keep = np.setdiff1d(np.arange(len(mesh.faces)), ids)
    return trimesh.Trimesh(mesh.vertices, mesh.faces[keep], process=False)


def side_faces(mesh, axis, sign):
    normals = mesh.face_normals
    return np.flatnonzero(np.isclose(normals[:, axis], sign))


class MeshErrorCountTests(unittest.TestCase):
    def test_closed_box_has_nothing(self):
        result = counts(trimesh.creation.box((10, 20, 30)))
        self.assertEqual(set(result), KEYS)
        self.assertEqual(
            {k: result[k] for k in KEYS},
            {
                "boundaryEdgeCount": 0,
                "holeCount": 0,
                "nonManifoldEdgeCount": 0,
                "nonManifoldVertexCount": 0,
                "selfIntersection": "NONE",
                "selfIntersectionPair": None,
                "selfIntersectionPointMm": None,
            },
        )

    def test_open_sides_count_edges_and_holes(self):
        box = trimesh.creation.box((10, 10, 10))
        one = counts(without_faces(box, side_faces(box, 2, 1)))
        self.assertEqual((one["boundaryEdgeCount"], one["holeCount"]), (4, 1))
        two = counts(
            without_faces(box, np.r_[side_faces(box, 2, 1), side_faces(box, 2, -1)])
        )
        self.assertEqual((two["boundaryEdgeCount"], two["holeCount"]), (8, 2))

    def test_edge_shared_by_three_faces(self):
        vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, -1, 0]]
        faces = [[0, 1, 2], [0, 1, 3], [0, 1, 4]]
        result = counts(trimesh.Trimesh(vertices, faces, process=False))
        self.assertEqual(result["nonManifoldEdgeCount"], 1)

    def test_boxes_touching_at_one_corner(self):
        a = trimesh.creation.box((1, 1, 1))
        a.apply_translation((0.5, 0.5, 0.5))
        b = trimesh.creation.box((1, 1, 1))
        b.apply_translation((-0.5, -0.5, -0.5))
        mesh = trimesh.util.concatenate([a, b])
        mesh.merge_vertices()
        result = counts(mesh)
        self.assertGreaterEqual(result["nonManifoldVertexCount"], 1)
        self.assertEqual(result["boundaryEdgeCount"], 0)

    def test_overlapping_shells_report_one_pair_and_point(self):
        a = trimesh.creation.box((2, 2, 2))
        b = trimesh.creation.box((2, 2, 2))
        b.apply_translation((1, 0.5, 0.3))
        mesh = trimesh.util.concatenate([a, b])
        result = counts(mesh)
        self.assertEqual(result["selfIntersection"], "FOUND")
        first, second = result["selfIntersectionPair"]
        self.assertNotEqual(first, second)
        centroid = mesh.triangles[first].mean(axis=0)
        np.testing.assert_allclose(result["selfIntersectionPointMm"], centroid)

    def test_unchecked_intersection_is_not_reported_as_none(self):
        box = trimesh.creation.box((1, 1, 1))
        result = mesh_error_counts(
            box, {"hasSelfIntersection": None, "selfIntersectionCheck": None}
        )
        self.assertEqual(result["selfIntersection"], "NOT_CHECKED")
        self.assertIsNone(result["selfIntersectionPair"])


class IntegratedMeshErrorTests(unittest.TestCase):
    def test_worker_result_carries_counts_of_the_judged_mesh(self):
        result = analyze(trimesh.creation.box((10, 20, 30)))
        errors = result["analysisDiagnostics"]["meshErrors"]
        self.assertEqual(set(errors), KEYS)
        self.assertEqual(errors["holeCount"], 0)
        self.assertEqual(errors["selfIntersection"], "NONE")

    def test_repair_failure_reports_the_original_problems(self):
        # 수리하지 못하면 MESH_ERROR FAIL이고 판정은 원본 기준이라 원본의 문제를 센다
        box = trimesh.creation.box((10, 10, 10))
        opened = analyze(without_faces(box, side_faces(box, 2, 1)))
        self.assertEqual(
            (opened["repairStatus"], opened["measuredTarget"]), ("FAILED", "ORIGINAL")
        )
        errors = opened["analysisDiagnostics"]["meshErrors"]
        self.assertEqual((errors["boundaryEdgeCount"], errors["holeCount"]), (4, 1))

        a = trimesh.creation.box((2, 2, 2))
        b = trimesh.creation.box((2, 2, 2))
        b.apply_translation((1, 0.5, 0.3))
        crossed = analyze(trimesh.util.concatenate([a, b]))
        self.assertEqual(crossed["repairStatus"], "FAILED")
        errors = crossed["analysisDiagnostics"]["meshErrors"]
        self.assertEqual(errors["selfIntersection"], "FOUND")
        self.assertEqual(len(errors["selfIntersectionPointMm"]), 3)


if __name__ == "__main__":
    unittest.main()
