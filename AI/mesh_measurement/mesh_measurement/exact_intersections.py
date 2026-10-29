"""Exact SAT on loaded finite float64 triangles, not inferred design geometry.

Adapted from the supplied robust_geometry_validator.py (2026-10-27 package).
Degenerate faces are diagnosed separately and are not accepted by this predicate.
"""


def _sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def _cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _coordinate_ratios(triangle):
    return [float(value).as_integer_ratio() for point in triangle for value in point]


def integer_triangles(first, second):
    """Translate and scale exact dyadic coordinates to a common integer grid."""
    ratios = _coordinate_ratios(first) + _coordinate_ratios(second)
    exponent = max(d.bit_length() - 1 for _, d in ratios)
    integers = [n << (exponent - (d.bit_length() - 1)) for n, d in ratios]
    points = [tuple(integers[k : k + 3]) for k in range(0, 18, 3)]
    origin = points[0]
    points = [_sub(p, origin) for p in points]
    return points[:3], points[3:]


def triangles_intersect_exact(first, second):
    """Inclusive contact/overlap of two nondegenerate triangles, no epsilon."""
    a, b = integer_triangles(first, second)
    ea = [_sub(a[(i + 1) % 3], a[i]) for i in range(3)]
    eb = [_sub(b[(i + 1) % 3], b[i]) for i in range(3)]
    na, nb = _cross(ea[0], ea[1]), _cross(eb[0], eb[1])
    if na == (0, 0, 0) or nb == (0, 0, 0):
        raise ValueError("DEGENERATE_INTERSECTION_TRIANGLE")
    axes = [na, nb] + [_cross(x, y) for x in ea for y in eb]
    axes += [_cross(na, edge) for edge in ea] + [_cross(nb, edge) for edge in eb]
    for axis in axes:
        if axis == (0, 0, 0):
            continue
        pa, pb = [_dot(p, axis) for p in a], [_dot(p, axis) for p in b]
        if max(pa) < min(pb) or max(pb) < min(pa):
            return False
    return True


def _same_strict_side(values):
    return all(v > 0 for v in values) or all(v < 0 for v in values)


def _inside_cone(point, first, second):
    def cross2(a, b):
        return a[0] * b[1] - a[1] * b[0]

    sign = cross2(first, second)
    return cross2(first, point) * sign >= 0 and cross2(point, second) * sign >= 0


def _vertex_overlap(a, b):
    na, nb = _cross(*a), _cross(*b)
    da = [_dot(p, nb) for p in a]
    db = [_dot(p, na) for p in b]
    if _same_strict_side(da) or _same_strict_side(db):
        return False
    if not any(da) and not any(db):
        drop = max(range(3), key=lambda i: abs(na[i]))

        def project(p):
            return tuple(p[i] for i in range(3) if i != drop)

        aa, bb = list(map(project, a)), list(map(project, b))
        return any(_inside_cone(p, *bb) for p in aa) or any(
            _inside_cone(p, *aa) for p in bb
        )
    qa = tuple(da[0] * a[1][i] - da[1] * a[0][i] for i in range(3))
    qb = tuple(db[0] * b[1][i] - db[1] * b[0][i] for i in range(3))
    return _dot(qa, qb) * (da[0] - da[1]) * (db[0] - db[1]) > 0


def shared_intersection_exact(first, second, first_ids, second_ids):
    """Intersection beyond the shared topological vertex/edge, no tolerance."""
    a, b = integer_triangles(first, second)
    ids_a, ids_b = list(map(int, first_ids)), list(map(int, second_ids))
    shared = sorted(set(ids_a) & set(ids_b))
    if not shared:
        raise ValueError("SHARED_VERTEX_REQUIRED")
    if _cross(_sub(a[1], a[0]), _sub(a[2], a[0])) == (0, 0, 0) or _cross(
        _sub(b[1], b[0]), _sub(b[2], b[0])
    ) == (0, 0, 0):
        raise ValueError("DEGENERATE_INTERSECTION_TRIANGLE")
    if len(shared) == 3:
        return True
    origin = a[ids_a.index(shared[0])]
    aa = [_sub(p, origin) for p, i in zip(a, ids_a) if i not in shared]
    bb = [_sub(p, origin) for p, i in zip(b, ids_b) if i not in shared]
    if len(shared) == 1:
        return _vertex_overlap(aa, bb)
    edge = _sub(a[ids_a.index(shared[1])], origin)
    if _dot(_cross(edge, aa[0]), bb[0]) != 0:
        return False
    return _dot(_cross(edge, aa[0]), _cross(edge, bb[0])) > 0
