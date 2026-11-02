"""Exact stepped extrusions; no CAD boolean engine or labels used by detector."""

import numpy as np
import trimesh


def attached_rectangle(width=0.2, length=2.0, height=1.5):
    outer = np.array([[-3, -3], [3, -3], [3, 3], [-3, 3]], dtype=float)
    inner = np.array(
        [
            [-width / 2, -length / 2],
            [width / 2, -length / 2],
            [width / 2, length / 2],
            [-width / 2, length / 2],
        ]
    )
    vertices = np.vstack(
        [
            np.column_stack((outer, np.zeros(4))),
            np.column_stack((outer, np.ones(4))),
            np.column_stack((inner, np.ones(4))),
            np.column_stack((inner, np.full(4, 1 + height))),
        ]
    )
    faces = [[0, 2, 1], [0, 3, 2], [12, 13, 14], [12, 14, 15]]
    for i in range(4):
        j = (i + 1) % 4
        faces.extend([[i, j, j + 4], [i, j + 4, i + 4]])
        faces.extend([[i + 4, j + 4, j + 8], [i + 4, j + 8, i + 8]])
        faces.extend([[i + 8, j + 8, j + 12], [i + 8, j + 12, i + 12]])
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.fix_normals()
    return mesh
