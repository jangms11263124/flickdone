"""Actual topology/intersection checks. No removal of non-manifold edges."""

from functools import lru_cache

import numpy as np

from .measurement import MeasurementError, _has_multiple_shells
from .inspection_settings import InspectionSettings
from .spatial_intersections import check_spatial_intersection


@lru_cache(maxsize=1)
def geometry_backend():
    try:
        import open3d
    except (ImportError, OSError) as exc:
        raise MeasurementError("DIAGNOSTICS_UNAVAILABLE") from exc
    return open3d


def diagnose_mesh(mesh, settings=InspectionSettings()):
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
    intersection, check = _intersection_check(native, len(mesh.faces), settings)
    return {
        "isWatertight": bool(mesh.is_watertight),
        "isManifold": edge and vertex,
        "hasSelfIntersection": intersection,
        "selfIntersectionCheck": check,
        "isEdgeManifold": edge,
        "isVertexManifold": vertex,
        "isWindingConsistent": bool(mesh.is_winding_consistent),
        "degenerateFaceCount": int(np.count_nonzero(area <= 0)),
        "duplicateFaceCount": int(duplicates),
        "hasMultipleShells": bool(_has_multiple_shells(mesh.faces, len(mesh.vertices))),
        "signedVolumeMm3": float(mesh.volume),
    }


def _intersection_check(native, triangle_count, settings):
    limit = settings.self_intersection_max_triangles
    if settings.self_intersection_backend == "native":
        limit = min(limit, 20_000)
    check = {
        "state": "NOT_RUN",
        "reasonCode": "TRIANGLE_LIMIT_EXCEEDED",
        "triangleCount": triangle_count,
        "triangleLimit": limit,
    }
    if triangle_count > limit:
        return None, check
    if settings.self_intersection_backend == "spatial":
        return check_spatial_intersection(
            np.asarray(native.vertices),
            np.asarray(native.triangles),
            geometry_backend(),
            settings,
        )
    try:
        result = bool(native.is_self_intersecting())
    except (ValueError, IndexError, RuntimeError) as exc:
        raise MeasurementError("SELF_INTERSECTION_CHECK_FAILED") from exc
    check.update(state="MEASURED", reasonCode=None)
    return result, check


def mesh_problem_codes(diagnostics):
    checks = (
        (not diagnostics["isWatertight"], "OPEN_MESH"),
        (not diagnostics["isManifold"], "NON_MANIFOLD"),
        (diagnostics["hasSelfIntersection"] is True, "SELF_INTERSECTION"),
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
