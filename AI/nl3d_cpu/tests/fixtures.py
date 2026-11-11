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


def shell_pyramid(size=40.0, height=22.0, wall=1.2, rim_tilt_mm=0.0, ragged_mm=0.0):
    """A thin-walled square pyramid with no bottom face, like TRELLIS.2 output whose underside
    the picture never showed (bundle 41, Dev QA 11/10): outer sides, inner sides offset by
    `wall`, and a rim joining them at the bottom. `rim_tilt_mm` lifts one side of the rim,
    `ragged_mm` lifts every other rim corner (an uneven real rim)."""
    half = size / 2
    inner_half = half - wall * 1.5
    base = np.array([[-half, -half], [half, -half], [half, half], [-half, half]])
    inner = base * (inner_half / half)
    lift = np.array([0.0, rim_tilt_mm, rim_tilt_mm, 0.0]) + np.array(
        [0, ragged_mm, 0, ragged_mm]
    )
    v = [[0, 0, height]]
    v += [[x, y, z] for (x, y), z in zip(base, lift)]
    v += [[0, 0, height - wall * 1.8]]
    v += [[x, y, z] for (x, y), z in zip(inner, lift)]
    f = []
    for i in range(4):
        j = (i + 1) % 4
        f += [
            [0, 1 + i, 1 + j],
            [5, 6 + j, 6 + i],
            [1 + i, 6 + i, 6 + j],
            [1 + i, 6 + j, 1 + j],
        ]
    return trimesh.Trimesh(np.array(v, float), np.array(f), process=True)


def plate_under(mesh, side=34.0, thick=1.5, gap=2.0):
    """A separate plate under `mesh` (the pedestal FLUX drew, built apart by TRELLIS)."""
    plate = box(side, side, thick)
    plate.apply_translation((0, 0, mesh.bounds[0][2] - gap - thick / 2))
    return trimesh.util.concatenate([mesh, plate])


def cup(radius=12.0, height=20.0, wall=1.5):
    """A cup open at the top (a mug body): its hollow is wanted and reached from above."""
    outer = trimesh.creation.cylinder(radius=radius, height=height, sections=48)
    inner = trimesh.creation.cylinder(radius=radius - wall, height=height, sections=48)
    inner.apply_translation((0, 0, wall))
    return trimesh.boolean.difference([outer, inner], engine="manifold")


def box_with_foot_recess(depth=1.5):
    """A block with a shallow recess under it (a mug foot): small, so it stays."""
    body = box(30, 30, 12)
    recess = box(20, 20, depth * 2)
    recess.apply_translation((0, 0, -6))
    return trimesh.boolean.difference([body, recess], engine="manifold")


def open_side_box(size=30.0, wall=1.2):
    """A thin-walled box without its +X side (bundle 42 P1_103: a cube TRELLIS left open)."""
    outer = box(size, size, size)
    inner = box(size, size - 2 * wall, size - 2 * wall)
    inner.apply_translation((wall, 0, 0))
    return trimesh.boolean.difference([outer, inner], engine="manifold")


def tube(radius=12.0, height=20.0, wall=1.2):
    """A thin-walled tube open at both ends (a lampshade or pipe body)."""
    outer = trimesh.creation.cylinder(radius=radius, height=height, sections=48)
    inner = trimesh.creation.cylinder(
        radius=radius - wall, height=height + 2, sections=48
    )
    return trimesh.boolean.difference([outer, inner], engine="manifold")


def closed_bell(radius=14.0, height=24.0):
    """A bell with its mouth closed by a flat bottom (bundle 42 B_101)."""
    return trimesh.creation.cone(radius=radius, height=height, sections=48)
