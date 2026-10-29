"""Outward-rounded interval certificates for projected separation only.

Unknown/overlapping projections always go to the exact integer predicate.
No epsilon, normal-angle cutoff or rounded coplanarity decision is used.
"""

import numpy as np


def difference(a, b):
    value = a - b
    return np.nextafter(value, -np.inf), np.nextafter(value, np.inf)


def subtract(a, b):
    return np.nextafter(a[0] - b[1], -np.inf), np.nextafter(a[1] - b[0], np.inf)


def multiply(a, b):
    values = np.stack([a[i] * b[j] for i in range(2) for j in range(2)])
    return np.nextafter(values.min(axis=0), -np.inf), np.nextafter(
        values.max(axis=0), np.inf
    )


def cross2(a, b):
    return subtract(
        multiply((a[0][:, 0], a[1][:, 0]), (b[0][:, 1], b[1][:, 1])),
        multiply((a[0][:, 1], a[1][:, 1]), (b[0][:, 0], b[1][:, 0])),
    )


def _sign(interval):
    return (interval[0] > 0).astype(np.int8) - (interval[1] < 0).astype(np.int8)


def _negative(interval):
    return -interval[1], -interval[0]


def _wrong_side(interval, reference):
    return ((reference > 0) & (interval[1] < 0)) | ((reference < 0) & (interval[0] > 0))


def _projected_vectors(vertices, centers, a, b):
    normal = np.cross(vertices[a[:, 0]] - centers, vertices[a[:, 1]] - centers)
    drop = np.abs(normal).argmax(axis=1)
    axes = np.array([[1, 2], [0, 2], [0, 1]])[drop]
    index = np.arange(len(a))[:, None]

    def vector(ids):
        return difference(vertices[ids][index, axes], centers[index, axes])

    return vector(a[:, 0]), vector(a[:, 1]), vector(b[:, 0]), vector(b[:, 1])


def vertex_separated(vertices, center_ids, a, b):
    """Disjoint pointed 2D cones imply contact only at the shared vertex."""
    u, v, s, t = _projected_vectors(vertices, vertices[center_ids], a, b)
    sign_a, sign_b = _sign(cross2(u, v)), _sign(cross2(s, t))
    us, ut, vs, vt = cross2(u, s), cross2(u, t), cross2(v, s), cross2(v, t)
    outside_s = _wrong_side(us, sign_a) | _wrong_side(_negative(vs), sign_a)
    outside_t = _wrong_side(ut, sign_a) | _wrong_side(_negative(vt), sign_a)
    outside_u = _wrong_side(_negative(us), sign_b) | _wrong_side(ut, sign_b)
    outside_v = _wrong_side(_negative(vs), sign_b) | _wrong_side(vt, sign_b)
    return (sign_a != 0) & (sign_b != 0) & outside_s & outside_t & outside_u & outside_v


def edge_separated(vertices, common, a, b):
    """Opposite projected edge sides certify no overlap beyond that edge."""
    u, v, _, t = _projected_vectors(
        vertices,
        vertices[common[:, 0]],
        np.column_stack((common[:, 1], a)),
        np.column_stack((common[:, 1], b)),
    )
    sa, sb = _sign(cross2(u, v)), _sign(cross2(u, t))
    return (sa != 0) & (sb != 0) & (sa != sb)
