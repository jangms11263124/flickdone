"""107 local analysis result; no job state, database, policy, or price mutation."""

from dataclasses import asdict
import hashlib
from pathlib import Path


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
    diagnostics = diagnose_mesh(original)
    problems = mesh_problem_codes(diagnostics)
    target = original
    repair_status = "NOT_NEEDED"
    report = {
        "operations": [],
        "reasonCodes": [],
        "changes": None,
        "candidateDiagnostics": None,
    }
    if problems:
        candidate, report = attempt_repair(original, diagnostics, settings, limits)
        repair_status = "FAILED" if candidate is None else "SUCCEEDED"
        if candidate is not None:
            target = candidate
    selected_diagnostics = (
        diagnostics if repair_status != "SUCCEEDED" else report["candidateDiagnostics"]
    )
    basic = _basic_preview(target, limits)
    directions = []
    if repair_status == "FAILED":
        basic.update(volumeMm3=None, volumeStatus="REPAIR_FAILED")
    else:
        directions = measure_orientations(target, settings)
    result = {
        "schemaVersion": "mesh-inspection-v1",
        "analyzerVersion": INSPECTOR_VERSION,
        "status": "MESH_ANALYZED",
        "inputUnit": unit,
        "settingsHash": settings_hash(settings, limits),
        "settings": asdict(settings),
        "limits": asdict(limits),
        "quoteReady": False,
        "measuredTarget": "REPAIRED" if repair_status == "SUCCEEDED" else "ORIGINAL",
        "repairStatus": repair_status,
        "repairAttempt": report,
        **{
            key: diagnostics[key]
            for key in ("isWatertight", "isManifold", "hasSelfIntersection")
        },
        "originalDiagnostics": diagnostics,
        "selectedDiagnostics": selected_diagnostics,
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


def inspect_geometry(geometry, unit, settings=InspectionSettings(), limits=Limits()):
    """In-memory result only; use inspect_file to also create the required output."""
    result, _ = _inspect_geometry(geometry, unit, settings, limits)
    return result


def _write_output(mesh, destination):
    """Exclusive OBJ write, preserving float64 coordinates with 17 significant digits."""
    output = Path(destination)
    if output.suffix.lower() != ".obj":
        raise MeasurementError("OUTPUT_FORMAT_REQUIRED_OBJ")
    try:
        with output.open("x", encoding="ascii", newline="\n") as stream:
            stream.write("# normalized MM; geometry only\n")
            for point in mesh.vertices:
                stream.write(
                    "v " + " ".join(format(float(v), ".17g") for v in point) + "\n"
                )
            for face in mesh.faces:
                stream.write("f " + " ".join(str(int(i) + 1) for i in face) + "\n")
    except FileExistsError as exc:
        raise MeasurementError("OUTPUT_ALREADY_EXISTS") from exc
    except OSError as exc:
        raise MeasurementError("OUTPUT_WRITE_ERROR") from exc
    digest = hashlib.sha256()
    with output.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return {
        "fileName": output.name,
        "format": "OBJ",
        "unit": "MM",
        "sha256": digest.hexdigest(),
    }


def inspect_file(
    path, unit, output_path=None, settings=InspectionSettings(), limits=Limits()
):
    geometry, metadata = load_geometry_file(path, unit, limits)
    result, target = _inspect_geometry(geometry, unit, settings, limits)
    result["sourceSha256"] = metadata.pop("sourceSha256")
    result["normalization"].update(metadata)
    if result["outputRequired"]:
        if output_path is None:
            raise MeasurementError("OUTPUT_REQUIRED")
        if Path(output_path).resolve() == Path(path).resolve():
            raise MeasurementError("OUTPUT_IS_SOURCE")
        result["outputArtifact"] = _write_output(target, output_path)
    return result
