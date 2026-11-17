"""112 real measurements; activate BE and worker versions together."""

from dataclasses import asdict, replace
import hashlib
import json
import math
import time

from .analysis_artifacts import create_artifacts, mesh_digest
from .cavity_analysis import _inspect_cavity_geometry
from .cavity_settings import CAVITY_VERSION, CavitySettings
from .feature_analysis import _inspect_feature_geometry
from .feature_settings import FEATURE_VERSION, FeatureSettings
from .inspection import _inspect_geometry
from .inspection_settings import INSPECTOR_VERSION, InspectionSettings
from .local_wall import inspect_local_wall
from .measurement import Limits, MeasurementError, load_geometry_file
from .mesh_diagnostics import mesh_error_counts
from .shape_features import shape_features
from .wall_contract import wall_local_fields
from .wall_pins import split_p01
from .wall_resolution import apply_report_resolution
from .wall_settings import WALL_VERSION, WallSettings
from .wall_thickness import measure_verified_wall

# Keep BE's request constant and WORKER_ANALYZER_VERSION aligned at deployment.
ANALYZER_VERSION = "0.2.5"
REQUEST_KEYS = {"repair", "wallPercentile", "overhangAngleDeg"}


def request_settings(value):
    if not isinstance(value, dict) or set(value) != REQUEST_KEYS:
        raise ValueError("Unsupported analyzer settings")
    if type(value["wallPercentile"]) is not int or value["wallPercentile"] != 1:
        raise ValueError("Only P01 wall sampling is supported")
    angle = value["overhangAngleDeg"]
    if type(angle) not in (int, float) or not math.isfinite(angle) or angle <= 0:
        raise ValueError("Invalid overhang angle")
    return InspectionSettings(repair=value["repair"], overhang_angle_deg=angle)


def _pin_split_summary(local, wall_record):
    """AI diagnostics only; the BE contract fields stay wall values (265)."""
    split = local.get("pinSplit") or {}
    return {
        "state": split.get("state"),
        "reasonCode": split.get("reasonCode"),
        "pinFaceCount": split.get("pinFaceCount", 0),
        "minimumPinWidthMm": split.get("minimumPinWidthMm"),
        "p01State": (wall_record.get("pinSplit") or {}).get("state"),
    }


def _guard_pin_feature_evidence(local, wall_record, feature):
    """Do not let future feature PASS evidence silently discard detected pins."""
    applied = any(
        (record.get("pinSplit") or {}).get("state") == "APPLIED"
        for record in (local, wall_record)
    )
    entry = feature["measurementStatus"]["minFeatureMm"]
    if applied and entry["state"] not in {"NOT_RUN", "FAILED"}:
        feature["minFeatureMm"] = None
        feature["reasonCode"] = "PIN_FEATURE_EVIDENCE_CONFLICT"
        entry.update(
            state="FAILED", reasonCode="PIN_FEATURE_EVIDENCE_CONFLICT", evidence=None
        )


def _stage_outcome(name, result):
    """단계 진행 알림용 (상태 상수, 사유 코드). 측정값·결과 필드는 바꾸지 않는다 (S15P31D110-436)."""
    if name == "inspection":
        return "PASSED", result[0]["repairStatus"]
    if name == "p01":
        return result[1]["state"], result[1]["reasonCode"]
    if name == "localWall":
        return result["state"], result["reasonCode"]
    if name == "pinSplit":
        split = result[1].get("pinSplit") or {}
        return split.get("state"), split.get("reasonCode")
    if name == "feature":
        # 저장되는 계약 상태(measurementStatus.minFeatureMm)와 같은 값을 알린다
        status = result["measurementStatus"]["minFeatureMm"]
        return status["state"], status["reasonCode"]
    if name == "cavity":
        return result["state"], result["reasonCode"]
    return "PASSED", None


def analyze_file(source, unit, settings, directory, *, budget, progress=None):
    """progress(event)가 있으면 단계 시작·끝을 알린다. 알림은 결과·분석 키에 들어가지 않는다."""
    inspection_settings = request_settings(settings)
    limits = Limits()
    phases = {}

    def report(**event):
        if progress is not None:
            progress(event)

    def phase(name, call):
        budget.remaining()
        report(stage=name, state="STARTED")
        started = time.monotonic()
        result = call()
        budget.remaining()
        phases[name] = time.monotonic() - started
        if progress is not None:
            try:
                state, reason = _stage_outcome(name, result)
                extra = (
                    {"triangles": result[0]["triangleCount"]}
                    if name == "inspection"
                    else {}
                )
            except (KeyError, IndexError, TypeError, AttributeError):
                # 알림 모양을 못 읽어도 측정은 그대로 이어 간다(로그 줄만 덜 자세하다)
                state, reason, extra = "FINISHED", None, {}
            report(
                stage=name, state=state, reason=reason, seconds=phases[name], **extra
            )
        return result

    geometry, metadata = phase("load", lambda: load_geometry_file(source, unit, limits))
    inspection_settings = replace(
        inspection_settings,
        intersection_timeout_seconds=budget.stage_seconds(
            inspection_settings.intersection_timeout_seconds
        ),
    )
    inspection, target = phase(
        "inspection",
        lambda: _inspect_geometry(geometry, unit, inspection_settings, limits),
    )
    if inspection["repairStatus"] is None:
        # Do not label unfinished diagnostics as a completed repair failure.
        raise MeasurementError("ANALYSIS_DIAGNOSTICS_INCOMPLETE")
    selected_hash = mesh_digest(target)
    selected_diagnostics = inspection["selectedDiagnostics"]
    wall_settings = WallSettings()
    p01_samples = {}
    p01, wall_record = phase(
        "p01",
        lambda: measure_verified_wall(
            target, inspection, wall_settings, samples_out=p01_samples
        ),
    )
    wall_settings = replace(
        wall_settings,
        local_timeout_seconds=budget.stage_seconds(wall_settings.local_timeout_seconds),
    )
    pin_out = {}
    local = phase(
        "localWall",
        lambda: inspect_local_wall(target, inspection, wall_settings, pin_out=pin_out),
    )
    p01, wall_record = phase(
        "pinSplit",
        lambda: split_p01(
            p01, wall_record, p01_samples, pin_out.get("splitter"), wall_settings
        ),
    )
    p01, wall_record, local = apply_report_resolution(
        p01, wall_record, local, wall_settings.report_resolution_mm
    )
    feature_settings = FeatureSettings()
    feature_settings = replace(
        feature_settings,
        timeout_seconds=budget.stage_seconds(feature_settings.timeout_seconds),
    )
    feature = phase(
        "feature",
        lambda: _inspect_feature_geometry(
            target,
            "MM",
            feature_settings,
            limits,
            measured_target=inspection["measuredTarget"],
            diagnostics=selected_diagnostics,
        ),
    )
    _guard_pin_feature_evidence(local, wall_record, feature)
    cavity_settings = CavitySettings()
    cavity_settings = replace(
        cavity_settings,
        timeout_seconds=budget.stage_seconds(cavity_settings.timeout_seconds),
    )
    cavity = phase(
        "cavity",
        lambda: _inspect_cavity_geometry(
            target,
            "MM",
            cavity_settings,
            limits,
            source_size_bytes=metadata["sourceSizeBytes"],
            diagnostics=selected_diagnostics,
        ),
    )
    wall_fragment = wall_local_fields({"localWallInspection": local})
    fields = {
        "analyzerVersion": ANALYZER_VERSION,
        "measuredTarget": inspection["measuredTarget"],
        "repairStatus": inspection["repairStatus"],
        "bboxMm": inspection["bboxMm"],
        "triangleCount": inspection["triangleCount"],
        "orientations": inspection["orientations"],
        "volumeMm3": inspection["volumeMm3"],
        "surfaceAreaMm2": inspection["surfaceAreaMm2"],
        "overhangRatio": inspection["overhangRatio"],
        **{
            key: selected_diagnostics[key]
            for key in ("isWatertight", "isManifold", "hasSelfIntersection")
        },
        "hasEnclosedCavity": cavity["hasEnclosedCavity"],
        "wallThicknessP01Mm": p01,
        "wallLocalMinMm": wall_fragment["wall_local_min_mm"],
        "minFeatureMm": feature["minFeatureMm"],
        "measurementStatus": {
            "schemaVersion": 2,
            "minFeatureMm": feature["measurementStatus"]["minFeatureMm"],
            "wallLocalMinMm": wall_fragment["wallLocalMinMm"],
        },
        "features": shape_features(inspection),
    }
    paths, artifacts = phase(
        "artifacts",
        lambda: create_artifacts(target, inspection, metadata, directory, budget),
    )
    fields.update(paths)
    if mesh_digest(target) != selected_hash:
        raise MeasurementError("SELECTED_MESH_CHANGED")
    internal = {
        "versions": {
            "inspection": INSPECTOR_VERSION,
            "wall": WALL_VERSION,
            "feature": FEATURE_VERSION,
            "cavity": CAVITY_VERSION,
        },
        "inspection": asdict(inspection_settings),
        "wall": asdict(wall_settings),
        "feature": asdict(feature_settings),
        "cavity": asdict(cavity_settings),
    }
    fields["analysisDiagnostics"] = {
        "sourceSha256": metadata["sourceSha256"],
        "selectedMeshSha256": selected_hash,
        "internalSettingsHash": hashlib.sha256(
            json.dumps(internal, sort_keys=True, allow_nan=False).encode()
        ).hexdigest(),
        "internalSettings": internal,
        "seconds": phases,
        "artifacts": artifacts,
        "p01State": wall_record["state"],
        "p01Reason": wall_record["reasonCode"],
        "featureReason": feature["reasonCode"],
        "cavityReason": cavity["reasonCode"],
        "featureObservationCount": feature["attachedObservationCount"],
        "pinSplit": _pin_split_summary(local, wall_record),
        # 운영자 MESH_ERROR 세부. 판정에 쓴 메시(원본 또는 수리본) 기준 (S15P31D110-422)
        "meshErrors": mesh_error_counts(target, selected_diagnostics),
        "absenceCandidateApproved": False,
    }
    budget.remaining()
    return fields
