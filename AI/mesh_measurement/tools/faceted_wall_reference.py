"""Conditional parallel-plane probe for known axial tube/cap evaluation fixtures.

No ray casting, CSV values or runtime wall estimator are used here. This is not
a universal P01 reference or an independent manufacturing ground truth.
"""

import numpy as np


def parallel_side_reference(mesh):
    normals = np.asarray(mesh.face_normals)
    centers = mesh.triangles_center - mesh.bounds.mean(axis=0)
    side = np.abs(normals[:, 2]) < 1e-6
    radial = np.einsum("ij,ij->i", centers[:, :2], normals[:, :2])
    outer = np.flatnonzero(side & (radial > 0))
    inner = np.flatnonzero(side & (radial < 0))
    if not len(outer) or not len(inner):
        raise ValueError("NO_PAIRED_RADIAL_SIDES")
    gaps = []
    for face in outer:
        opposite = normals[inner] @ normals[face] < -1 + 1e-8
        same_half = centers[inner] @ normals[face] > 0
        candidates = inner[opposite & same_half]
        if not len(candidates):
            raise ValueError("UNPAIRED_RADIAL_SIDE")
        distances = (centers[face] - centers[candidates]) @ normals[face]
        positive = distances[distances > 0]
        if not len(positive):
            raise ValueError("INVALID_PARALLEL_GAP")
        gaps.append(float(positive.min()))
    minimum, maximum = min(gaps), max(gaps)
    if maximum - minimum > 0.0001:
        raise ValueError("NONUNIFORM_RADIAL_GAPS")
    side_fraction = float(mesh.area_faces[side].sum() / mesh.area)
    if side_fraction <= 0.01:
        raise ValueError("INSUFFICIENT_RADIAL_AREA")
    return {
        "method": "conditional-parallel-vertical-face-gap-v1",
        "referenceMm": float(np.median(gaps)),
        "minGapMm": minimum,
        "maxGapMm": maximum,
        "pairedOuterFaces": len(gaps),
        "radialSideAreaFraction": side_fraction,
        "fitSpreadLimitMm": 0.0001,
        "independentManufacturingTruth": False,
    }
