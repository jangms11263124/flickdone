"""240: observe_caps reads the mesh arrays once and filters facets in one pass.

Both changes only remove repeated work. These tests pin that the observations are the same
as the per-facet path, including edges shared by zero or three faces.
"""

import time
import unittest
from dataclasses import replace
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement import feature_caps
from mesh_measurement.feature_settings import FeatureSettings

from tests.feature_fixtures import attached_rectangle

SETTINGS = replace(FeatureSettings(), timeout_seconds=600.0)


def _pins(count=4):
    parts = [trimesh.creation.box((count * 3 + 2, count * 3 + 2, 2))]
    parts[0].apply_translation((0, 0, -1))
    for i in range(count):
        for j in range(count):
            pin = trimesh.creation.cylinder(radius=0.4, height=2, sections=6)
            pin.apply_translation(
                ((i - count / 2) * 3 + 1.5, (j - count / 2) * 3 + 1.5, 1)
            )
            parts.append(pin)
    return trimesh.util.concatenate(parts)


def _open_box():
    box = trimesh.creation.box((4, 4, 4))
    return trimesh.Trimesh(
        box.vertices, box.faces[2:], process=False
    )  # one side missing


def _shared_by_three():
    # A pin whose top edge is also used by an extra fin: that edge has two faces outside the cap.
    mesh = attached_rectangle()
    top = mesh.facets[int(np.argmax(mesh.facets_normal @ [0, 0, 1]))]
    edge = feature_caps._boundary(mesh, top)[0]
    extra = len(mesh.vertices)
    vertices = np.vstack([mesh.vertices, mesh.vertices[edge].mean(axis=0) + [0, 0, 1]])
    faces = np.vstack([mesh.faces, [[edge[0], edge[1], extra]]])
    return trimesh.Trimesh(vertices, faces, process=False)


def _observe(mesh, prefilter=True):
    if prefilter:
        return feature_caps.observe_caps(mesh, SETTINGS, time.monotonic() + 600)
    everything = lambda _mesh, facets, *args: np.ones(len(facets), dtype=bool)  # noqa: E731
    with patch.object(feature_caps, "_side_candidates", everything):
        return feature_caps.observe_caps(mesh, SETTINGS, time.monotonic() + 600)


class SameObservationsTests(unittest.TestCase):
    def test_the_filter_never_changes_what_is_observed(self):
        meshes = {
            "attached rectangle": attached_rectangle(),
            "pins on a plate": _pins(),
            "box": trimesh.creation.box((5, 5, 5)),
            "open box": _open_box(),
            "edge shared by three faces": _shared_by_three(),
            "torus": trimesh.creation.torus(
                major_radius=10, minor_radius=2, major_sections=40, minor_sections=20
            ),
        }
        for name, mesh in meshes.items():
            with self.subTest(name):
                self.assertEqual(_observe(mesh), _observe(mesh, prefilter=False))
        hexagons = [
            o for o in _observe(meshes["pins on a plate"]) if o["sideCount"] == 6
        ]
        self.assertGreaterEqual(len(hexagons), 16)  # every pin top is still observed

    def test_the_filter_keeps_every_facet_whose_sides_pass(self):
        for mesh in (attached_rectangle(), _pins(2), _shared_by_three()):
            arrays = feature_caps._MeshArrays(mesh)
            facets, normals = mesh.facets, np.asarray(mesh.facets_normal)
            face_facets = np.full(len(mesh.faces), -1, dtype=np.int64)
            for facet_id, facet in enumerate(facets):
                face_facets[facet] = facet_id
            keep = feature_caps._side_candidates(
                arrays, facets, normals, face_facets, SETTINGS.normal_tolerance
            )
            adjacency = {}
            for face_id, face in enumerate(arrays.faces):
                for a, b in (
                    (face[0], face[1]),
                    (face[1], face[2]),
                    (face[2], face[0]),
                ):
                    adjacency.setdefault(tuple(sorted((int(a), int(b)))), []).append(
                        face_id
                    )
            for facet_id, (facet, normal) in enumerate(zip(facets, normals)):
                boundary = feature_caps._boundary(arrays, facet)
                center = arrays.vertices[np.unique(boundary)].mean(axis=0)
                sides = feature_caps._side_evidence(
                    arrays, facet, boundary, center, normal, adjacency, SETTINGS
                )
                if sides is not None:
                    self.assertTrue(keep[facet_id], f"facet {facet_id} dropped")

    def test_the_mesh_cache_is_not_rehashed_per_facet(self):
        mesh = trimesh.creation.torus(
            major_radius=30, minor_radius=5, major_sections=100, minor_sections=100
        )
        mesh.face_normals  # build the cache once outside the measured call
        with patch.object(
            trimesh.caching.Cache, "verify", wraps=mesh._cache.verify
        ) as verify:
            _observe(mesh)
        self.assertLess(verify.call_count, 50)  # 10,000 facets used to verify each time


if __name__ == "__main__":
    unittest.main()
