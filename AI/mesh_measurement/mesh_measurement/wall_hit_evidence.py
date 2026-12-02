"""Recover target-normal bounds from the same float64 distances as wall rays."""

import numpy as np

from .vertex_faces import vertex_face_neighbors
from .wall_settings import WallMeasurementError


def recover_hit_evidence(
    mesh,
    points,
    directions,
    source_ids,
    hit_ids,
    values,
    candidate_distances,
    *,
    edge_tolerance_mm=0.0,
    unresolved=None,
    face_arrays=None,
):
    """Same order as wall_rays._refine_hits: strict, then the edge tolerance.

    An unresolved probe (no face explains the float32 hit) reports the float32
    face's normal; the local path fails it if that face would be accepted.
    face_arrays: wall_rays.HitFaceArrays of this mesh. It goes to
    candidate_distances instead of the mesh, so the per-probe loop below does not
    hash the whole mesh on every call.
    """
    if unresolved is None:
        unresolved = np.zeros(len(values), dtype=bool)
    faces = mesh if face_arrays is None else face_arrays
    original, valid = candidate_distances(faces, points, directions, hit_ids)
    # An unresolved probe keeps its float32 value, so only resolved ones must match.
    checked = valid & ~unresolved
    if np.any(original[checked] != values[checked]):
        raise WallMeasurementError("WALL_HIT_EVIDENCE_MISMATCH")
    normals = np.asarray(faces.face_normals)
    dots = np.einsum("ij,ij->i", normals[source_ids], normals[hit_ids])
    low, high = dots.copy(), dots.copy()
    targets = {}
    for index in np.flatnonzero(~valid):
        if unresolved[index]:
            continue
        neighbors = vertex_face_neighbors(mesh, mesh.faces[hit_ids[index]])
        options, accepted = candidate_distances(
            faces,
            np.repeat(points[index : index + 1], len(neighbors), axis=0),
            np.repeat(directions[index : index + 1], len(neighbors), axis=0),
            neighbors,
        )
        winners = neighbors[accepted & (options == values[index])]
        if not len(winners) and edge_tolerance_mm > 0:
            options, accepted = candidate_distances(
                faces,
                np.repeat(points[index : index + 1], len(neighbors), axis=0),
                np.repeat(directions[index : index + 1], len(neighbors), axis=0),
                neighbors,
                edge_tolerance_mm,
            )
            winners = neighbors[accepted & (options == values[index])]
        if not len(winners):
            raise WallMeasurementError("WALL_HIT_EVIDENCE_UNRESOLVED")
        winner_dots = normals[winners] @ normals[source_ids[index]]
        low[index], high[index] = winner_dots.min(), winner_dots.max()
        targets[int(index)] = winners.tolist()
    if not np.isfinite(low).all() or not np.isfinite(high).all():
        raise WallMeasurementError("INVALID_WALL_HIT_NORMAL")
    return {
        "normalDotMin": low,
        "normalDotMax": high,
        "initialHitIds": np.asarray(hit_ids).copy(),
        "refinedHitCandidates": targets,
    }
