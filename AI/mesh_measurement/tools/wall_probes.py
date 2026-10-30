"""Independent analytic fixtures for 108 tests; never imported by runtime measurement."""

import numpy as np
import trimesh


def stepped_slab(thin_width, thin=0.3, thick=1.0, width=20.0, depth=20.0):
    """Closed extrusion with a thin left region and a thick right region."""
    section = np.array(
        [
            [0, 0],
            [width, 0],
            [width, thick],
            [thin_width, thick],
            [thin_width, thin],
            [0, thin],
        ],
        dtype=np.float64,
    )
    vertices = np.array(
        [[x, y, z] for y in (-depth / 2, depth / 2) for x, z in section]
    )
    # Explicit non-overlapping triangulation of the concave cross-section.
    caps = np.array([[0, 1, 4], [0, 4, 5], [1, 2, 4], [2, 3, 4]])
    sides = []
    for first in range(6):
        second = (first + 1) % 6
        sides.extend(([first, second + 6, second], [first, first + 6, second + 6]))
    faces = np.vstack((caps, caps[:, ::-1] + 6, sides))
    return trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
