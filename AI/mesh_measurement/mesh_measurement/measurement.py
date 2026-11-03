"""STL/OBJ measurement without repair, remote loading, or policy decisions."""

from dataclasses import asdict, dataclass
import hashlib
import io
from pathlib import Path
import struct

import numpy as np
import trimesh

from .obj_polygons import triangulate_polygon

ANALYZER_VERSION = "basic-0.2.1"
MAX_FILE_BYTES = 100 * 1024 * 1024
MAX_BINARY_TRIANGLES = (MAX_FILE_BYTES - 84) // 50


class MeasurementError(ValueError):
    """Stable module-local error codes; the worker maps these to job errors."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Limits:
    """Provisional parser limits, not agreed manufacturing thresholds."""

    max_file_bytes: int = MAX_FILE_BYTES
    max_triangles: int = MAX_BINARY_TRIANGLES
    max_vertices: int = MAX_BINARY_TRIANGLES * 3
    max_coordinate_mm: float = 1_000_000.0

    def __post_init__(self):
        counts = (self.max_file_bytes, self.max_triangles, self.max_vertices)
        if any(type(value) is not int or value <= 0 for value in counts):
            raise ValueError("Limits must be positive integers")
        if not np.isfinite(self.max_coordinate_mm) or self.max_coordinate_mm <= 0:
            raise ValueError("Coordinate limit must be positive and finite")


def _unit_scale(unit: str) -> float:
    scales = {"MM": 1.0, "INCH": 25.4}
    if unit not in scales:
        raise MeasurementError("INVALID_UNIT")
    return scales[unit]


def _guard_stl(data: bytes, limits: Limits):
    # Binary headers may begin with 'solid'; an intact declared payload takes precedence.
    count = struct.unpack_from("<I", data, 80)[0] if len(data) >= 84 else 0
    expected_length = 84 + count * 50
    if len(data) == 84 and count == 0:
        raise MeasurementError("EMPTY_MESH")
    if count > 0 and len(data) >= expected_length:
        if count > limits.max_triangles:
            raise MeasurementError("MESH_LIMIT_EXCEEDED")
        record_type = np.dtype(
            [("normal", "<f4", (3,)), ("vertices", "<f4", (3, 3)), ("attribute", "<u2")]
        )
        records = np.frombuffer(data, dtype=record_type, offset=84, count=count)
        if not np.isfinite(records["vertices"]).all():
            raise MeasurementError("NON_FINITE_GEOMETRY")
        return data[:expected_length], len(data) - expected_length
    return _guard_ascii_stl(data, limits), 0


def _guard_ascii_stl(data, limits):
    lines = [
        line.strip()
        for line in data.removeprefix(b"\xef\xbb\xbf").splitlines()
        if line.strip()
    ]
    if (
        not lines
        or lines[0].split(None, 1)[0] != b"solid"
        or lines[-1].split(None, 1)[0] != b"endsolid"
    ):
        raise MeasurementError("PARSE_ERROR")
    # Names are opaque bytes; geometry and structural tokens remain strict ASCII.
    try:
        body = [line.decode("ascii").split() for line in lines[1:-1]]
    except UnicodeDecodeError as exc:
        raise MeasurementError("PARSE_ERROR") from exc
    if not body:
        raise MeasurementError("EMPTY_MESH")
    if len(body) % 7:
        raise MeasurementError("PARSE_ERROR")
    if len(body) // 7 > limits.max_triangles:
        raise MeasurementError("MESH_LIMIT_EXCEEDED")
    for offset in range(0, len(body), 7):
        _guard_facet(body[offset : offset + 7])
    return b"solid\n" + b"\n".join(lines[1:-1]) + b"\nendsolid\n"


def _guard_facet(facet):
    valid = (
        facet[0][:2] == ["facet", "normal"]
        and len(facet[0]) == 5
        and facet[1] == ["outer", "loop"]
        and all(row[0] == "vertex" and len(row) == 4 for row in facet[2:5])
        and facet[5] == ["endloop"]
        and facet[6] == ["endfacet"]
    )
    if not valid:
        raise MeasurementError("PARSE_ERROR")
    for row in (facet[0][2:], *(row[1:] for row in facet[2:5])):
        _finite_numbers(row)


def _finite_numbers(values):
    try:
        numbers = [float(value) for value in values]
    except ValueError as exc:
        raise MeasurementError("PARSE_ERROR") from exc
    if not np.isfinite(numbers).all():
        raise MeasurementError("NON_FINITE_GEOMETRY")


def _guard_obj(data: bytes, limits: Limits, scale_to_mm):
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise MeasurementError("PARSE_ERROR") from exc
    vertices = triangles = 0
    faces = []
    records = []
    positions = []
    for line in text.splitlines():
        parts = line.split("#", 1)[0].split()
        if not parts:
            continue
        kind, values = parts[0], parts[1:]
        _guard_obj_record(kind, values)
        records.append(parts)
        if kind == "v":
            vertices += 1
            positions.append([float(value) for value in values])
        elif kind == "f":
            triangles += len(values) - 2
            faces.append((vertices, values, len(records) - 1))
        if vertices > limits.max_vertices or triangles > limits.max_triangles:
            raise MeasurementError("MESH_LIMIT_EXCEEDED")
    if not vertices or not triangles:
        raise MeasurementError("EMPTY_MESH")
    records, polygons = _guard_obj_indices(faces, positions, records, scale_to_mm)
    payload = ("\n".join(" ".join(record) for record in records) + "\n").encode("utf-8")
    return payload, polygons


def _guard_obj_record(kind, values):
    if kind == "v":
        if len(values) != 3:
            raise MeasurementError("UNSUPPORTED_OBJ_VERTEX")
        _finite_numbers(values)
    elif kind == "f":
        if len(values) < 3:
            raise MeasurementError("PARSE_ERROR")
    elif kind in {"vt", "vn"}:
        _finite_numbers(values)
    elif kind not in {"o", "g", "s", "mtllib", "usemtl"}:
        raise MeasurementError("UNSUPPORTED_OBJ_RECORD")


def _guard_obj_indices(faces, positions, records, scale_to_mm):
    replacements = {}
    polygons = 0
    for seen_vertices, values, record_index in faces:
        indices = _resolve_obj_indices(values, seen_vertices, len(positions))
        # Resolve relative indices at their own line, not the final vertex count.
        # UV/normal indices are irrelevant to geometry-only measurements.
        if len(indices) == 3:
            replacements[record_index] = [["f", *indices]]
        else:
            replacements[record_index] = _triangulate_obj_indices(
                indices, positions, scale_to_mm
            )
            polygons += 1
    return [
        part
        for i, record in enumerate(records)
        for part in replacements.get(i, [record])
    ], polygons


def _resolve_obj_indices(values, seen_vertices, total_vertices):
    indices = []
    for value in values:
        try:
            index = int(value.split("/", 1)[0])
        except ValueError as exc:
            raise MeasurementError("PARSE_ERROR") from exc
        if index == 0 or index > total_vertices or index < -seen_vertices:
            raise MeasurementError("PARSE_ERROR")
        indices.append(str(index if index > 0 else seen_vertices + index + 1))
    return indices


def _triangulate_obj_indices(indices, positions, scale_to_mm):
    try:
        triangles = triangulate_polygon(
            [positions[int(i) - 1] for i in indices], scale_to_mm
        )
    except ValueError as exc:
        raise MeasurementError("OBJ_TRIANGULATION_REQUIRED") from exc
    return [["f", *(indices[index] for index in face)] for face in triangles]


def load_geometry_file(path: str | Path, unit: str, limits: Limits = Limits()):
    """Shared guarded loader; metadata describes the original bytes, not repairs."""
    scale_to_mm = _unit_scale(unit)
    source = Path(path)
    file_type = source.suffix.lower().removeprefix(".")
    if file_type not in {"stl", "obj"}:
        raise MeasurementError("UNSUPPORTED_FORMAT")
    try:
        if not source.is_file():
            raise MeasurementError("FILE_READ_ERROR")
        with source.open("rb") as stream:
            data = stream.read(limits.max_file_bytes + 1)
    except OSError as exc:
        raise MeasurementError("FILE_READ_ERROR") from exc
    if not data.strip():
        raise MeasurementError("EMPTY_FILE")
    if len(data) > limits.max_file_bytes:
        raise MeasurementError("FILE_LIMIT_EXCEEDED")
    polygons = trailing_bytes = 0
    if file_type == "stl":
        load_data, trailing_bytes = _guard_stl(data, limits)
    else:
        load_data, polygons = _guard_obj(data, limits, scale_to_mm)
    try:
        # BytesIO + no resolver + skip_materials prevents OBJ MTL/texture reads.
        scene = trimesh.load_scene(
            io.BytesIO(load_data),
            file_type=file_type,
            process=False,
            resolver=None,
            allow_remote=False,
            skip_materials=True,
        )
    except (ValueError, IndexError, TypeError, OverflowError) as exc:
        raise MeasurementError("PARSE_ERROR") from exc
    return scene, {
        "objPolygonsTriangulated": polygons,
        "stlTrailingBytes": trailing_bytes,
        "sourceSizeBytes": len(data),
        "sourceSha256": hashlib.sha256(data).hexdigest(),
    }


def measure_file(path: str | Path, unit: str, limits: Limits = Limits()) -> dict:
    """Read only an explicitly provided local STL/OBJ, never referenced assets."""
    scene, metadata = load_geometry_file(path, unit, limits)
    result = measure_geometry(scene, unit, limits)
    result["normalization"].update(
        objPolygonsTriangulated=metadata["objPolygonsTriangulated"],
        stlTrailingBytes=metadata["stlTrailingBytes"],
    )
    result["sourceSha256"] = metadata["sourceSha256"]
    return result


def _mesh_from_geometry(geometry, limits):
    if isinstance(geometry, trimesh.Scene):
        nodes = list(geometry.graph.nodes_geometry)
        if not nodes:
            raise MeasurementError("EMPTY_MESH")
        face_count = vertex_count = 0
        for node in nodes:
            _, name = geometry.graph[node]
            part = geometry.geometry[name]
            if not isinstance(part, trimesh.Trimesh):
                raise MeasurementError("UNSUPPORTED_GEOMETRY")
            face_count += len(part.faces)
            vertex_count += len(part.vertices)
        if face_count > limits.max_triangles or vertex_count > limits.max_vertices:
            raise MeasurementError("MESH_LIMIT_EXCEEDED")
        # to_mesh applies every graph instance's transform, including repeated geometry.
        mesh = geometry.to_mesh()
    elif isinstance(geometry, trimesh.Trimesh):
        mesh = geometry.copy()
    else:
        raise MeasurementError("UNSUPPORTED_GEOMETRY")
    if (
        len(mesh.faces) > limits.max_triangles
        or len(mesh.vertices) > limits.max_vertices
    ):
        raise MeasurementError("MESH_LIMIT_EXCEEDED")
    return mesh


def _has_multiple_shells(faces, vertex_count):
    # Edge-watertight surfaces may still contain separate/nested shells.
    parents = list(range(vertex_count))

    def root(index):
        while parents[index] != index:
            parents[index] = parents[parents[index]]
            index = parents[index]
        return index

    for a, b, c in faces:
        anchor = root(int(a))
        parents[root(int(b))] = anchor
        parents[root(int(c))] = anchor
    return len({root(int(index)) for index in np.unique(faces)}) > 1


def _volume_candidate(mesh, degenerate_faces):
    if degenerate_faces:
        return None, "DEGENERATE_FACES"
    if not mesh.is_watertight:
        return None, "OPEN_MESH"
    if not mesh.is_winding_consistent:
        return None, "INCONSISTENT_WINDING"
    if _has_multiple_shells(mesh.faces, len(mesh.vertices)):
        return None, "MULTIPLE_SHELLS_UNVERIFIED"
    volume = float(mesh.volume)
    if not np.isfinite(volume) or volume <= 0:
        return None, "NON_POSITIVE_VOLUME"
    # Does not prove absence of self-intersections or vertex non-manifoldness.
    return volume, "BASIC_CHECKS_ONLY"


def normalize_geometry_mm(geometry, unit: str, limits: Limits = Limits()):
    """Exact-merge and scale only; preserve invalid faces for later diagnosis."""
    scale = _unit_scale(unit)
    mesh = _mesh_from_geometry(geometry, limits)
    if len(mesh.vertices) == 0 or len(mesh.faces) == 0:
        raise MeasurementError("EMPTY_MESH")
    if not np.isfinite(mesh.vertices).all():
        raise MeasurementError("NON_FINITE_GEOMETRY")
    vertices = np.asarray(mesh.vertices) * scale
    if (
        not np.isfinite(vertices).all()
        or np.abs(vertices).max() > limits.max_coordinate_mm
    ):
        raise MeasurementError("COORDINATE_LIMIT_EXCEEDED")
    # Exact equality only: STL repeats triangle vertices. Never merge nearby points.
    vertices, inverse = np.unique(vertices, axis=0, return_inverse=True)
    faces = inverse[np.asarray(mesh.faces)]
    normalized = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    return normalized, int(len(mesh.vertices) - len(vertices))


def measure_geometry(geometry, unit: str, limits: Limits = Limits()) -> dict:
    """Trusted in-memory scene/mesh entry point, also used by generated fixtures."""
    normalized, merged = normalize_geometry_mm(geometry, unit, limits)
    faces = normalized.faces
    if not np.isfinite(normalized.area_faces).all():
        raise MeasurementError("NON_FINITE_GEOMETRY")
    degenerate_faces = int(np.count_nonzero(normalized.area_faces <= 0))
    if degenerate_faces == len(faces):
        raise MeasurementError("DEGENERATE_FACE")
    if len(np.unique(np.sort(faces, axis=1), axis=0)) != len(faces):
        raise MeasurementError("DUPLICATE_FACE")
    volume, volume_status = _volume_candidate(normalized, degenerate_faces)
    extents = normalized.extents
    return {
        "schemaVersion": "basic-measurement-v1",
        "analyzerVersion": ANALYZER_VERSION,
        "status": "BASIC_MEASURED",
        "inputUnit": unit,
        "measuredTarget": "ORIGINAL",
        "bboxMm": dict(zip(("x", "y", "z"), map(float, extents))),
        "surfaceAreaMm2": float(normalized.area),
        "triangleCount": int(len(faces)),
        "isWatertight": bool(normalized.is_watertight),
        "isWindingConsistent": bool(normalized.is_winding_consistent),
        "volumeMm3": volume,
        "volumeStatus": volume_status,
        "diagnostics": {"degenerateFaceCount": degenerate_faces},
        "quoteReady": False,
        "unchecked": ["vertexManifold", "selfIntersection", "repair", "dfm"],
        "normalization": {
            "unitScaleToMm": _unit_scale(unit),
            "exactVertexMergeCount": merged,
            "repairApplied": False,
        },
        "limits": asdict(limits),
    }
