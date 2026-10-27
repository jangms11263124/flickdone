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


def claim(value=None, remaining=30):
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


def analyze(source: Path, unit, settings, directory: Path):
    if source.read_bytes() != b"input":
        raise ParseFailure("INVALID_FIXTURE_INPUT")
    return measurement()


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

    def ack(self, msg):
        self.acks.append(msg.ack_id)
