"""Fail-clean publication of new output files; never overwrite another writer."""

import hashlib
import os
from pathlib import Path
import tempfile

import numpy as np

from .measurement import MeasurementError

# Binary STL size is fixed by face count (84 + 50 * faces), so a mesh within the
# common face limit always fits the common 100 MiB file limit. OBJ text can grow.
OUTPUT_FORMATS = {".obj": "OBJ", ".stl": "STL"}
STL_HEADER = b"normalized MM; geometry only".ljust(80, b" ")
STL_CHUNK_FACES = 262_144
# float32 keeps about 7 significant digits: at 900,000 mm it can only store 0.0625 mm
# steps. STL output is centred on the origin first (printing ignores the position) and
# refused if any vertex still moves more than this, so a measured wall keeps its size.
STL_MAX_COORDINATE_ERROR_MM = 0.0005
STL_RECORD = np.dtype(
    [("normal", "<f4", (3,)), ("points", "<f4", (3, 3)), ("attribute", "<u2")]
)


def validate_output(source, destination):
    if destination is None:
        return
    output = Path(destination)
    try:
        if source is not None and output.resolve() == Path(source).resolve():
            raise MeasurementError("OUTPUT_IS_SOURCE")
        if output.suffix.lower() not in OUTPUT_FORMATS:
            raise MeasurementError("OUTPUT_FORMAT_UNSUPPORTED")
        if output.exists() or output.is_symlink():
            raise MeasurementError("OUTPUT_ALREADY_EXISTS")
        if not output.parent.is_dir():
            raise MeasurementError("OUTPUT_WRITE_ERROR")
    except OSError as exc:
        raise MeasurementError("OUTPUT_WRITE_ERROR") from exc


def _obj_lines(mesh):
    yield "# normalized MM; geometry only\n"
    for point in mesh.vertices:
        yield "v " + " ".join(format(float(v), ".17g") for v in point) + "\n"
    for face in mesh.faces:
        yield "f " + " ".join(str(int(i) + 1) for i in face) + "\n"


def _face_areas(vertices, faces):
    points = vertices[faces]
    cross = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
    return np.linalg.norm(cross, axis=1)


def _stl_geometry(mesh):
    """Centre on the origin, round to float32 and prove the stored mesh is the measured one."""
    vertices = np.asarray(mesh.vertices, dtype=np.float64)
    faces = np.asarray(mesh.faces, dtype=np.int64)
    if not len(vertices) or not np.isfinite(vertices).all():
        raise MeasurementError("OUTPUT_WRITE_ERROR")
    centre = (vertices.min(axis=0) + vertices.max(axis=0)) / 2
    centred = vertices - centre
    stored = centred.astype(np.float32)
    error = float(np.abs(stored.astype(np.float64) - centred).max())
    if error > STL_MAX_COORDINATE_ERROR_MM:
        raise MeasurementError("OUTPUT_PRECISION_LOSS")
    # Rounding must not merge vertices or flatten faces the analysis measured.
    if len(np.unique(stored, axis=0)) != len(np.unique(centred, axis=0)):
        raise MeasurementError("OUTPUT_PRECISION_LOSS")
    before = _face_areas(centred, faces) <= 0
    after = _face_areas(stored.astype(np.float64), faces) <= 0
    if np.any(after & ~before):
        raise MeasurementError("OUTPUT_PRECISION_LOSS")
    return (
        stored,
        faces,
        {
            "translationMm": (0.0 - centre).tolist(),  # no "-0.0"
            "maxCoordinateErrorMm": error,
        },
    )


def _stl_chunks(vertices, faces):
    vertices = vertices.astype(np.float64)
    yield STL_HEADER + np.uint32(len(faces)).astype("<u4").tobytes()
    for start in range(0, len(faces), STL_CHUNK_FACES):
        points = vertices[faces[start : start + STL_CHUNK_FACES]]
        normals = np.cross(points[:, 1] - points[:, 0], points[:, 2] - points[:, 0])
        lengths = np.linalg.norm(normals, axis=1, keepdims=True)
        normals = np.divide(
            normals, lengths, out=np.zeros_like(normals), where=lengths > 0
        )
        records = np.zeros(len(points), dtype=STL_RECORD)
        records["normal"] = normals
        records["points"] = points
        yield records.tobytes()


def _obj_chunks(mesh):
    for line in _obj_lines(mesh):
        yield line.encode("ascii")


def _publish_new(temporary, output):
    # Windows rename refuses existing destinations. POSIX rename would overwrite.
    if os.name == "nt":
        os.rename(temporary, output)
    else:
        os.link(temporary, output)


def write_output(mesh, destination):
    output = Path(destination)
    validate_output(None, output)
    file_format = OUTPUT_FORMATS[output.suffix.lower()]
    placement = {}
    if file_format == "STL":
        vertices, faces, placement = _stl_geometry(mesh)
        chunks = _stl_chunks(vertices, faces)
    else:
        chunks = _obj_chunks(mesh)
    temporary = None
    try:
        descriptor, name = tempfile.mkstemp(
            prefix=f".{output.name}.", suffix=".tmp", dir=output.parent
        )
        temporary = Path(name)
        digest = hashlib.sha256()
        with os.fdopen(descriptor, "wb") as stream:
            for data in chunks:
                stream.write(data)
                digest.update(data)
            stream.flush()
            os.fsync(stream.fileno())
        _publish_new(temporary, output)
    except FileExistsError as exc:
        raise MeasurementError("OUTPUT_ALREADY_EXISTS") from exc
    except OSError as exc:
        raise MeasurementError("OUTPUT_WRITE_ERROR") from exc
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError as exc:
                raise MeasurementError("OUTPUT_CLEANUP_ERROR") from exc
    return {
        "fileName": output.name,
        "format": file_format,
        "unit": "MM",
        "sha256": digest.hexdigest(),
    } | placement
