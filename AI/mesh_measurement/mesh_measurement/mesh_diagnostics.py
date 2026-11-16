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


def mesh_error_counts(mesh, diagnostics):
    """MESH_ERROR details for the operator (S15P31D110-422). Diagnostics only.

    Counts describe the mesh BE judged (the selected original or repaired mesh).
    Self-intersections are not counted: the search stops at the first confirmed
    pair to stay fast, so only that pair and one point on it are reported.
    """
    faces = np.asarray(mesh.faces, dtype=np.int64)
    if not len(faces):
        boundary = np.empty((0, 2), dtype=np.int64)
        non_manifold_edges = 0
    else:
        edges = np.sort(faces[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2), axis=1)
        unique, counts = np.unique(edges, axis=0, return_counts=True)
        boundary = unique[counts == 1]
        non_manifold_edges = int(np.count_nonzero(counts > 2))
    found = diagnostics.get("hasSelfIntersection")
    pair = (diagnostics.get("selfIntersectionCheck") or {}).get("intersectionPair")
    pair = [int(i) for i in pair] if found is True and pair else None
    point = np.asarray(mesh.triangles[pair[0]]).mean(axis=0).tolist() if pair else None
    return {
        "boundaryEdgeCount": int(len(boundary)),
        "holeCount": _loop_count(boundary),
        "nonManifoldEdgeCount": non_manifold_edges,
        "nonManifoldVertexCount": _non_manifold_vertex_count(mesh),
        "selfIntersection": {True: "FOUND", False: "NONE"}.get(found, "NOT_CHECKED"),
        "selfIntersectionPair": pair,
        "selfIntersectionPointMm": point,
    }


def _loop_count(boundary):
    """Connected groups of open edges: one per hole outline."""
    if not len(boundary):
        return 0
    from scipy.sparse import coo_matrix  # inspection dependency, like Open3D
    from scipy.sparse.csgraph import connected_components

    nodes, inverse = np.unique(boundary, return_inverse=True)
    pairs = inverse.reshape(-1, 2)
    graph = coo_matrix(
        (np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(nodes),) * 2
    )
    return int(connected_components(graph, directed=False)[0])


def _non_manifold_vertex_count(mesh):
    backend = geometry_backend()
    native = backend.geometry.TriangleMesh(
        backend.utility.Vector3dVector(np.asarray(mesh.vertices)),
        backend.utility.Vector3iVector(np.asarray(mesh.faces, dtype=np.int32)),
    )
    return int(len(native.get_non_manifold_vertices()))
