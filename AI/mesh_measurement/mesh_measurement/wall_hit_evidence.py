"""Recover target-normal bounds from the same float64 distances as wall rays."""

import numpy as np

from .wall_settings import WallMeasurementError


def recover_hit_evidence(
    mesh, points, directions, source_ids, hit_ids, values, candidate_distances
):
    original, valid = candidate_distances(mesh, points, directions, hit_ids)
    if np.any(original[valid] != values[valid]):
        raise WallMeasurementError("WALL_HIT_EVIDENCE_MISMATCH")
    normals = np.asarray(mesh.face_normals)
    dots = np.einsum("ij,ij->i", normals[source_ids], normals[hit_ids])
    low, high = dots.copy(), dots.copy()
    targets = {}
    for index in np.flatnonzero(~valid):
        neighbors = np.unique(mesh.vertex_faces[mesh.faces[hit_ids[index]]])
        neighbors = neighbors[neighbors >= 0]
        options, accepted = candidate_distances(
            mesh,
            np.repeat(points[index : index + 1], len(neighbors), axis=0),
            np.repeat(directions[index : index + 1], len(neighbors), axis=0),
            neighbors,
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
