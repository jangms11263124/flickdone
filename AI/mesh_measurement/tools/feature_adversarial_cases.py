"""Independent synthetic gear, curved-root and compound geometry references."""

import numpy as np
import trimesh


def star_gear(teeth=12):
    count = teeth * 4
    angles = np.arange(count) * (2 * np.pi / count)
    radius = np.where(np.arange(count) % 4 < 2, 1.5, 1.2)
    polygon = np.column_stack((radius * np.cos(angles), radius * np.sin(angles)))
    vertices = np.vstack(
        (
            np.column_stack((polygon, np.zeros(count))),
            np.column_stack((polygon, np.full(count, 0.5))),
            [[0, 0, 0], [0, 0, 0.5]],
        )
    )
    faces = []
    for i in range(count):
        j = (i + 1) % count
        faces.extend(
            [
                [2 * count, j, i],
                [2 * count + 1, i + count, j + count],
                [i, j, j + count],
                [i, j + count, i + count],
            ]
        )
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.fix_normals()
    return mesh


def curved_boss(kind):
    if kind == "dome":
        angle = np.linspace(0, np.pi / 2, 17)
        cap = np.column_stack((0.2 * np.cos(angle), 1 + 0.2 * np.sin(angle)))
        cap[-1, 0] = 0
    elif kind == "filleted":
        # A straight pin ends in a curved wider root: no planar root approval.
        angle = np.linspace(0, np.pi / 2, 9)
        cap = np.vstack(
            (
                np.column_stack(
                    (0.4 - 0.2 * np.sin(angle), 1 + 0.2 * (1 - np.cos(angle)))
                ),
                [[0.2, 2], [0, 2]],
            )
        )
    elif kind == "cone":
        cap = np.array([[0.2, 1], [0, 2]])
    else:
        raise ValueError("Unknown curved boss")
    outline = np.vstack(([[0, 0], [3, 0], [3, 1]], cap))
    return trimesh.creation.revolve(outline, sections=48)


def _quad(vertices, faces, points, reverse=False):
    start = len(vertices)
    vertices.extend(points)
    order = [0, 3, 2, 1] if reverse else [0, 1, 2, 3]
    faces.extend(
        [
            [start + order[0], start + order[1], start + order[2]],
            [start + order[0], start + order[2], start + order[3]],
        ]
    )


def _neighbor_height(heights, ni, nj):
    """격자 밖 이웃은 바닥(0) 높이로 본다."""
    if 0 <= ni < heights.shape[0] and 0 <= nj < heights.shape[1]:
        return heights[ni, nj]
    return 0


def _add_cell(vertices, faces, xs, ys, heights, i, j):
    """한 격자 칸의 윗면·아랫면과 더 낮은 이웃 쪽 옆면을 추가한다."""
    x0, x1, y0, y1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
    height = heights[i, j]
    _quad(
        vertices,
        faces,
        [[x0, y0, height], [x1, y0, height], [x1, y1, height], [x0, y1, height]],
    )
    _quad(vertices, faces, [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]], True)
    neighbors = (
        (i, j - 1, (x0, y0), (x1, y0)),
        (i + 1, j, (x1, y0), (x1, y1)),
        (i, j + 1, (x1, y1), (x0, y1)),
        (i - 1, j, (x0, y1), (x0, y0)),
    )
    for ni, nj, a, b in neighbors:
        low = _neighbor_height(heights, ni, nj)
        if low < height:
            _quad(vertices, faces, [[*a, low], [*b, low], [*b, height], [*a, height]])


def compound_prisms(taper_right=False):
    """Connected body: left 0.6mm prism, right 0.1mm prism or tapered tip."""
    xs = [-3, -1.3, -0.7, 0.95, 1.05, 3]
    ys = [-3, -1, 1, 3]
    heights = np.ones((len(xs) - 1, len(ys) - 1))
    heights[1, 1] = heights[3, 1] = 2.5
    vertices, faces = [], []
    for i in range(len(xs) - 1):
        for j in range(len(ys) - 1):
            _add_cell(vertices, faces, xs, ys, heights, i, j)
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.merge_vertices(digits_vertex=12)
    if taper_right:
        mask = (mesh.vertices[:, 2] > 1.1) & (mesh.vertices[:, 0] > 0)
        mesh.vertices[mask, 0] = 1 + (mesh.vertices[mask, 0] - 1) * 0.3
        mesh.vertices[mask, 1] *= 0.3
    mesh.fix_normals()
    return mesh
