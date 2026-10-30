"""Independent synthetic geometry for the unapproved opposing-normal hypothesis."""

import numpy as np
from scipy.spatial import Delaunay
import trimesh


def attached_tetrahedral_tip():
    """20x20x1mm body plus a regular tetrahedral tip, one watertight shell."""
    radius = 0.1
    xy = np.array(
        [
            [-10, -10],
            [10, -10],
            [10, 10],
            [-10, 10],
            [radius, 0],
            [-radius / 2, np.sqrt(3) * radius / 2],
            [-radius / 2, -np.sqrt(3) * radius / 2],
        ]
    )
    triangles = Delaunay(xy).simplices
    if not any(set(t) == {4, 5, 6} for t in triangles):
        raise ValueError("Synthetic base triangle missing")
    vertices = np.vstack(
        (
            np.column_stack((xy[:4], np.zeros(4))),
            np.column_stack((xy, np.ones(7))),
            [0, 0, 1 + np.sqrt(2) * radius],
        )
    )
    faces = [[0, 2, 1], [0, 3, 2]]
    for first in range(4):
        second = (first + 1) % 4
        faces.extend(([first, second, second + 4], [first, second + 4, first + 4]))
    faces.extend((t + 4).tolist() for t in triangles if set(t) != {4, 5, 6})
    faces.extend(([8 + i, 8 + (i + 1) % 3, 11] for i in range(3)))
    mesh = trimesh.Trimesh(vertices, faces, process=False)
    mesh.fix_normals()
    return mesh
