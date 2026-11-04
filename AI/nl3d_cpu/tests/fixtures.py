"""Small synthetic meshes for fast tests (coarse grids; real settings run in the stage)."""

import numpy as np
import trimesh

from nl3d_cpu.printable import PrintableSettings

FAST = PrintableSettings(voxels_per_longest=64, min_voxel_mm=0.08, target_faces=60_000)


def box(x=20.0, y=20.0, z=10.0):
    return trimesh.creation.box(extents=(x, y, z))


def open_box(x=20.0, y=20.0, z=10.0):
    """A box with one side missing, like a generator seam or a broken upload."""
    mesh = box(x, y, z)
    keep = np.ones(len(mesh.faces), bool)
    keep[np.argmax(mesh.face_normals[:, 0] > 0.9)] = False
    mesh.update_faces(keep)
    return mesh


def box_with_fin(fin_mm=0.3):
    """A block with a thin fin on top: the case the second wall pass exists for."""
    body = box(20, 20, 6)
    fin = trimesh.creation.box(extents=(14, fin_mm, 6))
    fin.apply_translation((0, 0, 6))
    return trimesh.util.concatenate([body, fin])


def hollow_box():
    """A closed box with a sealed void inside (enclosed cavity)."""
    outer = box(20, 20, 20)
    inner = box(10, 10, 10)
    inner.invert()
    return trimesh.util.concatenate([outer, inner])


def to_gltf_y_up(mesh, path):
    """Write `mesh` (+Z up) the way the GPU worker writes baked.glb (+Y up)."""
    v = np.asarray(mesh.vertices)
    view = trimesh.Trimesh(
        np.column_stack([v[:, 0], v[:, 2], -v[:, 1]]), mesh.faces, process=False
    )
    view.export(path, file_type="glb")
    return path
