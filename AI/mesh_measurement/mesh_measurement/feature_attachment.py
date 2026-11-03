"""Verify a constant-section extrusion joins an outward-facing body surface.

A cap alone is insufficient: an isolated cylinder or thin block has caps too.
This deliberately supports straight planar side strips, not arbitrary curved roots.
"""

import numpy as np

from .feature_boundaries import boundary_edges, corner_ids


def _strip_root(mesh, side_facet, center, axis, adjacency, settings):
    edges = boundary_edges(mesh, side_facet)
    corners = corner_ids(mesh, edges, settings.coordinate_tolerance_mm)
    if corners is None or len(corners) != 4:
        return None
    points = mesh.vertices[corners]
    depth = -(points - center) @ axis
    height = float(depth.max())
    tol = settings.coordinate_tolerance_mm
    top = points[np.abs(depth) <= tol]
    bottom = points[np.abs(depth - height) <= tol]
    if height <= tol or len(top) != 2 or len(bottom) != 2:
        return None
    distances = np.linalg.norm((bottom + height * axis)[:, None] - top, axis=2)
    if np.any(distances.min(axis=0) > tol) or np.any(distances.min(axis=1) > tol):
        return None
    side_ids = set(map(int, side_facet))
    root_faces = set()
    for edge in edges:
        if not np.all(np.abs(-(mesh.vertices[edge] - center) @ axis - height) <= tol):
            continue
        others = [
            face for face in adjacency[tuple(map(int, edge))] if face not in side_ids
        ]
        if len(others) != 1:
            return None
        root_face = others[0]
        if float(mesh.face_normals[root_face] @ axis) < 1 - settings.normal_tolerance:
            return None
        root_faces.add(int(root_face))
    return (height, root_faces) if root_faces else None


def classify_attachment(
    mesh, side_ids, center, axis, adjacency, face_facets, facets, settings
):
    side_facets = {int(face_facets[face_id]) for face_id in side_ids}
    if -1 in side_facets:
        return {"state": "UNVERIFIED", "reasonCode": "UNSUPPORTED_SIDE_STRIP"}
    roots = []
    for facet_id in sorted(side_facets):
        root = _strip_root(mesh, facets[facet_id], center, axis, adjacency, settings)
        if root is None:
            return {
                "state": "UNVERIFIED",
                "reasonCode": "PRISM_ATTACHMENT_NOT_VERIFIED",
            }
        roots.append(root)
    heights = [row[0] for row in roots]
    if max(heights) - min(heights) > settings.coordinate_tolerance_mm:
        return {"state": "UNVERIFIED", "reasonCode": "NON_PLANAR_PRISM_ROOT"}
    return {
        "state": "ATTACHED_PRISM",
        "reasonCode": None,
        "heightMm": float(np.mean(heights)),
        "rootFaceIds": sorted(set().union(*(row[1] for row in roots))),
        "rootCenterMm": (center - np.mean(heights) * axis).tolist(),
    }
