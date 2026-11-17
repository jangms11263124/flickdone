"""Validated queue envelopes and stable, non-sensitive execution errors."""

from dataclasses import dataclass
import hashlib
import json
import math
import secrets
import time
from uuid import UUID


class WorkerError(Exception):
    """Codes, rather than exception text, may be persisted or logged."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class LeaseLost(WorkerError):
    def __init__(self):
        super().__init__("LEASE_LOST")


class ParseFailure(WorkerError):
    """Only the analyzer may positively identify an unreadable input file."""


def uuid7() -> UUID:
    value = (int(time.time() * 1000) << 80) | (7 << 76)
    value |= secrets.randbits(12) << 64
    value |= (2 << 62) | secrets.randbits(62)
    return UUID(int=value)


def compact_json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def settings_hash(settings: dict) -> str:
    return hashlib.sha256(compact_json(settings).encode()).hexdigest()


@dataclass(frozen=True)
class AnalysisRequest:
    job_id: UUID
    file_id: UUID
    storage_key: str
    unit: str
    analyzer_version: str
    settings: dict
    settings_digest: str

    @classmethod
    def parse(cls, value: object):
        if not isinstance(value, dict) or set(value) != {
            "jobId",
            "fileId",
            "storageKey",
            "unit",
            "analyzerVersion",
            "settings",
            "settingsHash",
        }:
            raise WorkerError("INVALID_MESSAGE")
        try:
            job_id, file_id = UUID(value["jobId"]), UUID(value["fileId"])
            key, version, settings = (
                value["storageKey"],
                value["analyzerVersion"],
                value["settings"],
            )
            if (
                not isinstance(key, str)
                or not key.startswith("files/")
                or len(key) > 255
            ):
                raise ValueError
            if (
                value["unit"] not in {"MM", "INCH"}
                or not isinstance(version, str)
                or not 1 <= len(version) <= 32
            ):
                raise ValueError
            digest = value["settingsHash"]
            if not isinstance(settings, dict) or not settings or not _digest(digest):
                raise ValueError
            compact_json(settings)
        except (ValueError, TypeError, AttributeError, OverflowError) as exc:
            raise WorkerError("INVALID_MESSAGE") from exc
        return cls(
            job_id,
            file_id,
            key,
            value["unit"],
            version,
            settings,
            value["settingsHash"],
        )

    def payload(self) -> dict:
        return {
            "jobId": str(self.job_id),
            "fileId": str(self.file_id),
            "storageKey": self.storage_key,
            "unit": self.unit,
            "analyzerVersion": self.analyzer_version,
            "settings": self.settings,
            "settingsHash": self.settings_digest,
        }


@dataclass(frozen=True)
class Claim:
    request: AnalysisRequest
    attempt_id: UUID
    remaining: float
    file_format: str
    size_bytes: int
    deadline: float | None = None
    attempt: int | None = None  # 이번 점유가 몇 번째 시도인지(로그용)
    max_attempts: int | None = None  # 최대 시도 수(로그의 1/3회차 표시용)


def _digest(value):
    # JSONB may reorder settings keys. Verify the producer's hash against durable outbox in claim(),
    # rather than recomputing a different hash by serializing Python/JSONB key order.
    return (
        isinstance(value, str)
        and len(value) == 64
        and all(c in "0123456789abcdef" for c in value)
    )


def finite_number(value: object, *, minimum=0, maximum=None) -> bool:
    return (
        type(value) in (int, float)
        and math.isfinite(value)
        and value >= minimum
        and (maximum is None or value <= maximum)
    )


def analysis_key(digest: str, request: AnalysisRequest) -> str:
    identity = [digest, request.unit, request.analyzer_version, request.settings_digest]
    return hashlib.sha256(compact_json(identity).encode()).hexdigest()


def job_only_key(key: str, request: AnalysisRequest) -> str:
    """다음 작업이 재사용하면 안 되는 결과의 저장 키. 이 작업에만 묶여 reusable(key)로 찾히지 않는다 (MR !442 리뷰)."""
    return hashlib.sha256(compact_json([key, str(request.job_id)]).encode()).hexdigest()
