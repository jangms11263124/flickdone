"""SHAPE_EDIT source: the customer's STL·OBJ (or an earlier result.stl) -> the GLB Alchemy3D edits.

Alchemy3D reads a glTF (+Y up) and scales it so its longest side is `normalised_longest`; its
output stays in that unit. The worker reports mmPerUnit = source longest side (mm) / that value
so the CPU stage can bring the result back to millimetres (contract 6.1 `complete`). Same
conversion as bundle 23 (write_view_glb) and 26 (mm_per_unit), which edited six such sources.
"""

from pathlib import Path

import numpy as np
import trimesh

from .failures import GpuFailure

UNIT_MM = {"MM": 1.0, "INCH": 25.4}


def _unreadable(source, reason):
    return GpuFailure(
        "SOURCE_UNREADABLE", f"원본을 읽지 못했습니다({Path(source).name}): {reason}"
    )


def load_source(source, unit="MM"):
    """The source as a mesh in millimetres (+Z up, as uploads are measured)."""
    if unit not in UNIT_MM:
        raise ValueError(unit)
    try:
        mesh = trimesh.load(source, force="mesh")
    except Exception as error:  # trimesh raises many types for a damaged file
        raise _unreadable(source, f"{type(error).__name__}: {error}") from error
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) == 0:
        raise _unreadable(source, "면이 없습니다")
    if not np.all(np.isfinite(mesh.vertices)):
        raise _unreadable(source, "좌표에 NaN·무한대가 있습니다")
    mesh = mesh.copy()
    mesh.apply_scale(UNIT_MM[unit])
    if float(mesh.extents.max()) <= 0:
        raise _unreadable(source, "크기가 0입니다")
    return mesh


def prepare_edit_source(source, out_glb, normalised_longest, unit="MM"):
    """Write the untextured +Y-up GLB Alchemy3D and Blender read. The source file is not touched."""
    source, out_glb = Path(source), Path(out_glb)
    if out_glb.resolve() == source.resolve():
        raise ValueError("원본 파일을 덮어쓸 수 없습니다.")
    mesh = load_source(source, unit)
    v = np.asarray(mesh.vertices)
    trimesh.Trimesh(
        np.column_stack([v[:, 0], v[:, 2], -v[:, 1]]), mesh.faces, process=False
    ).export(out_glb)
    longest = float(mesh.extents.max())
    return {
        "longestMm": round(longest, 4),
        "mmPerUnit": round(longest / normalised_longest, 6),
        "faces": int(len(mesh.faces)),
    }
