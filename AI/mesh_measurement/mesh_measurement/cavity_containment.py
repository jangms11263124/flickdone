"""Float64 winding membership with explicit near-surface rejection and batching."""

import time

import numpy as np
import trimesh

from .measurement import MeasurementError

ROW_DOT = "ij,ij->i"  # 행마다 내적 (np.einsum)


def check_cavity_deadline(deadline):
    if time.monotonic() > deadline:
        raise MeasurementError("CAVITY_TIMEOUT")


def winding_at_point(triangles, point, settings, deadline):
    angle_sum = 0.0
    closest = float("inf")
    for start in range(0, len(triangles), settings.triangle_batch_size):
        check_cavity_deadline(deadline)
        block = triangles[start : start + settings.triangle_batch_size]
        nearest = trimesh.triangles.closest_point(
            block, np.broadcast_to(point, (len(block), 3))
        )
        closest = min(closest, float(np.linalg.norm(nearest - point, axis=1).min()))
        if closest <= settings.clearance_mm:
            raise MeasurementError("CAVITY_NEAR_SURFACE_AMBIGUOUS")
        vectors = block - point
        a, b, c = vectors[:, 0], vectors[:, 1], vectors[:, 2]
        la, lb, lc = (np.linalg.norm(v, axis=1) for v in (a, b, c))
        numerator = np.einsum(ROW_DOT, a, np.cross(b, c))
        denominator = (
            la * lb * lc
            + np.einsum(ROW_DOT, a, b) * lc
            + np.einsum(ROW_DOT, b, c) * la
            + np.einsum(ROW_DOT, c, a) * lb
        )
        angles = 2 * np.arctan2(numerator, denominator)
        if not np.isfinite(angles).all():
            raise MeasurementError("CAVITY_NUMERIC_AMBIGUOUS")
        angle_sum += float(angles.sum(dtype=np.float64))
    winding = abs(angle_sum / (4 * np.pi))
    if abs(winding - 1) <= settings.winding_tolerance:
        return True, winding, closest
    if winding <= settings.winding_tolerance:
        return False, winding, closest
    raise MeasurementError("CAVITY_NUMERIC_AMBIGUOUS")


def shell_inside(inner, outer, settings, deadline):
    # Full bbox inclusion is necessary, never sufficient evidence of containment.
    if np.any(inner.bounds[0] < outer.bounds[0] - settings.clearance_mm) or np.any(
        inner.bounds[1] > outer.bounds[1] + settings.clearance_mm
    ):
        return False, {"method": "AABB_NOT_CONTAINED", "probes": []}
    vertices = inner.vertices
    ids = np.unique(np.r_[vertices.argmin(axis=0), vertices.argmax(axis=0)])
    probes = []
    for index in ids:
        inside, winding, distance = winding_at_point(
            outer.triangles, vertices[index], settings, deadline
        )
        probes.append(
            {
                "pointMm": vertices[index].tolist(),
                "inside": inside,
                "absoluteWinding": winding,
                "surfaceDistanceMm": distance,
            }
        )
    values = {row["inside"] for row in probes}
    if len(values) != 1:
        raise MeasurementError("CAVITY_INCONSISTENT_CONTAINMENT")
    return values.pop(), {"method": "FLOAT64_WINDING", "probes": probes}
