"""형상 분석과 별도 구독을 쓰며 접속 정보는 환경변수로만 받는다."""

from dataclasses import dataclass
import os
import re

from analysis_worker.config import (
    Settings as ConnectionSettings,
    endpoint,
    require_local_database,
)
from analysis_worker.models import WorkerError
from nl3d_cpu import STAGE_VERSION

# 자식 RSS 기본·최대값. 컨테이너 한도(infra/compose.worker.yml 8g)에서 부모 몫 약 1GiB를 남긴다
RSS_LIMIT_MIB = 7168


@dataclass(frozen=True)
class Settings:
    connection: ConnectionSettings
    mode: str
    attempt_seconds: int = 600
    rss_limit_bytes: int = RSS_LIMIT_MIB * 1024**2

    @classmethod
    def from_env(cls, *, mode="pubsub"):
        if mode not in {"pubsub", "local"}:
            raise WorkerError("INVALID_WORKER_MODE")
        names = (
            "DATABASE_URL",
            "STORAGE_ENDPOINT",
            "STORAGE_BUCKET",
            "STORAGE_ACCESS_KEY",
            "STORAGE_SECRET_KEY",
        )
        values = {key: os.environ.get(key, "").strip() for key in names}
        if not all(values.values()):
            raise WorkerError("MISSING_WORKER_CONFIG")
        queue = {
            key: os.environ.get(key, "").strip()
            for key in (
                "PUBSUB_ENDPOINT",
                "PUBSUB_MODEL_JOB_SUBSCRIPTION_ID",
                "PUBSUB_ACCESS_KEY",
                "PUBSUB_SECRET_KEY",
            )
        }
        if mode == "local":
            require_local_database(values["DATABASE_URL"], allow_empty_environment=True)
        elif not all(queue.values()):
            raise WorkerError("MISSING_WORKER_CONFIG")
        subscription = queue["PUBSUB_MODEL_JOB_SUBSCRIPTION_ID"]
        if mode == "pubsub" and (
            not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", subscription)
            or subscription == os.environ.get("PUBSUB_SUBSCRIPTION_ID")
        ):
            raise WorkerError("INVALID_CPU_SUBSCRIPTION")
        seconds = int(os.environ.get("NL3D_WORKER_ATTEMPT_SECONDS") or "600")
        mib = int(os.environ.get("NL3D_WORKER_RSS_LIMIT_MIB") or RSS_LIMIT_MIB)
        if not 120 <= seconds <= 600 or not 256 <= mib <= RSS_LIMIT_MIB:
            raise WorkerError("INVALID_CPU_RESOURCE_LIMIT")
        connection = ConnectionSettings(
            values["DATABASE_URL"],
            endpoint(queue["PUBSUB_ENDPOINT"]) if mode == "pubsub" else "",
            subscription,
            queue["PUBSUB_ACCESS_KEY"],
            queue["PUBSUB_SECRET_KEY"],
            endpoint(values["STORAGE_ENDPOINT"]),
            values["STORAGE_BUCKET"],
            values["STORAGE_ACCESS_KEY"],
            values["STORAGE_SECRET_KEY"],
            os.environ.get("STORAGE_REGION") or "us-east-1",
            "nl3d_worker.child:analyze",
            STAGE_VERSION,
        )
        return cls(connection, mode, seconds, mib * 1024**2)
