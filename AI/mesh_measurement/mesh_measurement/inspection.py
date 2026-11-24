"""107 local analysis result; no job state, database, policy, or price mutation."""

from dataclasses import asdict
from .inspection_settings import INSPECTOR_VERSION, InspectionSettings, settings_hash
from .measurement import (
    Limits,
    MeasurementError,
    load_geometry_file,
    measure_geometry,
    normalize_geometry_mm,
)
from .mesh_diagnostics import diagnose_mesh, mesh_problem_codes
from .mesh_repair import attempt_repair
from .orientations import measure_orientations
from .output_files import validate_output, write_output
from .material_shells import verify_material_shells


def _basic_preview(mesh, limits):
    try:
        basic = measure_geometry(mesh, "MM", limits)
        keys = (
            "bboxMm",
            "surfaceAreaMm2",
            "triangleCount",
            "volumeMm3",
            "volumeStatus",
        )
        return {key: basic[key] for key in keys}
    except MeasurementError as exc:
        if exc.code not in {"DUPLICATE_FACE", "DEGENERATE_FACE"}:
            raise
        return {
            "bboxMm": dict(zip("xyz", map(float, mesh.extents))),
            "surfaceAreaMm2": float(mesh.area),
            "triangleCount": int(len(mesh.faces)),
            "volumeMm3": None,
            "volumeStatus": "INVALID_FACES",
        }


def _inspect_geometry(geometry, unit, settings, limits):
    original, merged = normalize_geometry_mm(geometry, unit, limits)
    diagnostics = diagnose_mesh(original, settings)
    problems = mesh_problem_codes(diagnostics)
    target = original
    repair_status = "NOT_NEEDED"
    report = {
        "operations": [],
        "reasonCodes": [],
        "changes": None,
        "candidateDiagnostics": None,
    }
    if problems or diagnostics["hasSelfIntersection"] is None:
        candidate, report = attempt_repair(original, diagnostics, settings, limits)
        repair_status = _repair_status(candidate, report)
        if candidate is not None:
            target = candidate
    selected_diagnostics = (
        diagnostics if repair_status != "SUCCEEDED" else report["candidateDiagnostics"]
    )
    basic = _basic_preview(target, limits)
    material_shells = _material_shells(
        target, repair_status, selected_diagnostics, basic, settings
    )
    directions = []
    if repair_status is None:
        basic.update(volumeMm3=None, volumeStatus="DIAGNOSTICS_INCOMPLETE")
    elif repair_status == "FAILED":
        basic.update(volumeMm3=None, volumeStatus="REPAIR_FAILED")
    else:
        directions = measure_orientations(target, settings)
    result = {
        "schemaVersion": "mesh-inspection-v2",
        "analyzerVersion": INSPECTOR_VERSION,
        "status": "MESH_INCOMPLETE" if repair_status is None else "MESH_ANALYZED",
        "inputUnit": unit,
        "settingsHash": settings_hash(settings, limits),
        "settings": asdict(settings),
        "limits": asdict(limits),
        "quoteReady": False,
        "measuredTarget": "REPAIRED" if repair_status == "SUCCEEDED" else "ORIGINAL",
        "repairStatus": repair_status,
        "diagnosticsComplete": repair_status is not None,
        "incompleteMeasurements": report.get("incompleteMeasurements", []),
        "repairAttempt": report,
        **{
            key: diagnostics[key]
            for key in ("isWatertight", "isManifold", "hasSelfIntersection")
        },
        "originalDiagnostics": diagnostics,
        "selectedDiagnostics": selected_diagnostics,
        "materialShells": material_shells,
        "originalProblems": problems,
        "originalMeasurements": _basic_preview(original, limits),
        **basic,
        "orientations": directions,
        "overhangRatio": directions[0]["overhangRatio"] if directions else None,
        "normalization": {
            "unitScaleToMm": 25.4 if unit == "INCH" else 1.0,
            "exactVertexMergeCount": merged,
            "repairApplied": repair_status == "SUCCEEDED",
        },
        "outputRequired": unit == "INCH" or repair_status == "SUCCEEDED",
        "outputArtifact": None,
        "unchecked": ["wallThickness", "minFeature", "enclosedCavity", "dfm", "worker"],
    }
    return result, target


def _material_shells(target, repair_status, selected_diagnostics, basic, settings):
    if not (
        repair_status in {"NOT_NEEDED", "SUCCEEDED"}
        and selected_diagnostics["hasMultipleShells"]
    ):
        return None
    material_shells = verify_material_shells(
        target, selected_diagnostics, settings.intersection_timeout_seconds
    )
    if material_shells["state"] == "VERIFIED":
        basic.update(
            volumeMm3=material_shells["volumeMm3"],
            volumeStatus="VERIFIED_SINGLE_MATERIAL_BODY",
        )
    return material_shells


def _repair_status(candidate, report):
    if report.get("incompleteMeasurements"):
        return None
    return "FAILED" if candidate is None else "SUCCEEDED"


def inspect_geometry(geometry, unit, settings=InspectionSettings(), limits=Limits()):
    """In-memory result only; use inspect_file to also create the required output."""
    result, _ = _inspect_geometry(geometry, unit, settings, limits)
    return result


def inspect_file(
    path, unit, output_path=None, settings=InspectionSettings(), limits=Limits()
):
    validate_output(path, output_path)
    if unit == "INCH" and output_path is None:
        raise MeasurementError("OUTPUT_REQUIRED")
    geometry, metadata = load_geometry_file(path, unit, limits)
    result, target = _inspect_geometry(geometry, unit, settings, limits)
    result["sourceSha256"] = metadata.pop("sourceSha256")
    result["normalization"].update(metadata)
    if result["outputRequired"]:
        if output_path is None:
            raise MeasurementError("OUTPUT_REQUIRED")
        result["outputArtifact"] = write_output(target, output_path)
    return result
