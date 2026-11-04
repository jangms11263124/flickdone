"""Positive observations of convex polygon caps with outward prismatic sides.

This is a detector for one feature family, not a proof that all features were found.
Neither triangle edge length nor whole-mesh bounding boxes are feature measurements.
"""

import time

import numpy as np

from .measurement import MeasurementError
from .feature_boundaries import boundary_edges as _boundary, corner_ids as _corner_ids
from .feature_attachment import classify_attachment
from .feature_polygon import convex_cap


class _MeshArrays:
    """The three arrays the cap helpers read, copied once as plain numpy arrays.

    Reading `mesh.face_normals` (and the other cached properties) makes trimesh hash the whole
    mesh to check its cache, so reading it once per candidate facet grew with facets x faces:
    a 20,000-face torus took about 19 s and 40,000 faces about 57 s (S15P31D110-240). The values
    are the same; only where they are read from changes.
    """

    __slots__ = ("vertices", "faces", "face_normals")

    def __init__(self, mesh):
        self.vertices = np.array(mesh.vertices, dtype=np.float64)
        self.faces = np.array(mesh.faces, dtype=np.int64)
        self.face_normals = np.array(mesh.face_normals, dtype=np.float64)


def check_deadline(deadline):
    if time.monotonic() > deadline:
        raise MeasurementError("FEATURE_TIMEOUT")


def _regular_cap(mesh, facet, normal, settings):
    boundary = _boundary(mesh, facet)
    ids = _corner_ids(mesh, boundary, settings.coordinate_tolerance_mm)
    if ids is None or not 6 <= len(ids) <= settings.max_cap_vertices:
        return None
    points = mesh.vertices[ids]
    origin = points.mean(axis=0)
    _, _, basis = np.linalg.svd(points - origin, full_matrices=False)
    xy = (points - origin) @ basis[:2].T
    if np.max(np.abs((points - origin) @ normal)) > settings.coordinate_tolerance_mm:
        return None
    matrix = np.column_stack((2 * xy, np.ones(len(xy))))
    fit, _, rank, _ = np.linalg.lstsq(matrix, np.sum(xy * xy, axis=1), rcond=None)
    if rank != 3:
        return None
    center = origin + fit[:2] @ basis[:2]
    radial = points - center
    radii = np.linalg.norm(radial, axis=1)
    radius = float(radii.mean())
    tolerance = settings.coordinate_tolerance_mm
    if radius <= 10 * tolerance or np.max(np.abs(radii - radius)) > tolerance:
        return None
    angles = np.arctan2((xy - fit[:2])[:, 1], (xy - fit[:2])[:, 0])
    order = np.argsort(angles)
    expected_edges = {
        tuple(sorted((int(ids[order[i]]), int(ids[order[(i + 1) % len(ids)]]))))
        for i in range(len(ids))
    }
    if expected_edges != {
        tuple(sorted((int(ids[i]), int(ids[(i + 1) % len(ids)]))))
        for i in range(len(ids))
    }:
        return None
    gaps = np.diff(np.r_[np.sort(angles), np.sort(angles)[0] + 2 * np.pi])
    if np.max(np.abs(gaps - 2 * np.pi / len(ids))) > settings.angular_tolerance_radians:
        return None
    return boundary, center, radius, len(ids)


def _side_evidence(mesh, facet, boundary, center, normal, adjacency, settings):
    cap = set(map(int, facet))
    heights = []
    side_ids = []
    for edge in boundary:
        faces = adjacency.get(tuple(map(int, edge)), ())
        others = [face for face in faces if face not in cap]
        if len(others) != 1:
            return None
        face_id = others[0]
        side_normal = mesh.face_normals[face_id]
        if abs(float(side_normal @ normal)) > settings.normal_tolerance:
            return None
        radial = mesh.vertices[edge].mean(axis=0) - center
        tangent = mesh.vertices[edge[1]] - mesh.vertices[edge[0]]
        outward = np.cross(tangent, normal)
        outward /= np.linalg.norm(outward)
        if float(outward @ radial) < 0:
            outward = -outward
        if float(outward @ side_normal) < 1 - settings.normal_tolerance:
            return (
                None  # Reject inward-facing hole rims as well as non-prismatic sides.
            )
        vertices = mesh.vertices[mesh.faces[face_id]]
        height = -float(np.min((vertices - center) @ normal))
        if height <= settings.coordinate_tolerance_mm:
            return None
        heights.append(height)
        side_ids.append(int(face_id))
    return min(heights), side_ids


def _side_candidates(mesh, facets, normals, face_facets, normal_tolerance):
    """Facets that can pass `_side_evidence`'s first test, checked for all facets at once.

    `_side_evidence` rejects a cap unless every boundary edge has exactly one face outside the
    cap and that face is perpendicular to the cap (|n_side . n_cap| <= normal_tolerance). This
    is the same test on the same arrays, so it only skips facets that would be rejected anyway;
    the per-facet work it saves dominated large curved meshes (S15P31D110-240).
    """
    edges = np.sort(mesh.faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2), axis=1)
    owner = np.repeat(np.arange(len(mesh.faces)), 3)
    _, edge_id, edge_count = np.unique(
        edges, axis=0, return_inverse=True, return_counts=True
    )
    edge_id = edge_id.reshape(-1)
    facet_of = face_facets[owner]
    keep = np.ones(len(facets), dtype=bool)
    inside = facet_of >= 0
    # how often each edge occurs inside the facet of each occurrence (2 = interior edge)
    key = edge_id[inside].astype(np.int64) * len(facets) + facet_of[inside]
    _, key_id, key_count = np.unique(key, return_inverse=True, return_counts=True)
    occurrence = np.flatnonzero(inside)
    boundary = occurrence[key_count[key_id.reshape(-1)] == 1]
    if not len(boundary):
        return keep
    cap = facet_of[boundary]
    total = edge_count[edge_id[boundary]]
    keep[cap[total != 2]] = False  # zero or several faces outside the cap
    paired = boundary[total == 2]
    if len(paired):
        # the other occurrence of the edge is the side face
        order = np.argsort(edge_id, kind="stable")
        sorted_ids = edge_id[order]
        first = np.searchsorted(sorted_ids, edge_id[paired])
        a, b = order[first], order[first + 1]
        other = np.where(a == paired, b, a)
        dots = np.abs(
            np.einsum(
                "ij,ij->i", mesh.face_normals[owner[other]], normals[facet_of[paired]]
            )
        )
        keep[facet_of[paired][dots > normal_tolerance]] = False
    return keep


def observe_caps(mesh, settings, deadline):
    facets = mesh.facets
    normals = mesh.facets_normal
    arrays = _MeshArrays(mesh)
    mesh = arrays  # the helpers below only read vertices, faces and face_normals
    adjacency = {}
    for face_id, face in enumerate(mesh.faces):
        if face_id % 256 == 0:
            check_deadline(deadline)
        for a, b in ((face[0], face[1]), (face[1], face[2]), (face[2], face[0])):
            adjacency.setdefault(tuple(sorted((int(a), int(b)))), []).append(face_id)
    observations = []
    face_facets = np.full(len(mesh.faces), -1, dtype=np.int64)
    for facet_id, facet in enumerate(facets):
        face_facets[facet] = facet_id
    check_deadline(deadline)
    candidates = _side_candidates(
        mesh, facets, np.asarray(normals), face_facets, settings.normal_tolerance
    )
    for facet, normal, candidate in zip(facets, normals, candidates):
        check_deadline(deadline)
        if not candidate:
            continue
        cap = convex_cap(mesh, facet, normal, settings)
        if cap is None:
            continue
        boundary, center = cap["boundary"], cap["center"]
        regular = _regular_cap(mesh, facet, normal, settings)
        if regular is not None:
            _, _, radius, _ = regular
            # Circumdiameter is diagnostic only. The measured width never depends
            # on whether a polygon looks circular or on its number of corners.
            cap.update(profileType="REGULAR_POLYGON", diameterMm=2 * radius)
        sides = _side_evidence(
            mesh, facet, boundary, center, normal, adjacency, settings
        )
        if sides is None:
            continue
        height, side_ids = sides
        observations.append(
            {
                "diameterMm": cap["diameterMm"],
                "acrossFlatsMm": cap["acrossFlatsMm"],
                "thicknessMm": cap["sizeMm"],
                "sideCount": cap["sideCount"],
                "profileType": cap["profileType"],
                "measurementDefinition": cap["measurementDefinition"],
                "widthDirection": cap["widthDirection"],
                "attachment": classify_attachment(
                    mesh,
                    side_ids,
                    center,
                    normal,
                    adjacency,
                    face_facets,
                    facets,
                    settings,
                ),
                "observedSideDepthMm": height,
                "centerMm": center.tolist(),
                "axis": normal.tolist(),
                "capFaceIds": list(map(int, facet)),
                "sideFaceIds": side_ids,
            }
        )
    check_deadline(deadline)
    return observations
