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


def observe_caps(mesh, settings, deadline):
    adjacency = {}
    for face_id, face in enumerate(mesh.faces):
        if face_id % 256 == 0:
            check_deadline(deadline)
        for a, b in ((face[0], face[1]), (face[1], face[2]), (face[2], face[0])):
            adjacency.setdefault(tuple(sorted((int(a), int(b)))), []).append(face_id)
    observations = []
    facets = mesh.facets
    normals = mesh.facets_normal
    face_facets = np.full(len(mesh.faces), -1, dtype=np.int64)
    for facet_id, facet in enumerate(facets):
        face_facets[facet] = facet_id
    check_deadline(deadline)
    for facet, normal in zip(facets, normals):
        check_deadline(deadline)
        regular = _regular_cap(mesh, facet, normal, settings)
        if regular is not None:
            boundary, center, radius, side_count = regular
            cap = {
                "boundary": boundary,
                "center": center,
                "sizeMm": 2 * radius,
                "sideCount": side_count,
                "profileType": "REGULAR_POLYGON",
                "measurementDefinition": "REGULAR_CIRCUMDIAMETER",
                "diameterMm": 2 * radius,
                "acrossFlatsMm": 2 * radius * float(np.cos(np.pi / side_count)),
                "widthDirection": None,
            }
        else:
            cap = convex_cap(mesh, facet, normal, settings)
            if cap is None:
                continue
            boundary, center = cap["boundary"], cap["center"]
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
