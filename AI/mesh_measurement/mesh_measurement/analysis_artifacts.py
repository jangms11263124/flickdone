"""Separate mm production geometry from lossy display-only previews."""

import hashlib
from pathlib import Path

import numpy as np
import trimesh

from .measurement import Limits, MeasurementError
from .output_files import write_output

PREVIEW_REQUIRED_BYTES = 10 * 1024 * 1024
# 화면용 미리보기 면 수 상한. 10MiB 초과 원본과, 고객에게 원본을 주지 않는 파일(말로 만든 결과 · 작품 복사본,
# 분석 요청 displayPreview)에 쓴다. 말로 만들기 CPU 단계의 preview.glb도 같은 값으로 줄인다 (S15P31D110-452)
PREVIEW_FACES = 20_000
# 분석 요청 displayPreviewFaces로 바꿀 수 있는 범위. 작품(촉각 부조)은 결을 남기려고 10만 면을 쓴다
DISPLAY_FACES_RANGE = (1_000, 200_000)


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


def display_mesh(mesh, budget=None, max_faces=None):
    """화면 전용 메시: 면이 상한(기본 PREVIEW_FACES)보다 많으면 open3d quadric으로 줄인다. 측정 · 출력에는 쓰지 않는다.

    자기 교차 등은 화면용이라 상관없다. 결과가 비었거나 상한을 넘거나 좌표가 깨지면 PREVIEW_SIMPLIFICATION_FAILED.
    """
    limit = PREVIEW_FACES if max_faces is None else max_faces
    if len(mesh.faces) <= limit:
        return mesh
    import open3d as o3d

    if budget is not None:
        budget.remaining()
    legacy = o3d.geometry.TriangleMesh(
        o3d.utility.Vector3dVector(np.asarray(mesh.vertices).copy()),
        o3d.utility.Vector3iVector(np.asarray(mesh.faces).copy()),
    )
    simplified = legacy.simplify_quadric_decimation(limit)
    if budget is not None:
        budget.remaining()
    display = trimesh.Trimesh(
        vertices=np.asarray(simplified.vertices).copy(),
        faces=np.asarray(simplified.triangles).copy(),
        process=False,
    )
    if (
        not len(display.faces)
        or len(display.faces) > limit
        or not np.isfinite(display.vertices).all()
    ):
        raise MeasurementError("PREVIEW_SIMPLIFICATION_FAILED")
    return display


def create_artifacts(
    mesh,
    inspection,
    metadata,
    directory,
    budget,
    *,
    display_preview=False,
    display_faces=None,
):
    """display_preview: 원본 크기와 상관없이 화면용 미리보기를 만든다(분석 요청 displayPreview).
    display_faces: 그 미리보기의 면 수 상한(분석 요청 displayPreviewFaces, 없으면 PREVIEW_FACES)"""
    output, preview = None, None
    evidence = {}
    directory = Path(directory)
    if not directory.is_dir():
        raise MeasurementError("OUTPUT_WRITE_ERROR")
    if inspection["outputRequired"]:
        output = directory / "analysis-mm.stl"
        evidence["output"] = _write(mesh, output, budget)
    if display_preview or metadata["sourceSizeBytes"] > PREVIEW_REQUIRED_BYTES:
        preview = directory / "preview-mm.stl"
        display = display_mesh(mesh, budget, display_faces)
        evidence["preview"] = _write(display, preview, budget) | {
            "triangleCount": len(display.faces),
            "displayOnly": True,
        }
    return {
        "outputPath": output.name if output else None,
        "previewPath": preview.name if preview else None,
    }, evidence
