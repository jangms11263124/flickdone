"""Bounded topology candidate pass; shared contact is allowed, overlap is not."""

import numpy as np

from .exact_intersections import shared_intersection_exact
from .shared_filters import edge_separated, vertex_separated

CHUNK_PAIRS = 32_768


class SharedLimit(Exception):
    pass


def _batches(faces, settings, record, guard):
    flat = faces.ravel()
    counts = np.bincount(flat)
    record["sharedPairCandidatesTotal"] = int(np.sum(counts * (counts - 1) // 2))
    if record["sharedPairCandidatesTotal"] > settings.intersection_max_shared_pairs:
        raise SharedLimit("INTERSECTION_SHARED_PAIR_LIMIT")
    if counts.max() > settings.intersection_max_vertex_degree:
        raise SharedLimit("INTERSECTION_VERTEX_DEGREE_LIMIT")
    guard()
    order = np.argsort(flat, kind="stable")
    adjacent = (order // 3).astype(np.int32)
    del order
    offsets = np.r_[0, np.cumsum(counts)]
    for degree in np.unique(counts[counts > 1]):
        guard()
        vertices = np.flatnonzero(counts == degree)
        left, right = np.triu_indices(degree, 1)
        fan_chunk = max(1, CHUNK_PAIRS // len(left))
        for start in range(0, len(vertices), fan_chunk):
            guard()
            selected = vertices[start : start + fan_chunk]
            fan = adjacent[offsets[selected, None] + np.arange(degree)]
            for index in range(0, len(left), CHUNK_PAIRS):
                ii, jj = (
                    left[index : index + CHUNK_PAIRS],
                    right[index : index + CHUNK_PAIRS],
                )
                yield (
                    fan[:, ii].ravel(),
                    fan[:, jj].ravel(),
                    np.repeat(selected, len(ii)),
                )


def _certify(vertices, fa, fb, shared, counts, centers):
    safe = np.zeros(len(fa), dtype=bool)
    single = counts == 1
    if np.any(single):
        a = fa[single][~shared[single]].reshape(-1, 2)
        in_a = (fb[single, :, None] == fa[single, None, :]).any(axis=2)
        b = fb[single][~in_a].reshape(-1, 2)
        safe[single] = vertex_separated(vertices, centers[single], a, b)
    edge = counts == 2
    if np.any(edge):
        common = np.sort(
            np.where(shared[edge], fa[edge], np.iinfo(np.int32).max), axis=1
        )[:, :2]
        a = fa[edge][~shared[edge]]
        in_a = (fb[edge, :, None] == fa[edge, None, :]).any(axis=2)
        b = fb[edge][~in_a]
        safe[edge] = edge_separated(vertices, common, a, b)
    return safe


def _distinct_ids(faces):
    return (
        (faces[:, 0] != faces[:, 1])
        & (faces[:, 1] != faces[:, 2])
        & (faces[:, 0] != faces[:, 2])
    )


def check_shared_pairs(vertices, faces, settings, record, guard):
    record.update(
        sharedVertexPairsExcluded=False,
        sharedPairSearchComplete=False,
        sharedPairsVisited=0,
        sharedPairsCertified=0,
        sharedPairsExactChecked=0,
        sharedDegeneratePairsExcluded=0,
    )
    for first, second, centers in _batches(faces, settings, record, guard):
        guard()
        fa, fb = faces[first], faces[second]
        shared = (fa[:, :, None] == fb[:, None, :]).any(axis=2)
        canonical = np.where(shared, fa, np.iinfo(np.int32).max).min(axis=1) == centers
        valid = _distinct_ids(fa) & _distinct_ids(fb) & (first != second)
        record["sharedDegeneratePairsExcluded"] += int((canonical & ~valid).sum())
        canonical &= valid
        first, second, fa, fb, shared, centers = [
            x[canonical] for x in (first, second, fa, fb, shared, centers)
        ]
        record["sharedPairsVisited"] += len(first)
        counts = shared.sum(axis=1)
        safe = _certify(vertices, fa, fb, shared, counts, centers)
        record["sharedPairsCertified"] += int(safe.sum())
        pair = _first_exact_overlap(
            vertices, fa, fb, first, second, safe, settings, record, guard
        )
        if pair is not None:
            return pair
    record["sharedPairSearchComplete"] = True
    return None


def _first_exact_overlap(
    vertices, fa, fb, first, second, safe, settings, record, guard
):
    for index in np.flatnonzero(~safe):
        guard()
        if record["exactPairsChecked"] >= settings.intersection_max_exact_pairs:
            raise SharedLimit("INTERSECTION_EXACT_PAIR_LIMIT")
        record["exactPairsChecked"] += 1
        record["sharedPairsExactChecked"] += 1
        try:
            overlaps = shared_intersection_exact(
                vertices[fa[index]], vertices[fb[index]], fa[index], fb[index]
            )
        except ValueError as exc:
            if str(exc) != "DEGENERATE_INTERSECTION_TRIANGLE":
                raise
            # Separate degenerateFaceCount blocks validity; repair then rechecks.
            record["sharedDegeneratePairsExcluded"] += 1
            continue
        if overlaps:
            return [int(first[index]), int(second[index])]
    return None
