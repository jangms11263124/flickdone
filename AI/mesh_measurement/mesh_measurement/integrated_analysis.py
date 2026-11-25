"""112 real measurements; activate BE and worker versions together."""

from dataclasses import asdict, replace
import hashlib
import json
import math
import time

from .analysis_artifacts import DISPLAY_FACES_RANGE, create_artifacts, mesh_digest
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
from .wall_resolution import apply_report_resolution, report_mm
from .wall_settings import WALL_VERSION, WallSettings
from .wall_thickness import measure_verified_wall

# Keep BE's request constant and WORKER_ANALYZER_VERSION aligned at deployment.
ANALYZER_VERSION = "0.2.8"
REQUEST_KEYS = {"repair", "wallPercentile", "overhangAngleDeg"}
# 고객에게 원본을 주지 않는 파일(말로 만든 결과 · 작품 복사본)만 BE가 true로 넣는다. 없으면 지금과 같은 요청 ·
# 해시라 고객이 올린 파일의 결과 재사용은 그대로다. 참일 때만 받는다 (S15P31D110-452)
# displayPreviewFaces: 그 미리보기의 면 수 상한. displayPreview와 함께만 받는다(작품은 10만 면)
OPTIONAL_REQUEST_KEYS = {"displayPreview", "displayPreviewFaces"}
# 미세 피처 전체 최솟값 = 모든 면의 마주 보는 면 광선 두께(108)와 핀 폭(265), 검출기 관측(110) 중 최솟값 (S15P31D110-441)
GLOBAL_FEATURE_METHOD = "all-faces-opposing-ray-pin-width-min-v1"
# 검출기가 끝까지 돌았지만 전체 범위를 못 본 경우만 합친다. 메시 문제·기한 초과 등은 그대로 둔다
GLOBAL_FEATURE_REASONS = frozenset(
    {"PARTIAL_FEATURE_SCOPE", "NO_SUPPORTED_FEATURE_OBSERVATION"}
)
# 핀 분리 뒤 벽 값에 핀이 남아 있거나(ABANDONED) 애초에 핀이 없는 상태
PIN_FREE_STATES = frozenset({"NOT_NEEDED", "NO_PIN", "ABANDONED"})
# 견적이 몇 분씩 걸리지 않게 시간 상한이 있는 측정 단계(자기 교차·국소 벽·미세 피처·내부 빈 공간)는
# 분석 시작부터 이 시간 안에서만 돈다. 다 쓰면 각 단계의 시간 상한 결과로 끝나고 BE가 운영자 검토로 보낸다.
# 결과 파일 만들기는 시도 예산을 그대로 쓴다 (근거: docs/ai/complex-model-review.md)
MEASUREMENT_SECONDS = 90.0
# 측정 시간을 다 쓴 단계에 넘기는 최소 상한. 단계 설정은 0초를 받지 않는다
MIN_STAGE_SECONDS = 0.001


def request_settings(value):
    if not isinstance(value, dict) or not (
        REQUEST_KEYS <= set(value) <= REQUEST_KEYS | OPTIONAL_REQUEST_KEYS
    ):
        raise ValueError("Unsupported analyzer settings")
    if "displayPreview" in value and value["displayPreview"] is not True:
        raise ValueError("displayPreview must be true when present")
    if "displayPreviewFaces" in value:
        faces = value["displayPreviewFaces"]
        low, high = DISPLAY_FACES_RANGE
        if (
            "displayPreview" not in value
            or type(faces) is not int
            or not low <= faces <= high
        ):
            raise ValueError("Invalid displayPreviewFaces")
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
        "p01Reason": (wall_record.get("pinSplit") or {}).get("reasonCode"),
    }


def _global_min_feature(local, feature, resolution_mm):
    """국소 벽·핀 폭·검출기 관측으로 전체 최솟값을 정한다. 근거가 모자라면 None (S15P31D110-441).

    국소 벽은 모든 면에서 마주 보는 면까지 광선을 쏘므로 표면 전체를 본다.
    마주 보지 않는 면(끝 각 60도 초과의 뾰족한 끝)·면당 7점 사이·음각 폭은 값에 들어가지 않는다
    (docs/ai/441-global-min-feature.md 3절 사각지대).
    """
    entry = feature["measurementStatus"]["minFeatureMm"]
    if entry["state"] != "NOT_RUN" or entry["reasonCode"] not in GLOBAL_FEATURE_REASONS:
        return None
    if local.get("state") != "PROBED":
        return None
    split = local.get("pinSplit") or {}
    sources = {"localWallMm": local["minimumObservedMm"], "pinWidthMm": None}
    if split.get("state") == "APPLIED":
        # 핀을 벽 값에서 뺐다면 핀 폭이 있어야 전체를 본 것이다
        if split.get("minimumPinWidthMm") is None:
            return None
        sources["pinWidthMm"] = report_mm(split["minimumPinWidthMm"], resolution_mm)
    elif split.get("state") not in PIN_FREE_STATES:
        return None
    observed = feature.get("minimumObservedFeatureMm")
    sources["observedFeatureMm"] = (
        None if observed is None else report_mm(observed, resolution_mm)
    )
    values = {k: v for k, v in sources.items() if v is not None}
    source = min(values, key=values.get)
    return {"valueMm": values[source], "source": source, **sources}


def _apply_global_min_feature(local, feature, resolution_mm):
    """검출기 결과(feature)를 전체 최솟값 MEASURED로 바꾼다. 검출기 사유는 진단에 남긴다."""
    found = _global_min_feature(local, feature, resolution_mm)
    feature["observationReason"] = feature["reasonCode"]
    feature["globalMinFeature"] = found
    if found is None:
        return feature
    feature["minFeatureMm"] = found["valueMm"]
    feature["reasonCode"] = None
    feature["measurementStatus"]["minFeatureMm"].update(
        state="MEASURED", method=GLOBAL_FEATURE_METHOD, reasonCode=None, evidence=None
    )
    return feature


def _guard_pin_feature_evidence(local, wall_record, feature):
    """Do not let feature PASS evidence silently discard detected pins.

    441부터 MEASURED는 핀 폭을 포함할 때만 인정한다(값이 핀 폭 이하). 부재(NONE_DETECTED)는 계속 막는다.
    """
    applied = any(
        (record.get("pinSplit") or {}).get("state") == "APPLIED"
        for record in (local, wall_record)
    )
    entry = feature["measurementStatus"]["minFeatureMm"]
    width = (local.get("pinSplit") or {}).get("minimumPinWidthMm")
    includes_pins = (
        entry["state"] == "MEASURED"
        and width is not None
        and feature["minFeatureMm"] is not None
        and feature["minFeatureMm"]
        <= report_mm(
            width,
            local.get("reportResolutionMm") or WallSettings().report_resolution_mm,
        )
    )
    if applied and entry["state"] not in {"NOT_RUN", "FAILED"} and not includes_pins:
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
    display_preview = settings.get("displayPreview") is True
    display_faces = settings.get("displayPreviewFaces")
    limits = Limits()
    phases = {}
    measure_until = budget.clock() + MEASUREMENT_SECONDS

    def stage_seconds(maximum):
        # 시도 기한을 넘었으면 budget이 AnalysisDeadlineExceeded를 낸다(지금과 같다)
        allowed = min(budget.stage_seconds(maximum), measure_until - budget.clock())
        return max(allowed, MIN_STAGE_SECONDS)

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
    # 단계에는 남은 측정 시간으로 줄인 상한을 넘기고, 분석 설정 해시는 정해 둔 설정으로 낸다
    # (실행마다 남은 시간이 달라 해시가 흔들리지 않게)
    inspection_stage = replace(
        inspection_settings,
        intersection_timeout_seconds=stage_seconds(
            inspection_settings.intersection_timeout_seconds
        ),
    )
    inspection, target = phase(
        "inspection",
        lambda: _inspect_geometry(geometry, unit, inspection_stage, limits),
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
    wall_stage = replace(
        wall_settings,
        local_timeout_seconds=stage_seconds(wall_settings.local_timeout_seconds),
    )
    pin_out = {}
    local = phase(
        "localWall",
        lambda: inspect_local_wall(target, inspection, wall_stage, pin_out=pin_out),
    )
    p01, wall_record = phase(
        "pinSplit",
        lambda: split_p01(
            p01, wall_record, p01_samples, pin_out.get("splitter"), wall_stage
        ),
    )
    p01, wall_record, local = apply_report_resolution(
        p01, wall_record, local, wall_settings.report_resolution_mm
    )
    feature_settings = FeatureSettings()
    feature_stage = replace(
        feature_settings,
        timeout_seconds=stage_seconds(feature_settings.timeout_seconds),
    )
    feature = phase(
        "feature",
        lambda: _apply_global_min_feature(
            local,
            _inspect_feature_geometry(
                target,
                "MM",
                feature_stage,
                limits,
                measured_target=inspection["measuredTarget"],
                diagnostics=selected_diagnostics,
            ),
            wall_settings.report_resolution_mm,
        ),
    )
    _guard_pin_feature_evidence(local, wall_record, feature)
    cavity_settings = CavitySettings()
    cavity_stage = replace(
        cavity_settings,
        timeout_seconds=stage_seconds(cavity_settings.timeout_seconds),
    )
    cavity = phase(
        "cavity",
        lambda: _inspect_cavity_geometry(
            target,
            "MM",
            cavity_stage,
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
        lambda: create_artifacts(
            target,
            inspection,
            metadata,
            directory,
            budget,
            display_preview=display_preview,
            display_faces=display_faces,
        ),
    )
    fields.update(paths)
    if mesh_digest(target) != selected_hash:
        raise MeasurementError("SELECTED_MESH_CHANGED")
    internal = {
        "versions": {
            "inspection": INSPECTOR_VERSION,
            "wall": WALL_VERSION,
            "feature": FEATURE_VERSION,
            "globalFeature": GLOBAL_FEATURE_METHOD,
            "cavity": CAVITY_VERSION,
        },
        "inspection": asdict(inspection_settings),
        "wall": asdict(wall_settings),
        "feature": asdict(feature_settings),
        "cavity": asdict(cavity_settings),
        "measurementSeconds": MEASUREMENT_SECONDS,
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
        # 검출기(110) 자체의 사유와 전체 최솟값의 근거. 판정은 measurementStatus만 쓴다 (S15P31D110-441)
        "featureObservationReason": feature["observationReason"],
        "globalMinFeature": feature["globalMinFeature"],
        "cavityReason": cavity["reasonCode"],
        "featureObservationCount": feature["attachedObservationCount"],
        "pinSplit": _pin_split_summary(local, wall_record),
        # 운영자 MESH_ERROR 세부. 판정에 쓴 메시(원본 또는 수리본) 기준 (S15P31D110-422)
        "meshErrors": mesh_error_counts(target, selected_diagnostics),
        "absenceCandidateApproved": False,
    }
    budget.remaining()
    return fields
