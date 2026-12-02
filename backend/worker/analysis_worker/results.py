"""Transport completeness checks, never manufacturing thresholds or DFM verdicts."""

from decimal import Decimal
import math
from pathlib import Path
import re

from .models import WorkerError, finite_number

ORIENTATIONS = (
    "ORIGINAL",
    "ROT_X_180",
    "ROT_X_90",
    "ROT_X_270",
    "ROT_Y_90",
    "ROT_Y_270",
)
BOOLEAN_FIELDS = (
    "isWatertight",
    "isManifold",
    "hasSelfIntersection",
    "hasEnclosedCavity",
)
NUMERIC_FIELDS = (
    "volumeMm3",
    "surfaceAreaMm2",
    "wallThicknessP01Mm",
    "minFeatureMm",
    "overhangRatio",
)
REQUIRED = {
    "measuredTarget",
    "repairStatus",
    "bboxMm",
    "orientations",
    "triangleCount",
    "measurementStatus",
    *BOOLEAN_FIELDS,
    *NUMERIC_FIELDS,
}
# v1은 돌출부만, v2는 국소 벽 두께를 더한다 (docs/api.md 12.1)
STATUS_KEYS = {
    1: {"schemaVersion", "minFeatureMm"},
    2: {"schemaVersion", "minFeatureMm", "wallLocalMinMm"},
}
WALL_KEYS = {"state", "method", "reasonCode", "witness", "excludedObservation"}
WITNESS_KEYS = {"sourceFaceId", "hitFaceIds", "pointMm", "direction", "hitPointMm"}


def _bbox(value):
    return (
        isinstance(value, dict)
        and set(value) == {"x", "y", "z"}
        and all(finite_number(v) and v > 0 for v in value.values())
    )


def _identifier(value):
    return isinstance(value, str) and value == value.strip() and 1 <= len(value) <= 128


def _reason_code(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", value)


def _status_entry(status):
    version = status.get("schemaVersion") if isinstance(status, dict) else None
    if type(version) is not int or set(status) != STATUS_KEYS.get(version):
        raise WorkerError("INVALID_MEASUREMENT_STATUS")
    entry = status["minFeatureMm"]
    if not isinstance(entry, dict) or set(entry) != {
        "state",
        "method",
        "reasonCode",
        "evidence",
    }:
        raise WorkerError("INVALID_MEASUREMENT_STATUS")
    return entry


def _absence_evidence(entry):
    evidence = entry["evidence"]
    if (
        not isinstance(evidence, dict)
        or set(evidence)
        != {"profileId", "inspectionCompleted", "scopeSupported", "detectedCount"}
        or not _identifier(evidence["profileId"])
    ):
        raise WorkerError("INVALID_MEASUREMENT_STATUS")
    if (
        type(evidence["inspectionCompleted"]) is not bool
        or type(evidence["scopeSupported"]) is not bool
        or type(evidence["detectedCount"]) is not int
        or evidence["detectedCount"] < 0
    ):
        raise WorkerError("INVALID_MEASUREMENT_STATUS")
    # Worker checks completeness. Approval of this profile and PASS remain BE109's responsibility.
    return (
        evidence["inspectionCompleted"]
        and evidence["scopeSupported"]
        and evidence["detectedCount"] == 0
    )


def _feature_complete(value):
    entry, number = _status_entry(value["measurementStatus"]), value["minFeatureMm"]
    state = entry["state"]
    if state in ("FAILED", "NOT_RUN"):
        # 형식이 맞는 미측정은 재시도해도 같은 결과라 완결된 결과로 저장한다. 판정은 BE가 미완료·검토로 (110 BE 합의)
        # 기한 초과(FEATURE_TIMEOUT 등)로 빠진 결과는 저장하되 재사용하지 않는다(reusable_result, MR !442 리뷰)
        _failed_feature(entry, number)
        return True
    if not _identifier(entry["method"]) or entry["reasonCode"] is not None:
        raise WorkerError("INVALID_MEASUREMENT_STATUS")
    if state == "MEASURED":
        return finite_number(number) and number > 0 and entry["evidence"] is None
    if state == "NONE_DETECTED" and number is None:
        return _absence_evidence(entry)
    raise WorkerError("INVALID_MEASUREMENT_STATUS")


def _failed_feature(entry, number):
    reason = entry["reasonCode"]
    if (
        number is not None
        or entry["evidence"] is not None
        or (entry["method"] is not None and not _identifier(entry["method"]))
        or not _reason_code(reason)
    ):
        raise WorkerError("INVALID_MEASUREMENT_STATUS")


def _face_id(value):
    return type(value) is int and 0 <= value <= 2147483647


def _vector(value):
    return (
        isinstance(value, list)
        and len(value) == 3
        and all(type(v) in (int, float) and math.isfinite(v) for v in value)
    )


def _witness(value):
    return (
        isinstance(value, dict)
        and set(value) == WITNESS_KEYS
        and _face_id(value["sourceFaceId"])
        and isinstance(value["hitFaceIds"], list)
        and len(value["hitFaceIds"])
        > 0  # 같은 거리 후보를 모두 보내므로 상한은 두지 않는다
        and all(_face_id(face) for face in value["hitFaceIds"])
        and all(_vector(value[k]) for k in ("pointMm", "direction", "hitPointMm"))
    )


def _excluded(value):
    return value is None or (
        isinstance(value, dict)
        and set(value) == {"minimumMm", "reasonCode", "witness"}
        and finite_number(value["minimumMm"])
        and value["minimumMm"] > 0
        and value["reasonCode"] == "NON_OPPOSING_NORMAL"
        and _witness(value["witness"])
    )


def _wall_local(value):
    """v2 국소 벽 두께. 미측정(NOT_RUN·FAILED)도 재시도하지 않고 완결된 결과로 저장한다 (108 BE 회신)"""
    status, number = value["measurementStatus"], value.get("wallLocalMinMm")
    if not isinstance(status, dict) or status["schemaVersion"] != 2:
        if number is not None:
            raise WorkerError("INVALID_MEASUREMENT_STATUS")
        return
    if "wallLocalMinMm" not in value:
        raise WorkerError("INCOMPLETE_MEASUREMENTS")
    entry = status["wallLocalMinMm"]
    if not isinstance(entry, dict) or set(entry) != WALL_KEYS:
        raise WorkerError("INVALID_MEASUREMENT_STATUS")
    if entry["state"] == "PROBED":
        valid = (
            _identifier(entry["method"])
            and entry["reasonCode"] is None
            and finite_number(number)
            and number > 0
            and _witness(entry["witness"])
        )
    else:
        valid = (
            entry["state"] in ("NOT_RUN", "FAILED")
            and number is None
            and entry["witness"] is None
            and (entry["method"] is None or _identifier(entry["method"]))
            and _reason_code(entry["reasonCode"])
        )
    if not valid or not _excluded(entry["excludedObservation"]):
        raise WorkerError("INVALID_MEASUREMENT_STATUS")


def _validate_scalars(value):
    if value["measuredTarget"] not in ("ORIGINAL", "REPAIRED") or value[
        "repairStatus"
    ] not in ("NOT_NEEDED", "SUCCEEDED", "FAILED"):
        raise WorkerError("INVALID_MEASUREMENTS")
    if (value["repairStatus"] == "SUCCEEDED") != (
        value["measuredTarget"] == "REPAIRED"
    ):
        raise WorkerError("INVALID_MEASUREMENTS")
    if any(value[k] is not None and type(value[k]) is not bool for k in BOOLEAN_FIELDS):
        raise WorkerError("INVALID_MEASUREMENTS")
    for key in NUMERIC_FIELDS:
        maximum = 1 if key == "overhangRatio" else None
        if value[key] is not None and not finite_number(value[key], maximum=maximum):
            raise WorkerError("INVALID_MEASUREMENTS")
    if (
        type(value["triangleCount"]) is not int
        or not 0 < value["triangleCount"] <= 2147483647
    ):
        raise WorkerError("INVALID_MEASUREMENTS")
    _validate_features(value.get("features"))


def _validate_features(features):
    if features is not None and (
        not isinstance(features, dict)
        or any(
            type(v) not in (int, float) or not finite_number(abs(v))
            for v in features.values()
        )
    ):
        raise WorkerError("INVALID_MEASUREMENTS")


PIN_STATE_MAX = 64
_PIN_REASON = re.compile(r"[A-Z][A-Z0-9_]{0,63}")
# 핀 분리 결과에 따라 값이 바뀌는 측정. 다시 분석해 채울 때 저장 값과 같아야 한다
PIN_DEPENDENT_FIELDS = (
    "wallThicknessP01Mm",
    "wallLocalMinMm",
    "minFeatureMm",
    "measurementStatus",
)


def pin_split(value: dict) -> dict | None:
    """BE가 MIN_FEATURE 동의에 쓰는 핀 분리 요약 (docs/ai/318, S15P31D110-331).

    진단값이라 모양이 다르면 분석을 실패시키지 않고 null로 둔다(BE는 지금처럼 동의를 받는다).
    처음 보는 상태 이름은 그대로 저장하고 해석은 BE가 한다.
    reasonCode·p01Reason은 국소 벽·P01 핀 분리를 포기한 사유다. 시간·후보 상한이면 BE가
    운영자 검토(COMPLEX_MODEL)로 보낸다. 코드 모양이 아니면 그 값만 null로 둔다.
    """
    diagnostics = value.get("analysisDiagnostics")
    split = diagnostics.get("pinSplit") if isinstance(diagnostics, dict) else None
    if not isinstance(split, dict):
        return None
    state, p01, width = (
        split.get(k) for k in ("state", "p01State", "minimumPinWidthMm")
    )
    if any(
        s is not None and (not isinstance(s, str) or not 0 < len(s) <= PIN_STATE_MAX)
        for s in (state, p01)
    ):
        return None
    if width is not None and not (finite_number(width) and width > 0):
        return None
    reason, p01_reason = (
        code if isinstance(code, str) and _PIN_REASON.fullmatch(code) else None
        for code in (split.get("reasonCode"), split.get("p01Reason"))
    )
    return {
        "state": state,
        "p01State": p01,
        "minimumPinWidthMm": width,
        "reasonCode": reason,
        "p01Reason": p01_reason,
    }


MESH_ERROR_COUNTS = (
    "boundaryEdgeCount",
    "holeCount",
    "nonManifoldEdgeCount",
    "nonManifoldVertexCount",
)
SELF_INTERSECTION_STATES = ("FOUND", "NONE", "NOT_CHECKED")


def mesh_errors(value: dict) -> dict | None:
    """운영자 MESH_ERROR 세부에 쓰는 메시 오류 개수 (docs/ai/422, S15P31D110-435).

    진단값이라 모양이 다르면 분석을 실패시키지 않고 null로 둔다(BE는 개수 없이 지금처럼 보인다).
    교차 면 한 쌍·위치는 FOUND일 때만 남긴다.
    """
    diagnostics = value.get("analysisDiagnostics")
    errors = diagnostics.get("meshErrors") if isinstance(diagnostics, dict) else None
    if not isinstance(errors, dict):
        return None
    counts = {key: errors.get(key) for key in MESH_ERROR_COUNTS}
    if any(type(n) is not int or n < 0 for n in counts.values()):
        return None
    state = errors.get("selfIntersection")
    if state not in SELF_INTERSECTION_STATES:
        return None
    pair, point = (
        errors.get("selfIntersectionPair"),
        errors.get("selfIntersectionPointMm"),
    )
    if state == "FOUND":
        if not (
            isinstance(pair, list)
            and len(pair) == 2
            and all(type(i) is int and i >= 0 for i in pair)
            and isinstance(point, list)
            and len(point) == 3
            and all(finite_number(x, minimum=-math.inf) for x in point)
        ):
            return None
    else:
        pair, point = None, None
    return {
        **counts,
        "selfIntersection": state,
        "selfIntersectionPair": pair,
        "selfIntersectionPointMm": point,
    }


def validate_measurements(value: object) -> dict:
    if not isinstance(value, dict) or not REQUIRED.issubset(value):
        raise WorkerError("INCOMPLETE_MEASUREMENTS")
    if value.get("quoteReady") is False or value.get("status") == "BASIC_MEASURED":
        raise WorkerError("INCOMPLETE_MEASUREMENTS")
    _validate_scalars(value)
    if value["repairStatus"] == "FAILED":
        if value["volumeMm3"] is not None or value["measuredTarget"] != "ORIGINAL":
            raise WorkerError("INVALID_MEASUREMENTS")
        if value["measurementStatus"] is not None:
            _feature_complete(value)
        _wall_local(value)
        return value
    _require_complete(value)
    _wall_local(value)
    _validate_orientations(value)
    return value


# 제작 검사 측정이라 사유가 있으면 비어 있어도 저장한다. BE가 판정 없이 운영자 확인으로 보내고 가격은 먼저 낸다
# (불확실한 DFM은 운영자 확인, 2026-11-17). 형상·가격 값(크기·부피·면적·방향·닫힘·다양체)은 그대로 필수다
OPTIONAL_INSPECTION_BOOLEANS = ("hasSelfIntersection", "hasEnclosedCavity")


def _require_complete(value):
    required = [k for k in BOOLEAN_FIELDS if k not in OPTIONAL_INSPECTION_BOOLEANS]
    if not _bbox(value["bboxMm"]) or any(value[k] is None for k in required):
        raise WorkerError("INCOMPLETE_MEASUREMENTS")
    if value["hasEnclosedCavity"] is None and not _diagnostic_reason(
        value, "cavityReason"
    ):
        raise WorkerError("INCOMPLETE_MEASUREMENTS")
    # 자기 교차를 모르면 닫힌 다양체일 때만(부피를 믿을 수 있을 때만) 저장한다
    if value["hasSelfIntersection"] is None and not (
        value["isWatertight"] is True and value["isManifold"] is True
    ):
        raise WorkerError("INCOMPLETE_MEASUREMENTS")
    if (
        any(
            value[k] is None or value[k] <= 0
            for k in ("volumeMm3", "surfaceAreaMm2")
        )
        or value["overhangRatio"] is None
        or not _feature_complete(value)
        or not _p01_complete(value)
    ):
        raise WorkerError("INCOMPLETE_MEASUREMENTS")


# 서버가 바쁘면 달라질 수 있는 사유(단계 시간·메모리 상한, 전체 기한). 다시 분석하면 측정될 수 있다
RESOURCE_LIMIT_SUFFIXES = (
    "_TIME_LIMIT",
    "_TIMEOUT",
    "_MEMORY_LIMIT",
    "_MEMORY_ESTIMATE_LIMIT",
    "_DEADLINE_EXCEEDED",
)


def reusable_result(value: dict) -> bool:
    """같은 분석 키의 다음 작업(재업로드·운영자 재분석)이 그대로 다시 써도 되는 결과인지 (MR !442 리뷰).

    - 시간·메모리 상한으로 빠진 측정이 있으면 다시 쓰지 않는다. 다시 분석하면 측정될 수 있다.
    - 벽 두께(P01)·내부 빈 공간·자기 교차가 비어 있고 그 사유가 analysisDiagnostics에만 있으면 다시 쓰지 않는다.
      DB 행에는 analysisDiagnostics가 없어 재사용할 때 validate_measurements를 통과하지 못한다.
    """
    if _has_resource_reason(value.get("measurementStatus")) or _has_resource_reason(
        value.get("analysisDiagnostics")
    ):
        return False
    if value["repairStatus"] == "FAILED":
        return True
    if value["hasEnclosedCavity"] is None or value["hasSelfIntersection"] is None:
        return False
    if value["wallThicknessP01Mm"] is not None:
        return True
    # 행만으로 확인되는 P01 미측정(국소 벽 계산 범위 밖)은 지금처럼 다시 쓴다
    local = (value["measurementStatus"] or {}).get("wallLocalMinMm")
    return (
        isinstance(local, dict)
        and local.get("state") == "FAILED"
        and local.get("reasonCode") == "NUMERIC_RANGE_UNSUPPORTED"
    )


def _has_resource_reason(value):
    if isinstance(value, str):
        return value.endswith(RESOURCE_LIMIT_SUFFIXES)
    if isinstance(value, dict):
        return any(_has_resource_reason(v) for v in value.values())
    if isinstance(value, list):
        return any(_has_resource_reason(v) for v in value)
    return False


def _diagnostic_reason(value, key):
    diagnostics = value.get("analysisDiagnostics")
    reason = diagnostics.get(key) if isinstance(diagnostics, dict) else None
    return isinstance(reason, str) and 0 < len(reason) <= 64


def _p01_complete(value):
    p01 = value["wallThicknessP01Mm"]
    if p01 is not None:
        return p01 > 0
    # 사유가 있는 P01 미측정(여러 덩어리·계산 정밀도·마주 보는 벽 없음 등)은 재시도해도 같다.
    # 사유를 저장하고 BE가 판정 없이 운영자 확인으로 보낸다(가격은 먼저 낸다)
    status = value["measurementStatus"]
    local = status.get("wallLocalMinMm")
    if not (status["schemaVersion"] == 2 and isinstance(local, dict)):
        return False
    return _diagnostic_reason(value, "p01Reason") or (
        local.get("state") == "FAILED"
        and local.get("reasonCode") == "NUMERIC_RANGE_UNSUPPORTED"
    )


def _orientation_dimensions(bbox, code):
    x, y, z = (bbox[k] for k in ("x", "y", "z"))
    if code in ORIENTATIONS[:2]:
        return x, y, z
    if code in ORIENTATIONS[2:4]:
        return x, z, y
    return z, y, x


def _validate_orientation(row, value):
    if not isinstance(row, dict) or set(row) != {"code", "bboxMm", "overhangRatio"}:
        raise WorkerError("INVALID_ORIENTATIONS")
    code = row["code"]
    if (
        code not in ORIENTATIONS
        or not _bbox(row["bboxMm"])
        or not finite_number(row["overhangRatio"], maximum=1)
    ):
        raise WorkerError("INVALID_ORIENTATIONS")
    expected = _orientation_dimensions(value["bboxMm"], code)
    actual = tuple(row["bboxMm"][k] for k in ("x", "y", "z"))
    if actual != expected and (
        code == "ORIGINAL" or actual != (expected[1], expected[0], expected[2])
    ):
        raise WorkerError("INVALID_ORIENTATIONS")
    if code == "ORIGINAL" and row["overhangRatio"] != value["overhangRatio"]:
        raise WorkerError("INVALID_ORIENTATIONS")
    return code


def _validate_orientations(value):
    rows = value["orientations"]
    if not isinstance(rows, list) or len(rows) != 6:
        raise WorkerError("INCOMPLETE_MEASUREMENTS")
    codes = [_validate_orientation(row, value) for row in rows]
    if len(set(codes)) != 6:
        raise WorkerError("INVALID_ORIENTATIONS")


def artifact_path(directory: Path, path: object) -> Path | None:
    if path is None:
        return None
    if not isinstance(path, str) or not path:
        raise WorkerError("INVALID_ARTIFACT")
    candidate = (directory / path).resolve()
    if not candidate.is_relative_to(directory.resolve()) or not candidate.is_file():
        raise WorkerError("INVALID_ARTIFACT")
    return candidate


def row_measurements(row: dict) -> dict:
    def num(key):
        v = row[key]
        return float(v) if isinstance(v, Decimal) else v

    bbox = {axis: num(f"bbox_{axis}_mm") for axis in ("x", "y", "z")}
    return {
        "measuredTarget": row["measured_target"],
        "repairStatus": row["repair_status"],
        "bboxMm": bbox if any(v is not None for v in bbox.values()) else None,
        "orientations": row["orientations"],
        "volumeMm3": num("volume_mm3"),
        "surfaceAreaMm2": num("surface_area_mm2"),
        "overhangRatio": num("overhang_ratio"),
        "isWatertight": row["is_watertight"],
        "isManifold": row["is_manifold"],
        "hasSelfIntersection": row["has_self_intersection"],
        "triangleCount": row["triangle_count"],
        "wallThicknessP01Mm": num("wall_thickness_p01_mm"),
        "wallLocalMinMm": num("wall_local_min_mm"),
        "minFeatureMm": num("min_feature_mm"),
        "hasEnclosedCavity": row["has_enclosed_cavity"],
        "measurementStatus": row["measurement_status"],
        "outputStorageKey": row["output_storage_key"],
        "previewStorageKey": row["preview_storage_key"],
        "features": row["features"],
    }
