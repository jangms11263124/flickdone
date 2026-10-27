"""Actual topology/intersection checks. No removal of non-manifold edges."""

from functools import lru_cache

import numpy as np

from .measurement import MeasurementError, _has_multiple_shells


@lru_cache(maxsize=1)
def geometry_backend():
    try:
        import open3d
    except (ImportError, OSError) as exc:
        raise MeasurementError("DIAGNOSTICS_UNAVAILABLE") from exc
    return open3d


def diagnose_mesh(mesh):
    backend = geometry_backend()
    native = backend.geometry.TriangleMesh(
        backend.utility.Vector3dVector(np.asarray(mesh.vertices)),
        backend.utility.Vector3iVector(np.asarray(mesh.faces, dtype=np.int32)),
    )
    area = np.asarray(mesh.area_faces)
    if not np.isfinite(area).all():
        raise MeasurementError("NON_FINITE_GEOMETRY")
    duplicates = len(mesh.faces) - len(np.unique(np.sort(mesh.faces, axis=1), axis=0))
    edge = bool(native.is_edge_manifold(allow_boundary_edges=True))
    vertex = bool(native.is_vertex_manifold())
    return {
        "isWatertight": bool(mesh.is_watertight),
        "isManifold": edge and vertex,
        "hasSelfIntersection": bool(native.is_self_intersecting()),
        "isEdgeManifold": edge,
        "isVertexManifold": vertex,
        "isWindingConsistent": bool(mesh.is_winding_consistent),
        "degenerateFaceCount": int(np.count_nonzero(area <= 0)),
        "duplicateFaceCount": int(duplicates),
        "hasMultipleShells": bool(_has_multiple_shells(mesh.faces, len(mesh.vertices))),
        "signedVolumeMm3": float(mesh.volume),
    }


def mesh_problem_codes(diagnostics):
    checks = (
        (not diagnostics["isWatertight"], "OPEN_MESH"),
        (not diagnostics["isManifold"], "NON_MANIFOLD"),
        (diagnostics["hasSelfIntersection"], "SELF_INTERSECTION"),
        (not diagnostics["isWindingConsistent"], "INCONSISTENT_WINDING"),
        (diagnostics["degenerateFaceCount"] > 0, "DEGENERATE_FACES"),
        (diagnostics["duplicateFaceCount"] > 0, "DUPLICATE_FACES"),
        (
            not diagnostics["hasMultipleShells"]
            and diagnostics["signedVolumeMm3"] <= 0,
            "NON_POSITIVE_VOLUME",
        ),
    )
    return [code for condition, code in checks if condition]
