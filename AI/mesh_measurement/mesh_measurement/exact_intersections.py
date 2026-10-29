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


def triangles_intersect_exact(first, second):
    """Inclusive contact/overlap of two nondegenerate triangles, no epsilon."""
    ratios = _coordinate_ratios(first) + _coordinate_ratios(second)
    exponent = max(d.bit_length() - 1 for _, d in ratios)
    integers = [n << (exponent - (d.bit_length() - 1)) for n, d in ratios]
    points = [tuple(integers[k : k + 3]) for k in range(0, 18, 3)]
    origin = points[0]
    points = [_sub(p, origin) for p in points]
    a, b = points[:3], points[3:]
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
