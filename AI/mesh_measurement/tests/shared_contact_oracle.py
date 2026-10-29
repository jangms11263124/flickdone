"""Test-only Fraction polygon clipping / plane sections, not production cones."""

from fractions import Fraction as F


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def section(triangle, normal, origin):
    heights = [dot(sub(p, origin), normal) for p in triangle]
    points = [p for p, h in zip(triangle, heights) if h == 0]
    for i in range(3):
        j = (i + 1) % 3
        if heights[i] * heights[j] < 0:
            ratio = heights[i] / (heights[i] - heights[j])
            points.append(
                tuple(x + ratio * (y - x) for x, y in zip(triangle[i], triangle[j]))
            )
    return points


def orient(a, b, p):
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])


def clip(polygon, a, b, sign):
    output = []
    for i, start in enumerate(polygon):
        end = polygon[(i + 1) % len(polygon)]
        hs, he = orient(a, b, start) * sign, orient(a, b, end) * sign
        if hs >= 0:
            output.append(start)
        if hs * he < 0:
            ratio = hs / (hs - he)
            output.append(tuple(x + ratio * (y - x) for x, y in zip(start, end)))
    return output


def oracle(first, second, ids_a, ids_b):
    a, b = (
        [tuple(F(float(v)) for v in p) for p in first],
        [tuple(F(float(v)) for v in p) for p in second],
    )
    na, nb = (
        cross(sub(a[1], a[0]), sub(a[2], a[0])),
        cross(sub(b[1], b[0]), sub(b[2], b[0])),
    )
    shared = [a[i] for i, v in enumerate(ids_a) if v in ids_b]
    axis = cross(na, nb)
    if any(axis):
        aa, bb = section(a, nb, b[0]), section(b, na, a[0])
        if not aa or not bb:
            return False
        dimension = max(range(3), key=lambda i: abs(axis[i]))
        low = max(min(p[dimension] for p in aa), min(p[dimension] for p in bb))
        high = min(max(p[dimension] for p in aa), max(p[dimension] for p in bb))
        return low <= high and (
            low < min(p[dimension] for p in shared)
            or high > max(p[dimension] for p in shared)
        )
    drop = max(range(3), key=lambda i: abs(na[i]))

    def project(p):
        return tuple(v for i, v in enumerate(p) if i != drop)

    polygon = list(map(project, a))
    bb = list(map(project, b))
    sign = orient(*bb)
    for i in range(3):
        polygon = clip(polygon, bb[i], bb[(i + 1) % 3], sign)
        if not polygon:
            return False
    allowed = list(map(project, shared))
    if len(shared) == 1:
        return any(p != allowed[0] for p in polygon)
    if len(shared) == 3:
        return True

    def on_edge(p):
        return orient(*allowed, p) == 0 and all(
            min(x, y) <= v <= max(x, y) for x, y, v in zip(*allowed, p)
        )

    return any(not on_edge(p) for p in polygon)
