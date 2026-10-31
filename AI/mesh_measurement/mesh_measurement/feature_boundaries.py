"""Coplanar boundary loops with collinear tessellation vertices removed."""

import numpy as np


def boundary_edges(mesh, facet):
    faces = mesh.faces[facet]
    edges = np.sort(faces[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2), axis=1)
    unique, counts = np.unique(edges, axis=0, return_counts=True)
    return unique[counts == 1]


def corner_ids(mesh, boundary, tolerance):
    ids, degree = np.unique(boundary, return_counts=True)
    if len(ids) < 3 or np.any(degree != 2):
        return None
    neighbors = {}
    for a, b in boundary:
        neighbors.setdefault(int(a), []).append(int(b))
        neighbors.setdefault(int(b), []).append(int(a))
    ordered = [int(ids[0])]
    previous, current = ordered[0], neighbors[ordered[0]][0]
    while current != ordered[0] and len(ordered) < len(ids):
        ordered.append(current)
        following = next(value for value in neighbors[current] if value != previous)
        previous, current = current, following
    if len(ordered) != len(ids) or current != ordered[0]:
        return None
    points = mesh.vertices[ordered]
    before = points - np.roll(points, 1, axis=0)
    after = np.roll(points, -1, axis=0) - points
    denominator = np.linalg.norm(before + after, axis=1)
    distance = np.divide(
        np.linalg.norm(np.cross(before, after), axis=1),
        denominator,
        out=np.zeros(len(points)),
        where=denominator > 0,
    )
    keep = (distance > tolerance) | (np.sum(before * after, axis=1) <= 0)
    return np.asarray(ordered)[keep]
