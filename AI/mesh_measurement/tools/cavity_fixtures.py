"""Known solid, sealed, vented and ambiguous shell references for 111 tests."""

import trimesh


def closed_box(inner_extent=2, inner_outward=False):
    outer = trimesh.creation.box(extents=[6, 6, 6])
    inner = trimesh.creation.box(extents=[inner_extent] * 3)
    if not inner_outward:
        inner.invert()
    return trimesh.util.concatenate((outer, inner))


def cup():
    return trimesh.creation.revolve(
        [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [0, 1]], sections=48
    )


def vented_housing(drain_diameter=0.2):
    radius = drain_diameter / 2
    return trimesh.creation.revolve(
        [
            [0, 0],
            [3, 0],
            [3, 3],
            [radius, 3],
            [radius, 2.5],
            [2, 2.5],
            [2, 0.5],
            [0, 0.5],
        ],
        sections=48,
    )


def two_cavities():
    parts = [trimesh.creation.box(extents=[8, 8, 8])]
    for x in (-1.5, 1.5):
        inner = trimesh.creation.box(extents=[1, 1, 1])
        inner.apply_translation([x, 0, 0])
        inner.invert()
        parts.append(inner)
    return trimesh.util.concatenate(parts)


def island_in_cavity():
    return trimesh.util.concatenate(
        (closed_box(inner_extent=4), trimesh.creation.box())
    )
