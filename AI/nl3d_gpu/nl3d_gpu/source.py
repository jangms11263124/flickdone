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


def _degenerate_faces(vertices, faces):
    corners = vertices[faces]
    area = np.linalg.norm(
        np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1
    )
    return int(np.count_nonzero(area <= 0))


def _check_written(source, out_glb, expected, faces):
    """The GLB stores float32: the shape that came back must be the one we meant to write.

    Far from the origin float32 steps are coarse (0.0625 mm at 900 m), so a thin wall there shrank
    from 0.405 to 0.375 mm before centring (MR !151 review). Alchemy3D's own normalisation cannot
    give that back, so a write that moved vertices, merged them or flattened faces is refused.
    """
    written = trimesh.load(out_glb, force="mesh", process=False)
    vertices = np.asarray(written.vertices, dtype=np.float64)
    if vertices.shape != expected.shape or len(written.faces) != len(faces):
        raise _unreadable(source, "GLB로 바꾸며 꼭짓점·면 수가 달라졌습니다")
    error = float(np.abs(vertices - expected).max())
    tolerance = max(1e-4, 1e-6 * float(np.ptp(expected, axis=0).max()))
    merged = len(np.unique(vertices, axis=0)) < len(np.unique(expected, axis=0))
    flattened = _degenerate_faces(vertices, written.faces) > _degenerate_faces(
        expected, faces
    )
    if error > tolerance or merged or flattened:
        raise _unreadable(
            source,
            f"GLB로 바꾸며 형상이 달라졌습니다(최대 {error:.6f}mm, 합쳐짐 {merged}, 퇴화 {flattened})",
        )
    return error


def prepare_edit_source(source, out_glb, normalised_longest, unit="MM"):
    """Write the untextured +Y-up GLB Alchemy3D and Blender read. The source file is not touched.

    The mesh is centred on its bounding box first, so float32 keeps thin walls of a file placed far
    from the origin. Alchemy3D normalises the source into its own frame anyway, and the size (so
    mmPerUnit) does not depend on where the customer's file put it.
    """
    source, out_glb = Path(source), Path(out_glb)
    if out_glb.resolve() == source.resolve():
        raise ValueError("원본 파일을 덮어쓸 수 없습니다.")
    mesh = load_source(source, unit)
    offset = mesh.bounds.mean(axis=0)
    v = np.asarray(mesh.vertices) - offset
    y_up = np.column_stack([v[:, 0], v[:, 2], -v[:, 1]])
    trimesh.Trimesh(y_up, mesh.faces, process=False).export(out_glb)
    error = _check_written(source, out_glb, y_up, np.asarray(mesh.faces))
    longest = float(mesh.extents.max())
    return {
        "longestMm": round(longest, 4),
        "mmPerUnit": round(longest / normalised_longest, 6),
        "faces": int(len(mesh.faces)),
        "originOffsetMm": [round(float(x), 4) for x in offset],
        "glbMaxErrorMm": round(error, 7),
    }
