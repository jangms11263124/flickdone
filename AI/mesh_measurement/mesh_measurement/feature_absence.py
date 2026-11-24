"""Review candidate for one exact shape family; never a BE absence approval.

Six complete rectangular planar faces prove a box within the numerical tolerance.
That proves no attached straight prism *under this restricted definition* only.
It does not prove that the object has no manufacturing feature of any other kind.
"""

import numpy as np

from .feature_boundaries import boundary_edges, corner_ids

PROFILE_ID = "box-no-attached-prism-v1-provisional"


def box_absence_candidate(mesh, settings):
    facets, normals = mesh.facets, mesh.facets_normal
    if len(facets) != 6 or sum(map(len, facets)) != len(mesh.faces):
        return None
    dots = normals @ normals.T
    for i, row in enumerate(dots):
        others = np.delete(row, i)
        opposite = np.abs(others + 1) <= settings.normal_tolerance
        if np.count_nonzero(opposite) != 1:
            return None
        if np.any(np.abs(others[~opposite]) > settings.normal_tolerance):
            return None
    centers = []
    for facet, normal in zip(facets, normals):
        center = _rectangle_center(mesh, facet, normal, settings)
        if center is None:
            return None
        centers.append(center.tolist())
    return {
        "profileId": PROFILE_ID,
        "state": "CANDIDATE_NOT_APPROVED",
        "definition": "NO_ATTACHED_STRAIGHT_PRISM_ON_EXACT_BOX",
        "inspectionCompleted": True,
        "scopeSupported": True,
        "detectedCount": 0,
        "proof": {"planarRectangularFaceCount": 6, "faceCentersMm": centers},
        "productionApproved": False,
    }


def _rectangle_center(mesh, facet, normal, settings):
    """Center of one planar rectangular face, or None when it is not one."""
    ids = corner_ids(
        mesh, boundary_edges(mesh, facet), settings.coordinate_tolerance_mm
    )
    if ids is None or len(ids) != 4:
        return None
    points = mesh.vertices[ids]
    center = points.mean(axis=0)
    distances = (mesh.vertices - center) @ normal
    if np.max(distances) > settings.coordinate_tolerance_mm:
        return None
    if np.max(np.abs((points - center) @ normal)) > settings.coordinate_tolerance_mm:
        return None
    edges = np.roll(points, -1, axis=0) - points
    edges /= np.linalg.norm(edges, axis=1)[:, None]
    if np.any(
        np.abs(np.sum(edges * np.roll(edges, -1, axis=0), axis=1))
        > settings.normal_tolerance
    ):
        return None
    return center
