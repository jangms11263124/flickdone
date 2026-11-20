"""Synthetic execution fixtures, never an implementation of AI measurements."""

import base64
import hashlib
from pathlib import Path
from uuid import uuid4

from analysis_worker.models import (
    AnalysisRequest,
    Claim,
    ParseFailure,
    compact_json,
    settings_hash,
)
from analysis_worker.pubsub import Message

ANALYZER_VERSION = "worker-test-1"
SETTINGS = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}


def payload(**changes):
    value = {
        "jobId": str(uuid4()),
        "fileId": str(uuid4()),
        "storageKey": f"files/{uuid4().hex}.stl",
        "unit": "MM",
        "analyzerVersion": ANALYZER_VERSION,
        "settings": dict(SETTINGS),
        "settingsHash": settings_hash(SETTINGS),
    }
    return value | changes


def message(value=None):
    return Message(
        "test-ack", base64.b64encode(compact_json(value or payload()).encode()).decode()
    )


def claim(value=None, remaining=900):
    return Claim(
        AnalysisRequest.parse(value or payload()), uuid4(), remaining, "STL", 5
    )


def measurement():
    ratio = 0.0031415926535897933
    codes = ("ORIGINAL", "ROT_X_180", "ROT_X_90", "ROT_X_270", "ROT_Y_90", "ROT_Y_270")
    boxes = [
        (40, 20, 30),
        (40, 20, 30),
        (40, 30, 20),
        (40, 30, 20),
        (30, 20, 40),
        (30, 20, 40),
    ]
    return {
        "analyzerVersion": ANALYZER_VERSION,
        "measuredTarget": "ORIGINAL",
        "repairStatus": "NOT_NEEDED",
        "bboxMm": {"x": 40, "y": 20, "z": 30},
        "orientations": [
            {
                "code": code,
                "bboxMm": dict(zip(("x", "y", "z"), box)),
                "overhangRatio": ratio,
            }
            for code, box in zip(codes, boxes)
        ],
        "volumeMm3": 1000,
        "surfaceAreaMm2": 600,
        "overhangRatio": ratio,
        "isWatertight": True,
        "isManifold": True,
        "hasSelfIntersection": False,
        "triangleCount": 12,
        "wallThicknessP01Mm": 1.2,
        "minFeatureMm": 1,
        "hasEnclosedCavity": False,
        "measurementStatus": {
            "schemaVersion": 1,
            "minFeatureMm": {
                "state": "MEASURED",
                "method": "synthetic-test",
                "reasonCode": None,
                "evidence": None,
            },
        },
        "outputStorageKey": None,
        "previewStorageKey": None,
        "features": {"volume": 1000},
    }


def measurement_v2(state="PROBED"):
    """측정 상태 v2. 수치는 형식 예시이며 실제 측정값이 아니다."""
    value, probed = measurement(), state == "PROBED"
    value["wallLocalMinMm"] = 0.8 if probed else None
    value["measurementStatus"] = {
        "schemaVersion": 2,
        "minFeatureMm": value["measurementStatus"]["minFeatureMm"],
        "wallLocalMinMm": {
            "state": state,
            "method": "opposing-normal-ray",
            "reasonCode": None if probed else "LOCAL_WALL_FACE_LIMIT",
            "witness": witness() if probed else None,
            "excludedObservation": None,
        },
    }
    return value


def unmeasured_feature(state="NOT_RUN", base=None):
    """미세 피처 미측정. 형식이 맞으면 재시도 없이 저장한다 (docs/api.md 12.1, 110 BE 합의)"""
    value = base or measurement()
    value["minFeatureMm"] = None
    value["measurementStatus"]["minFeatureMm"] = {
        "state": state,
        "method": "synthetic-test",
        "reasonCode": "PARTIAL_FEATURE_SCOPE",
        "evidence": None,
    }
    return value


def with_pin_split(value, state="NOT_NEEDED"):
    """0.2.4 통합 분석이 내는 핀 분리 진단값을 붙인다 (docs/ai/318)"""
    value["analysisDiagnostics"] = {
        "pinSplit": {
            "state": state,
            "reasonCode": None,
            "pinFaceCount": 0,
            "minimumPinWidthMm": None,
            "p01State": "NOT_APPLIED",
        }
    }
    return value


MESH_ERRORS = {
    "boundaryEdgeCount": 8,
    "holeCount": 2,
    "nonManifoldEdgeCount": 1,
    "nonManifoldVertexCount": 0,
    "selfIntersection": "NONE",
    "selfIntersectionPair": None,
    "selfIntersectionPointMm": None,
}


def with_mesh_errors(value, errors=MESH_ERRORS):
    """통합 분석이 내는 메시 오류 개수 진단값을 붙인다 (docs/ai/422)"""
    diagnostics = value.setdefault("analysisDiagnostics", {})
    diagnostics["meshErrors"] = dict(errors)
    return value


def witness():
    return {
        "sourceFaceId": 12,
        "hitFaceIds": [34],
        "pointMm": [0, 0, 1],
        "direction": [0, 0, -1],
        "hitPointMm": [0, 0, 0.8],
    }


def analyze(source: Path, unit, settings, directory: Path):
    if source.read_bytes() != b"input":
        raise ParseFailure("INVALID_FIXTURE_INPUT")
    return measurement()


def budgeted_analyze(source, unit, settings, directory, *, remaining_seconds):
    """남은 시간을 받는 측정 함수(112 방식). 받은 값과 불린 시각을 결과에 담아 시험에서 본다"""
    import time

    return measurement() | {
        "remainingSeconds": remaining_seconds,
        "calledAt": time.monotonic(),
    }


class StageError(ValueError):
    """mesh_measurement.MeasurementError처럼 상수 code를 가진 분석기 예외."""

    def __init__(self, code, text):
        super().__init__(text)
        self.code = code


def staged_failure(source, unit, settings, directory, *, progress):
    """단계 진행을 알리다가 결과 파일 단계에서 코드가 있는 예외로 멈춘다 (S15P31D110-436)"""
    progress({"stage": "load", "state": "STARTED"})
    progress({"stage": "load", "state": "PASSED", "seconds": 0.25})
    progress({"stage": "cavity", "state": "NOT_RUN", "reason": "CAVITY_TIMEOUT"})
    progress({"stage": "artifacts", "state": "STARTED"})
    raise StageError("OUTPUT_PRECISION_LOSS", "customer@example.com 내 강아지 이름")


def staged_success(source, unit, settings, directory, *, progress):
    progress({"stage": "p01", "state": "STARTED"})
    progress({"stage": "p01", "state": "MEASURED", "seconds": 1.5})
    # 이름 모양이 아닌 값은 부모가 버린다
    progress({"stage": "bad stage=x", "state": "PASSED"})
    progress({"stage": "feature", "state": "NOT_RUN", "reason": "a=b c"})
    return measurement()


def options_analyze(source, unit, settings, directory, **options):
    return measurement() | {"options": options}


def incomplete_diagnostics(*_):
    """메시 검사(자기 교차)를 상한 안에 못 끝낸 분석기 (mesh_measurement ANALYSIS_DIAGNOSTICS_INCOMPLETE)."""
    raise StageError("ANALYSIS_DIAGNOSTICS_INCOMPLETE", "private text")


class AnalysisDeadlineExceeded(TimeoutError):
    """mesh_measurement.analysis_budget과 같은 이름의 예외(부모는 예외 종류 이름으로 구분한다)."""


def deadline_exceeded(*_):
    raise AnalysisDeadlineExceeded("ANALYSIS_DEADLINE_EXCEEDED")


def slow_analyze(*_):
    import time

    time.sleep(10)
    return measurement()


def parse_failure(*_):
    raise ParseFailure("PRIVATE_FILE_NAME_MUST_NOT_LEAK")


def crash(*_):
    raise ValueError("PRIVATE_SECRET_MUST_NOT_LEAK")


def basic_only(*_):
    return {
        "analyzerVersion": ANALYZER_VERSION,
        "status": "BASIC_MEASURED",
        "quoteReady": False,
    }


class FakeStorage:
    def __init__(self):
        self.uploads = []

    def download(self, key, path, size, checkpoint):
        checkpoint()
        path.write_bytes(b"input")
        return hashlib.sha256(b"input").hexdigest()

    def upload(self, key, path, checkpoint):
        checkpoint()
        self.uploads.append((key, path.read_bytes()))

    def exists(self, key):
        return None


class FakeQueue:
    def __init__(self):
        self.acks = []
        self.renewals = []

    def ack(self, msg):
        self.acks.append(msg.ack_id)

    def renew(self, msg):
        self.renewals.append(msg.ack_id)
