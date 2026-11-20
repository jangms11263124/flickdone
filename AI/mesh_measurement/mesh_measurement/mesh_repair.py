"""Conservative copied-mesh repair with explicit postchecks and change limits."""

import numpy as np
import trimesh

from .mesh_diagnostics import diagnose_mesh, mesh_problem_codes
from .measurement import MeasurementError


def _surface_area(mesh, diagnostics):
    """표면 넓이. 같은 삼각형이 두 번 들어 있으면 한 번만 센다.

    중복 면 제거(REMOVE_DUPLICATE_FACES)는 모양을 바꾸지 않는데, 원본 넓이에 중복을 그대로 더하면
    중복을 지운 만큼이 '넓이 변화'로 잡혀 정상 수리가 EXCESSIVE_REPAIR_CHANGE로 거절됐다.
    """
    if not diagnostics["duplicateFaceCount"]:
        return float(mesh.area)
    return float(np.sum(mesh.area_faces[mesh.unique_faces()]))


def repair_changes(original, candidate, original_diagnostics):
    old_area = _surface_area(original, original_diagnostics)
    volume_delta = None
    if (
        original_diagnostics["isWatertight"]
        and original_diagnostics["isWindingConsistent"]
        and not original_diagnostics["hasSelfIntersection"]
        and not original_diagnostics["hasMultipleShells"]
        and original_diagnostics["signedVolumeMm3"] > 0
    ):
        volume_delta = abs(float(candidate.volume) - original.volume) / original.volume
    return {
        "maxBoundsChangeMm": float(np.max(np.abs(candidate.bounds - original.bounds))),
        "relativeAreaChange": abs(float(candidate.area) - old_area) / old_area,
        "relativeVolumeChange": None if volume_delta is None else float(volume_delta),
        "triangleDelta": int(len(candidate.faces) - len(original.faces)),
    }


def excessive_changes(changes, settings):
    volume = changes["relativeVolumeChange"]
    return (
        changes["maxBoundsChangeMm"] > settings.repair_max_bbox_change_mm
        or changes["relativeAreaChange"] > settings.repair_max_relative_area_change
        or (volume is not None and volume > settings.repair_max_relative_volume_change)
    )


def attempt_repair(original, diagnostics, settings, limits):
    candidate = original.copy()
    report = {
        "operations": [],
        "reasonCodes": [],
        "changes": None,
        "candidateDiagnostics": None,
    }
    if diagnostics["hasSelfIntersection"] is None:
        report["reasonCodes"] = ["SELF_INTERSECTION_NOT_RUN"]
        report["incompleteMeasurements"] = ["hasSelfIntersection"]
        return None, report
    if not settings.repair:
        report["reasonCodes"] = ["REPAIR_DISABLED"]
        return None, report
    if float(original.area) <= 0:
        report["reasonCodes"] = ["NO_VALID_SURFACE"]
        return None, report
    try:
        _repair_operations(candidate, report["operations"], diagnostics)
    except Exception as exc:
        _raise_execution_error(exc)
        if not isinstance(exc, (ValueError, IndexError, RuntimeError)):
            raise
        report["reasonCodes"] = ["REPAIR_ALGORITHM_FAILED"]
        report["exceptionType"] = type(exc).__name__
        return None, report
    if not len(candidate.faces) or len(candidate.faces) > limits.max_triangles:
        report["reasonCodes"] = ["REPAIR_MESH_LIMIT"]
        return None, report
    post = diagnose_mesh(candidate, settings)
    changes = repair_changes(original, candidate, diagnostics)
    report.update(candidateDiagnostics=post, changes=changes)
    if post["hasSelfIntersection"] is None:
        report["reasonCodes"] = ["SELF_INTERSECTION_NOT_RUN"]
        report["incompleteMeasurements"] = ["repaired.hasSelfIntersection"]
        return None, report
    report["reasonCodes"] = mesh_problem_codes(post)
    if excessive_changes(changes, settings):
        report["reasonCodes"].append("EXCESSIVE_REPAIR_CHANGE")
    return (None if report["reasonCodes"] else candidate), report


def _raise_execution_error(exc):
    if isinstance(exc, ImportError):
        raise MeasurementError("REPAIR_DEPENDENCY_UNAVAILABLE") from exc
    library = type(exc).__module__.split(".", 1)[0]
    if library in {"networkx", "scipy"} or isinstance(exc, OSError):
        raise MeasurementError("REPAIR_EXECUTION_FAILED") from exc


def _repair_operations(candidate, operations, diagnostics):
    if diagnostics["degenerateFaceCount"]:
        candidate.update_faces(np.asarray(candidate.area_faces) > 0)
        operations.append("REMOVE_ZERO_AREA_FACES")
    if diagnostics["duplicateFaceCount"]:
        candidate.update_faces(candidate.unique_faces())
        operations.append("REMOVE_DUPLICATE_FACES")
    candidate.remove_unreferenced_vertices()
    # Never invert each shell independently: inner shells may represent cavities.
    if not diagnostics["hasMultipleShells"]:
        trimesh.repair.fix_normals(candidate, multibody=False)
        operations.append("FIX_SINGLE_SHELL_NORMALS")
    if not candidate.is_watertight:
        trimesh.repair.fill_holes(candidate, use_fan=False)
        operations.append("FILL_TRIANGLE_OR_QUAD_HOLES")
    if not diagnostics["hasMultipleShells"]:
        trimesh.repair.fix_normals(candidate, multibody=False)
