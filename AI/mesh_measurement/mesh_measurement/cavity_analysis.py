"""Opt-in 111 topological sealed-void inspection, without repair or DFM approval."""

from dataclasses import asdict
import time

from .cavity_containment import check_cavity_deadline
from .cavity_budget import cavity_time_budget
from .cavity_settings import (
    CAVITY_METHOD,
    CAVITY_VERSION,
    CavitySettings,
    cavity_settings_hash,
)
from .cavity_shells import classify_shells
from .inspection_settings import InspectionSettings
from .measurement import (
    Limits,
    MeasurementError,
    load_geometry_file,
    normalize_geometry_mm,
)
from .mesh_diagnostics import diagnose_mesh, mesh_problem_codes


def inspect_cavity_geometry(
    geometry,
    unit,
    settings=CavitySettings(),
    limits=Limits(),
    *,
    source_size_bytes=None,
):
    return _inspect_cavity_geometry(
        geometry, unit, settings, limits, source_size_bytes=source_size_bytes
    )


def _inspect_cavity_geometry(
    geometry, unit, settings, limits, *, source_size_bytes=None, diagnostics=None
):
    """Internal orchestration entry; diagnostics must describe this selected mesh."""
    start = time.monotonic()
    result = {
        "schemaVersion": "mesh-cavity-inspection-v1",
        "analyzerVersion": CAVITY_VERSION,
        "method": CAVITY_METHOD,
        "settingsHash": cavity_settings_hash(settings, limits),
        "settings": asdict(settings),
        "inputUnit": unit,
        "measuredTarget": "ORIGINAL",
        "state": "NOT_RUN",
        "reasonCode": None,
        "hasEnclosedCavity": None,
        "cavityCount": None,
        "shells": [],
        "containmentEvidence": [],
        "diagnostics": None,
        "timeBudget": None,
        "quoteReady": False,
        "drainageManufacturabilityVerified": False,
    }
    try:
        mesh, _ = normalize_geometry_mm(geometry, unit, limits)
        if len(mesh.faces) > settings.max_triangles:
            raise MeasurementError("CAVITY_TRIANGLE_LIMIT_EXCEEDED")
        budget = cavity_time_budget(
            len(mesh.faces), settings, limits, source_size_bytes
        )
        result["timeBudget"] = budget
        deadline = start + budget["effectiveSeconds"]
        if diagnostics is None:
            diagnostics = diagnose_mesh(mesh, InspectionSettings(repair=False))
        result["diagnostics"] = diagnostics
        check_cavity_deadline(deadline)
        if mesh_problem_codes(diagnostics):
            raise MeasurementError("CAVITY_INVALID_MESH")
        if diagnostics["hasSelfIntersection"] is not False:
            raise MeasurementError("CAVITY_DIAGNOSTICS_INCOMPLETE")
        rows, evidence = classify_shells(mesh, settings, deadline)
        count = sum(row["role"] == "VOID_BOUNDARY" for row in rows)
        result.update(
            state="MEASURED",
            hasEnclosedCavity=count > 0,
            cavityCount=count,
            shells=rows,
            containmentEvidence=evidence,
        )
    except MeasurementError as exc:
        result.update(
            state="FAILED" if exc.code == "CAVITY_INVALID_MESH" else "NOT_RUN",
            reasonCode=exc.code,
        )
    except (ValueError, RuntimeError, IndexError, ArithmeticError):
        result.update(state="FAILED", reasonCode="CAVITY_COMPUTATION_FAILED")
    if result["state"] != "MEASURED":
        result.update(
            hasEnclosedCavity=None, cavityCount=None, shells=[], containmentEvidence=[]
        )
    result["elapsedSeconds"] = time.monotonic() - start
    return result


def inspect_cavity_file(path, unit, settings=CavitySettings(), limits=Limits()):
    geometry, metadata = load_geometry_file(path, unit, limits)
    result = inspect_cavity_geometry(
        geometry, unit, settings, limits, source_size_bytes=metadata["sourceSizeBytes"]
    )
    result["sourceSha256"] = metadata["sourceSha256"]
    return result
