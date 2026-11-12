"""Pull 워커 연결 설정. 값·접속 정보는 예외 문자열에 담지 않는다."""

from dataclasses import dataclass, field
import os
from pathlib import Path
import re
import socket
from urllib.parse import urlsplit

from .settings import GpuPaths, chosen_gpus


class ConfigurationError(Exception):
    def __init__(self):
        super().__init__("GPU_WORKER_CONFIG_INVALID")


def safe_url(value, *, api=False):
    try:
        if not isinstance(value, str) or any(ord(c) <= 32 for c in value):
            raise ValueError()
        parsed = urlsplit(value)
        _ = parsed.port
        if (
            not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.fragment
            or parsed.scheme not in {"http", "https"}
            or (
                parsed.scheme == "http"
                and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}
            )
            or (api and (parsed.query or parsed.path.rstrip("/") != "/api/v1"))
        ):
            raise ValueError()
        return value.rstrip("/") if api else value
    except (ValueError, TypeError):
        raise ConfigurationError() from None


@dataclass(frozen=True)
class WorkerConfig:
    base_url: str = field(repr=False)
    token: str = field(repr=False)
    worker_id: str
    directory: Path
    log_file: Path | None = None

    @classmethod
    def from_env(cls, env=None):
        env = os.environ if env is None else env
        try:
            chosen_gpus(env)
            GpuPaths.from_env(
                env
            )  # 경로 형식·필수 키만. 존재 확인/모델 적재는 실제 시작 때 한다.
            base = safe_url(env.get("NL3D_GPU_API_BASE_URL", ""), api=True)
            token = env.get("NL3D_GPU_WORKER_TOKEN", "")
            if not re.fullmatch(r"svc_[A-Za-z0-9_-]+", token):
                raise ValueError()
            worker_id = (
                env.get("NL3D_GPU_WORKER_ID")
                or f"{socket.gethostname()}-{os.getpid()}"[:64]
            )
            if not 1 <= len(worker_id) <= 64 or any(ord(c) < 32 for c in worker_id):
                raise ValueError()
            directory = env.get("NL3D_GPU_WORK_DIR", "").strip()
            if not directory:
                raise ValueError()
            # 수집기가 읽을 구조화 로그 파일. 비우면 표준 출력에만 쓴다.
            log_file = env.get("NL3D_GPU_LOG_FILE", "").strip()
            log_path = Path(log_file).expanduser() if log_file else None
            if log_path and not log_path.is_absolute():
                raise ValueError()
            return cls(
                base,
                token,
                worker_id,
                Path(directory).expanduser().resolve(),
                log_path.resolve() if log_path else None,
            )
        except Exception:
            raise ConfigurationError() from None
