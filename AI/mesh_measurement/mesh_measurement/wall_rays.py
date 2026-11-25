"""Open3D first-hit lookup with original float64 triangle-distance refinement."""

import numpy as np

from .mesh_diagnostics import geometry_backend
from .wall_settings import WallMeasurementError
from .wall_hit_evidence import recover_hit_evidence
from .vertex_faces import vertex_face_neighbors

ROW_DOT = "ij,ij->i"  # 행마다 내적 (np.einsum)


class HitFaceArrays:
    """`mesh.triangles` and `mesh.face_normals` read once as plain numpy arrays.

    Every read of a trimesh cached property hashes the whole mesh to check its
    cache. `_candidate_distances` runs once per probe whose float32 face is not
    confirmed, so reading the properties there grew with such probes x faces: a
    65 degree frustum at 0.25 mm edges (123,000 faces) spent almost all of its
    94 s local wall time in that check, and about 5 s after reading them once.
    The values are the same; only where they are read from changes (the same fix
    as feature_caps._MeshArrays, S15P31D110-240).

    Kept apart from `_MeshArrays`: the cap helpers need vertices and faces, these
    helpers need triangles. These are read-only views of trimesh's cached arrays
    rather than copies (a 2,000,000-face mesh would copy about 190 MB), so a write
    raises instead of silently changing the mesh's cache.
    """

    __slots__ = ("triangles", "face_normals")

    def __init__(self, mesh):
        self.triangles = _read_only(mesh.triangles)
        self.face_normals = _read_only(mesh.face_normals)


def _read_only(values):
    view = np.asarray(values).view()  # a new view, so the cache's own flag stays as is
    view.flags.writeable = False
    return view


class WallRayScene:
    """One immutable-mesh BVH reused by bounded local batches, not global state."""

    def __init__(self, mesh, settings):
        self.mesh = mesh
        self.max_numeric_error_mm = settings.max_numeric_error_mm
        self.backend, self.scene, self.center, self.scale, self.numeric_error = (
            _prepare_scene(mesh, settings)
        )
        self.edge_tolerance_mm = edge_tolerance_mm(mesh)  # once per mesh, not per batch
        self.face_arrays = HitFaceArrays(mesh)  # once per mesh, not per probe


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


def _prepared_scene(mesh, settings, ray_scene, evidence_out, defer_refinement_check):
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
    return prepared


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
    defer_resolution_check=False,
):
    """defer_refinement_check: the local probe decides which mismatches matter.

    Grazing rays (hit nearly parallel to the hit face) amplify float32 error far
    beyond numeric_error, yet such hits are never opposing walls. The local path
    receives the per-probe mismatch mask and fails only for accepted probes; every
    other caller keeps the all-probe check (S15P31D110-211).
    """
    prepared = _prepared_scene(
        mesh, settings, ray_scene, evidence_out, defer_refinement_check
    )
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
    approximate = (distances + offset) * scale
    tolerance = prepared.edge_tolerance_mm
    face_arrays = prepared.face_arrays
    values, unresolved = _refine_hits(
        mesh, points, directions, hit_ids, tolerance, face_arrays=face_arrays
    )
    if np.any(unresolved) and not defer_refinement_check:
        raise WallMeasurementError("RAY_REFINEMENT_OUTSIDE_TRIANGLE")
    # Deferred: an unresolved probe keeps the float32 value; the local path fails
    # only when that probe would be accepted (S15P31D110-215).
    values = np.where(unresolved, approximate, values)
    mismatch = ~unresolved & (np.abs(values - approximate) > numeric_error)
    if not defer_refinement_check and np.any(mismatch):
        raise WallMeasurementError("RAY_REFINEMENT_MISMATCH")
    below_resolution = values <= 8 * offset * scale
    # defer_resolution_check: P01이 마주 보는 면에 맞은 표본만 따질 때 (S15P31D110-436)
    if np.any(below_resolution) and not defer_resolution_check:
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
                edge_tolerance_mm=tolerance,
                unresolved=unresolved,
                face_arrays=face_arrays,
            )
        )
        if defer_refinement_check:
            evidence_out["refinementMismatch"] = mismatch
            evidence_out["refinementUnresolved"] = unresolved
        if defer_resolution_check:
            evidence_out["belowNumericResolution"] = below_resolution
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


# Half the 0.001 mm reported resolution (the same bound as the 112 STL output check)
EDGE_TOLERANCE_MAX_MM = 0.0005


def edge_tolerance_mm(mesh):
    """How far outside a triangle a float64 hit may land and still be that face.

    Input coordinates are float32 (binary STL), so two walls meant to line up can
    be one float32 step apart. A ray from a probe near a corner can then pass that
    far outside the opposite triangle's boundary edge with no face beyond it
    (Thingi10K: 3e-7 to 6e-7 mm at |x| <= 20 mm). Two float32 steps at the mesh's
    largest coordinate cover that.

    The step grows with the distance from the origin, not with the model: at
    |x| >= 4096 mm two steps exceed EDGE_TOLERANCE_MAX_MM (0.125 mm at 900,000 mm).
    Such a file cannot resolve gaps that small, so no tolerance is given (0.0) and
    those hits stay unresolved and fail closed, as in wall-0.4.2.
    """
    largest = float(np.abs(np.asarray(mesh.vertices)).max())
    tolerance = 2 * float(np.spacing(np.float32(largest)))
    return tolerance if tolerance <= EDGE_TOLERANCE_MAX_MM else 0.0


def _refine_hits(
    mesh, points, directions, hit_ids, edge_tolerance=0.0, *, face_arrays=None
):
    """Float64 distance per probe and a mask of probes no candidate face explains.

    Strict containment first (the float32 face, then its vertex neighbors, since
    the BVH can choose the triangle across a shared edge); only then the same faces
    with the edge tolerance, so every value that resolved before stays the same.
    face_arrays: WallRayScene.face_arrays of this mesh; read here when omitted.
    """
    arrays = HitFaceArrays(mesh) if face_arrays is None else face_arrays
    distances, valid = _candidate_distances(arrays, points, directions, hit_ids)
    unresolved = np.zeros(len(points), dtype=bool)
    for index in np.flatnonzero(~valid):
        neighbors = vertex_face_neighbors(mesh, mesh.faces[hit_ids[index]])
        repeated_points = np.repeat(points[index : index + 1], len(neighbors), axis=0)
        repeated_directions = np.repeat(
            directions[index : index + 1], len(neighbors), axis=0
        )
        options, accepted = _candidate_distances(
            arrays, repeated_points, repeated_directions, neighbors
        )
        if not np.any(accepted) and edge_tolerance > 0:
            options, accepted = _candidate_distances(
                arrays, repeated_points, repeated_directions, neighbors, edge_tolerance
            )
        if not np.any(accepted):
            unresolved[index] = True
            continue
        distances[index] = options[accepted].min()
    return distances, unresolved


def _candidate_distances(faces, points, directions, hit_ids, edge_tolerance=0.0):
    """faces: HitFaceArrays (a trimesh mesh also works but is hashed every call)."""
    triangles = faces.triangles[hit_ids]
    normals = faces.face_normals[hit_ids]
    denominator = np.einsum(ROW_DOT, directions, normals)
    numerator = np.einsum(ROW_DOT, triangles[:, 0] - points, normals)
    distances = np.divide(
        numerator,
        denominator,
        out=np.full(len(points), np.inf),
        where=denominator > 1e-8,
    )
    valid = np.isfinite(distances) & (distances > 0)
    intersections = points + np.where(valid, distances, 0)[:, None] * directions
    return distances, valid & _inside_triangles(
        triangles, intersections, edge_tolerance
    )


def _inside_triangles(triangles, points, edge_tolerance=0.0):
    edges0 = triangles[:, 1] - triangles[:, 0]
    edges1 = triangles[:, 2] - triangles[:, 0]
    delta = points - triangles[:, 0]
    dot00 = np.einsum(ROW_DOT, edges0, edges0)
    dot01 = np.einsum(ROW_DOT, edges0, edges1)
    dot11 = np.einsum(ROW_DOT, edges1, edges1)
    dot20 = np.einsum(ROW_DOT, delta, edges0)
    dot21 = np.einsum(ROW_DOT, delta, edges1)
    divisor = dot00 * dot11 - dot01**2
    if np.any(divisor <= 0):
        raise WallMeasurementError("ILL_CONDITIONED_HIT_TRIANGLE")
    v = (dot11 * dot20 - dot01 * dot21) / divisor
    w = (dot00 * dot21 - dot01 * dot20) / divisor
    inside = (v >= -1e-9) & (w >= -1e-9) & (v + w <= 1 + 1e-9)
    if edge_tolerance <= 0:
        return inside
    # Distance outside, in mm: to the nearest edge as a segment (end points
    # included). The distance to the infinite line through an edge shrinks to
    # nothing behind a sharp vertex even when the triangle itself is far away.
    outside = np.min(
        np.column_stack(
            [
                _segment_distances(points, triangles[:, a], triangles[:, b])
                for a, b in ((0, 1), (1, 2), (2, 0))
            ]
        ),
        axis=1,
    )
    return inside | (outside <= edge_tolerance)


def _segment_distances(points, starts, ends):
    edges = ends - starts
    lengths = np.einsum(ROW_DOT, edges, edges)  # > 0: degenerate faces raised above
    along = np.clip(np.einsum(ROW_DOT, points - starts, edges) / lengths, 0.0, 1.0)
    return np.linalg.norm(points - (starts + along[:, None] * edges), axis=1)
