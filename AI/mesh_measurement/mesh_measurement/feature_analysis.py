"""Opt-in 110 local observations; deliberately not a complete worker result."""

from dataclasses import asdict
import time

from .feature_caps import check_deadline, observe_caps
from .feature_absence import box_absence_candidate
from .feature_settings import (
    FEATURE_METHOD,
    FEATURE_VERSION,
    FeatureSettings,
    feature_settings_hash,
)
from .inspection_settings import InspectionSettings
from .measurement import (
    Limits,
    MeasurementError,
    load_geometry_file,
    normalize_geometry_mm,
)
from .mesh_diagnostics import diagnose_mesh, mesh_problem_codes


def inspect_feature_geometry(
    geometry,
    unit,
    settings=FeatureSettings(),
    limits=Limits(),
    *,
    measured_target="ORIGINAL",
):
    return _inspect_feature_geometry(
        geometry, unit, settings, limits, measured_target=measured_target
    )


def _inspect_feature_geometry(
    geometry, unit, settings, limits, *, measured_target="ORIGINAL", diagnostics=None
):
    """Internal orchestration entry; diagnostics must describe this selected mesh."""
    # The caller selects the same normalized source/repair artifact as the other
    # measurements. This module never repairs or substitutes geometry itself.
    if measured_target not in ("ORIGINAL", "REPAIRED"):
        raise MeasurementError("INVALID_MEASURED_TARGET")
    start = time.monotonic()
    result = {
        "schemaVersion": "mesh-feature-observations-v2",
        "analyzerVersion": FEATURE_VERSION,
        "method": FEATURE_METHOD,
        "settingsHash": feature_settings_hash(settings, limits),
        "settings": asdict(settings),
        "inputUnit": unit,
        "measuredTarget": measured_target,
        "quoteReady": False,
        "globalFeatureCoverageVerified": False,
        "minFeatureMm": None,
        "observationState": "NOT_RUN",
        "reasonCode": None,
        "minimumObservedFeatureMm": None,
        "minimumAttachedFeatureMm": None,
        "attachedObservationCount": 0,
        "absenceProfileCandidate": None,
        "observations": [],
        "diagnostics": None,
    }
    try:
        mesh, _ = normalize_geometry_mm(geometry, unit, limits)
        if len(mesh.faces) > settings.max_triangles:
            raise MeasurementError("FEATURE_TRIANGLE_LIMIT_EXCEEDED")
        deadline = start + settings.timeout_seconds
        if diagnostics is None:
            diagnostics = diagnose_mesh(mesh, InspectionSettings(repair=False))
        result["diagnostics"] = diagnostics
        check_deadline(deadline)
        if mesh_problem_codes(diagnostics):
            raise MeasurementError("FEATURE_INVALID_MESH")
        if diagnostics["hasSelfIntersection"] is not False:
            raise MeasurementError("FEATURE_DIAGNOSTICS_INCOMPLETE")
        observations = observe_caps(mesh, settings, deadline)
        result["observations"] = observations
        if observations:
            result.update(
                observationState="OBSERVED",
                minimumObservedFeatureMm=min(
                    row["thicknessMm"] for row in observations
                ),
                reasonCode="PARTIAL_FEATURE_SCOPE",
            )
            attached = [
                row
                for row in observations
                if row["attachment"]["state"] == "ATTACHED_PRISM"
            ]
            result["attachedObservationCount"] = len(attached)
            if attached:
                result["minimumAttachedFeatureMm"] = min(
                    row["thicknessMm"] for row in attached
                )
            else:
                result["absenceProfileCandidate"] = box_absence_candidate(
                    mesh, settings
                )
        else:
            result["reasonCode"] = "NO_SUPPORTED_FEATURE_OBSERVATION"
        check_deadline(deadline)
    except MeasurementError as exc:
        result["reasonCode"] = exc.code
        result["observationState"] = (
            "FAILED" if exc.code == "FEATURE_INVALID_MESH" else "NOT_RUN"
        )
    except (ValueError, RuntimeError, IndexError, ArithmeticError):
        result.update(
            observationState="FAILED", reasonCode="FEATURE_COMPUTATION_FAILED"
        )
    if result["observationState"] in {"FAILED", "NOT_RUN"}:
        result.update(
            observations=[],
            minimumObservedFeatureMm=None,
            minimumAttachedFeatureMm=None,
            attachedObservationCount=0,
            absenceProfileCandidate=None,
        )
    # A positive candidate is not the global minimum; no implicit NONE_DETECTED.
    result["measurementStatus"] = {
        "schemaVersion": 1,
        "minFeatureMm": {
            "state": "FAILED" if result["observationState"] == "FAILED" else "NOT_RUN",
            "method": FEATURE_METHOD,
            "reasonCode": result["reasonCode"],
            "evidence": None,
        },
    }
    result["elapsedSeconds"] = time.monotonic() - start
    return result


def inspect_feature_file(
    path,
    unit,
    settings=FeatureSettings(),
    limits=Limits(),
    *,
    measured_target="ORIGINAL",
):
    geometry, metadata = load_geometry_file(path, unit, limits)
    result = inspect_feature_geometry(
        geometry, unit, settings, limits, measured_target=measured_target
    )
    result["sourceSha256"] = metadata["sourceSha256"]
    return result
