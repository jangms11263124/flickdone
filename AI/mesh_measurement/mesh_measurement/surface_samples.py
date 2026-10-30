"""Deterministic equal-area strata; tiny faces do not receive equal face weights."""

import numpy as np

from .wall_settings import WallMeasurementError


def sample_surface(mesh, count, seed):
    area = np.asarray(mesh.area_faces, dtype=np.float64)
    if not np.isfinite(area).all() or np.any(area <= 0):
        raise WallMeasurementError("INVALID_SAMPLE_SURFACE")
    cumulative = np.cumsum(area)
    positions = (np.arange(count, dtype=np.float64) + 0.5) / count * cumulative[-1]
    face_ids = np.searchsorted(cumulative, positions, side="right")
    triangles = mesh.triangles[face_ids]
    uniform = np.random.default_rng(seed).random((count, 2))
    root = np.sqrt(uniform[:, 0])
    weights = np.column_stack(
        (1 - root, root * (1 - uniform[:, 1]), root * uniform[:, 1])
    )
    points = np.einsum("ij,ijk->ik", weights, triangles)
    normals = np.asarray(mesh.face_normals[face_ids])
    # Remove accumulation error normal to the originating triangle, not edge geometry.
    error = np.einsum("ij,ij->i", triangles[:, 0] - points, normals)
    points += error[:, None] * normals
    return points, normals, face_ids
