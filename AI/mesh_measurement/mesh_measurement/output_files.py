"""Fail-clean publication of new output files; never overwrite another writer."""

import hashlib
import os
from pathlib import Path
import tempfile

from .measurement import MeasurementError


def validate_output(source, destination):
    if destination is None:
        return
    output = Path(destination)
    try:
        if source is not None and output.resolve() == Path(source).resolve():
            raise MeasurementError("OUTPUT_IS_SOURCE")
        if output.suffix.lower() != ".obj":
            raise MeasurementError("OUTPUT_FORMAT_REQUIRED_OBJ")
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


def _publish_new(temporary, output):
    # Windows rename refuses existing destinations. POSIX rename would overwrite.
    if os.name == "nt":
        os.rename(temporary, output)
    else:
        os.link(temporary, output)


def write_output(mesh, destination):
    output = Path(destination)
    validate_output(None, output)
    temporary = None
    try:
        descriptor, name = tempfile.mkstemp(
            prefix=f".{output.name}.", suffix=".tmp", dir=output.parent
        )
        temporary = Path(name)
        digest = hashlib.sha256()
        with os.fdopen(descriptor, "wb") as stream:
            for line in _obj_lines(mesh):
                data = line.encode("ascii")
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
        "format": "OBJ",
        "unit": "MM",
        "sha256": digest.hexdigest(),
    }
