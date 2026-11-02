"""Open3D first-hit lookup with original float64 triangle-distance refinement."""

import numpy as np

from .mesh_diagnostics import geometry_backend
from .wall_settings import WallMeasurementError
from .wall_hit_evidence import recover_hit_evidence


class WallRayScene:
    """One immutable-mesh BVH reused by bounded local batches, not global state."""

    def __init__(self, mesh, settings):
        self.mesh = mesh
        self.max_numeric_error_mm = settings.max_numeric_error_mm
        self.backend, self.scene, self.center, self.scale, self.numeric_error = (
            _prepare_scene(mesh, settings)
        )


def _prepare_scene(mesh, settings):
    backend = geometry_backend()
    center = mesh.bounds.mean(axis=0)
    scale = float(np.max(mesh.extents))
    numeric_error = 16 * np.finfo(np.float32).eps * scale
    if (
        not np.isfinite(scale)
        or scale <= 0
        or numeric_error > settings.max_numeric_error_mm
    ):
        raise WallMeasurementError("NUMERIC_RANGE_UNSUPPORTED")
    vertices = ((mesh.vertices - center) / scale).astype(np.float32)
    _check_float32_faces(vertices, mesh.faces)
    scene = backend.t.geometry.RaycastingScene(nthreads=1)
    scene.add_triangles(
        backend.core.Tensor(vertices),
        backend.core.Tensor(np.asarray(mesh.faces, dtype=np.uint32)),
    )
    return backend, scene, center, scale, numeric_error


def ray_thickness(
    mesh,
    points,
    normals,
    source_ids,
    settings,
    *,
    evidence_out=None,
    ray_scene=None,
    defer_refinement_check=False,
):
    """defer_refinement_check: the local probe decides which mismatches matter.

    Grazing rays (hit nearly parallel to the hit face) amplify float32 error far
    beyond numeric_error, yet such hits are never opposing walls. The local path
    receives the per-probe mismatch mask and fails only for accepted probes; every
    other caller keeps the all-probe check (S15P31D110-211).
    """
    if defer_refinement_check and evidence_out is None:
        raise WallMeasurementError("WALL_REFINEMENT_EVIDENCE_REQUIRED")
    if evidence_out is not None:
        evidence_out.clear()
    prepared = WallRayScene(mesh, settings) if ray_scene is None else ray_scene
    if (
        prepared.mesh is not mesh
        or prepared.max_numeric_error_mm != settings.max_numeric_error_mm
    ):
        raise WallMeasurementError("WALL_SCENE_CONTEXT_MISMATCH")
    backend, scene = prepared.backend, prepared.scene
    scale, center, numeric_error = (
        prepared.scale,
        prepared.center,
        prepared.numeric_error,
    )
    unit_points = (points - center) / scale
    directions = -normals
    offset = 8 * np.finfo(np.float32).eps
    origins = (unit_points + offset * directions).astype(np.float32)
    inside = scene.compute_occupancy(
        backend.core.Tensor(origins), nthreads=1, nsamples=3
    ).numpy()
    if not np.all(inside == 1):
        raise WallMeasurementError("RAY_ORIGINS_NOT_INSIDE")
    rays = np.column_stack((origins, directions.astype(np.float32)))
    hits = scene.cast_rays(backend.core.Tensor(rays), nthreads=1)
    hit_ids = hits["primitive_ids"].numpy().astype(np.int64)
    distances = hits["t_hit"].numpy().astype(np.float64)
    _check_hits(distances, hit_ids, source_ids, len(mesh.faces))
    values = _refine_hits(mesh, points, directions, hit_ids)
    approximate = (distances + offset) * scale
    mismatch = np.abs(values - approximate) > numeric_error
    if not defer_refinement_check and np.any(mismatch):
        raise WallMeasurementError("RAY_REFINEMENT_MISMATCH")
    if np.any(values <= 8 * offset * scale):
        raise WallMeasurementError("WALL_BELOW_NUMERIC_RESOLUTION")
    if evidence_out is not None:
        evidence_out.update(
            recover_hit_evidence(
                mesh,
                points,
                directions,
                source_ids,
                hit_ids,
                values,
                _candidate_distances,
            )
        )
        if defer_refinement_check:
            evidence_out["refinementMismatch"] = mismatch
    return values, numeric_error


def _check_float32_faces(vertices, faces):
    triangles = vertices[faces].astype(np.float64)
    cross = np.cross(
        triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]
    )
    if np.any(np.linalg.norm(cross, axis=1) == 0):
        raise WallMeasurementError("FLOAT32_GEOMETRY_COLLAPSE")


def _check_hits(distances, hit_ids, source_ids, face_count):
    if not np.isfinite(distances).all() or np.any(distances <= 0):
        raise WallMeasurementError("INCOMPLETE_RAY_COVERAGE")
    if (
        np.any(hit_ids < 0)
        or np.any(hit_ids >= face_count)
        or np.any(hit_ids == source_ids)
    ):
        raise WallMeasurementError("INVALID_RAY_HIT")


def _refine_hits(mesh, points, directions, hit_ids):
    distances, valid = _candidate_distances(mesh, points, directions, hit_ids)
    for index in np.flatnonzero(~valid):
        # Float32 BVH can choose the triangle across a shared edge. Test its
        # vertex-neighbor faces in float64 rather than relaxing containment.
        neighbors = np.unique(mesh.vertex_faces[mesh.faces[hit_ids[index]]])
        neighbors = neighbors[neighbors >= 0]
        repeated_points = np.repeat(points[index : index + 1], len(neighbors), axis=0)
        repeated_directions = np.repeat(
            directions[index : index + 1], len(neighbors), axis=0
        )
        options, accepted = _candidate_distances(
            mesh, repeated_points, repeated_directions, neighbors
        )
        if not np.any(accepted):
            raise WallMeasurementError("RAY_REFINEMENT_OUTSIDE_TRIANGLE")
        distances[index] = options[accepted].min()
    return distances


def _candidate_distances(mesh, points, directions, hit_ids):
    triangles = mesh.triangles[hit_ids]
    normals = mesh.face_normals[hit_ids]
    denominator = np.einsum("ij,ij->i", directions, normals)
    numerator = np.einsum("ij,ij->i", triangles[:, 0] - points, normals)
    distances = np.divide(
        numerator,
        denominator,
        out=np.full(len(points), np.inf),
        where=denominator > 1e-8,
    )
    valid = np.isfinite(distances) & (distances > 0)
    intersections = points + np.where(valid, distances, 0)[:, None] * directions
    return distances, valid & _inside_triangles(triangles, intersections)


def _inside_triangles(triangles, points):
    edges0 = triangles[:, 1] - triangles[:, 0]
    edges1 = triangles[:, 2] - triangles[:, 0]
    delta = points - triangles[:, 0]
    dot00 = np.einsum("ij,ij->i", edges0, edges0)
    dot01 = np.einsum("ij,ij->i", edges0, edges1)
    dot11 = np.einsum("ij,ij->i", edges1, edges1)
    dot20 = np.einsum("ij,ij->i", delta, edges0)
    dot21 = np.einsum("ij,ij->i", delta, edges1)
    divisor = dot00 * dot11 - dot01**2
    if np.any(divisor <= 0):
        raise WallMeasurementError("ILL_CONDITIONED_HIT_TRIANGLE")
    v = (dot11 * dot20 - dot01 * dot21) / divisor
    w = (dot00 * dot21 - dot01 * dot20) / divisor
    return (v >= -1e-9) & (w >= -1e-9) & (v + w <= 1 + 1e-9)
