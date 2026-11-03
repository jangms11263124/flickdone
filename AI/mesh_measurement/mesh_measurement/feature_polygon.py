"""Minimum caliper width of a convex planar polygon, independent of mesh axes."""

import numpy as np

from .feature_boundaries import boundary_edges, corner_ids


def convex_cap(mesh, facet, normal, settings):
    boundary = boundary_edges(mesh, facet)
    ids = corner_ids(mesh, boundary, settings.coordinate_tolerance_mm)
    if ids is None or not 3 <= len(ids) <= settings.max_cap_vertices:
        return None
    points = mesh.vertices[ids]
    center = points.mean(axis=0)
    if np.max(np.abs((points - center) @ normal)) > settings.coordinate_tolerance_mm:
        return None
    edges = np.roll(points, -1, axis=0) - points
    turns = np.cross(edges, np.roll(edges, -1, axis=0)) @ normal
    if not (np.all(turns > 0) or np.all(turns < 0)):
        return None  # Concave gear teeth require a separate detector.
    directions = np.cross(edges, normal)
    directions /= np.linalg.norm(directions, axis=1)[:, None]
    widths = np.ptp((points - center) @ directions.T, axis=0)
    index = int(np.argmin(widths))
    width = float(widths[index])
    if not np.isfinite(width) or width <= 10 * settings.coordinate_tolerance_mm:
        return None
    return {
        "boundary": boundary,
        "center": center,
        "sizeMm": width,
        "sideCount": len(ids),
        "measurementDefinition": "CONVEX_MIN_CALIPER_WIDTH",
        "diameterMm": None,
        "acrossFlatsMm": width,
        "widthDirection": directions[index].tolist(),
        "profileType": "CONVEX_POLYGON",
    }
