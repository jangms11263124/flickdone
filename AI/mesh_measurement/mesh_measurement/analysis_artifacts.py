"""Separate mm production geometry from lossy display-only previews."""

import hashlib
from pathlib import Path

import numpy as np
import trimesh

from .measurement import Limits, MeasurementError
from .output_files import write_output

PREVIEW_REQUIRED_BYTES = 10 * 1024 * 1024
PREVIEW_FACES = 20_000


def mesh_digest(mesh):
    digest = hashlib.sha256()
    digest.update(np.asarray(mesh.vertices, dtype="<f8").tobytes())
    digest.update(np.asarray(mesh.faces, dtype="<i8").tobytes())
    return digest.hexdigest()


def _write(mesh, path, budget):
    budget.remaining()
    info = write_output(mesh, path)
    budget.remaining()
    # Binary STL stays within the upload limit for parser-accepted meshes; this
    # guards repairs that add faces beyond the common face limit.
    if path.stat().st_size > Limits().max_file_bytes:
        raise MeasurementError("ARTIFACT_LIMIT_EXCEEDED")
    return info


def create_artifacts(mesh, inspection, metadata, directory, budget):
    output, preview = None, None
    evidence = {}
    directory = Path(directory)
    if not directory.is_dir():
        raise MeasurementError("OUTPUT_WRITE_ERROR")
    if inspection["outputRequired"]:
        output = directory / "analysis-mm.stl"
        evidence["output"] = _write(mesh, output, budget)
    if metadata["sourceSizeBytes"] > PREVIEW_REQUIRED_BYTES:
        preview = directory / "preview-mm.stl"
        display = mesh
        if len(mesh.faces) > PREVIEW_FACES:
            import open3d as o3d

            budget.remaining()
            legacy = o3d.geometry.TriangleMesh(
                o3d.utility.Vector3dVector(np.asarray(mesh.vertices).copy()),
                o3d.utility.Vector3iVector(np.asarray(mesh.faces).copy()),
            )
            simplified = legacy.simplify_quadric_decimation(PREVIEW_FACES)
            budget.remaining()
            display = trimesh.Trimesh(
                vertices=np.asarray(simplified.vertices).copy(),
                faces=np.asarray(simplified.triangles).copy(),
                process=False,
            )
            if (
                not len(display.faces)
                or len(display.faces) > PREVIEW_FACES
                or not np.isfinite(display.vertices).all()
            ):
                raise MeasurementError("PREVIEW_SIMPLIFICATION_FAILED")
        evidence["preview"] = _write(display, preview, budget) | {
            "triangleCount": len(display.faces),
            "displayOnly": True,
        }
    return {
        "outputPath": output.name if output else None,
        "previewPath": preview.name if preview else None,
    }, evidence
