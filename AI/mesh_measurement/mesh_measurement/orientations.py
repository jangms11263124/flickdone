"""Exact signed axis permutations: bbox is permuted, never recomputed by trig."""

import numpy as np

from .measurement import MeasurementError

ORIENTATIONS = (
    ("ORIGINAL", (0, 1, 2), (1, 1, 1)),
    ("ROT_X_180", (0, 1, 2), (1, -1, -1)),
    ("ROT_X_90", (0, 2, 1), (1, -1, 1)),
    ("ROT_X_270", (0, 2, 1), (1, 1, -1)),
    ("ROT_Y_90", (2, 1, 0), (1, 1, -1)),
    ("ROT_Y_270", (2, 1, 0), (-1, 1, 1)),
)


def measure_orientations(mesh, settings):
    extents = np.asarray(mesh.extents)
    results = []
    for code, axes, signs in ORIENTATIONS:
        vertices = mesh.vertices[:, axes] * signs
        normals = mesh.face_normals[:, axes] * signs
        heights = vertices[mesh.faces, 2]
        centroid_z = heights[:, 0] + (heights[:, 1:] - heights[:, :1]).sum(axis=1) / 3
        bottom = centroid_z - vertices[:, 2].min() <= settings.bottom_tolerance_mm
        # Downward normal with its face exceeding the angle from the vertical.
        downward = (
            normals[:, 2] < -np.sin(np.deg2rad(settings.overhang_angle_deg)) - 1e-12
        )
        area = np.asarray(mesh.area_faces)
        denominator = float(area.sum())
        if denominator <= 0 or not np.isfinite(denominator):
            raise MeasurementError("ORIENTATION_AREA_UNDEFINED")
        ratio = float(area[downward & ~bottom].sum() / denominator)
        results.append(
            {
                "code": code,
                "bboxMm": dict(zip("xyz", map(float, extents[list(axes)]))),
                "overhangRatio": ratio,
            }
        )
    return results
