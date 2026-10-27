"""Fan triangulation restricted to planar, strictly convex simple polygons."""

import numpy as np

PLANAR_TOLERANCE_MM = 1e-4
TURN_TOLERANCE = 1e-12


def triangulate_polygon(points, scale_to_mm):
    """Return local indices, rejecting ambiguous boundaries without partial output."""
    points = np.asarray(points, dtype=np.float64)
    if len(np.unique(points, axis=0)) != len(points):
        raise ValueError("Repeated polygon vertex")
    scale = np.abs(points).max()
    if scale == 0:
        raise ValueError("Zero-size polygon")
    local = points / scale
    local = local - local[0]
    extent = np.linalg.norm(np.ptp(local, axis=0))
    if extent == 0:
        raise ValueError("Zero-size polygon")
    local /= extent
    normal = np.cross(local, np.roll(local, -1, axis=0)).sum(axis=0)
    length = np.linalg.norm(normal)
    if length <= TURN_TOLERANCE:
        raise ValueError("Unreliable polygon plane")
    normal /= length
    # Compare in normalized space, but keep the physical allowance fixed in mm.
    tolerance = PLANAR_TOLERANCE_MM / scale_to_mm / scale / extent
    if np.max(np.abs(local @ normal)) > tolerance:
        raise ValueError("Nonplanar polygon")
    projected = np.delete(local, np.argmax(np.abs(normal)), axis=1)
    edges = np.roll(projected, -1, axis=0) - projected
    following = np.roll(edges, -1, axis=0)
    turns = edges[:, 0] * following[:, 1] - edges[:, 1] * following[:, 0]
    if not (np.all(turns > TURN_TOLERANCE) or np.all(turns < -TURN_TOLERANCE)):
        raise ValueError("Nonconvex or degenerate polygon")
    # A star can have same-sign local turns. Require one full turn, not two or more.
    total_turn = np.arctan2(turns, np.sum(edges * following, axis=1)).sum()
    if abs(abs(total_turn) - 2 * np.pi) > 1e-6:
        raise ValueError("Non-simple polygon")
    return [(0, index, index + 1) for index in range(1, len(points) - 1)]
