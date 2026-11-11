"""작업 흐름 로그 한 줄: `EVENT key=value ...` (Docker 출력 → Alloy → Loki).

값은 영문·숫자와 `_.:-`만 남긴다. 주소·이메일·고객 글·예외 원문이 섞여도 한 줄의 안전한 값으로
바뀐다. 예외는 원문 대신 코드·종류·워커 코드의 위치만 남긴다(연결 오류 원문에 주소가 섞인다).
"""

from contextlib import contextmanager
import logging
from pathlib import Path
import re
import time
import traceback

from .models import WorkerError

logger = logging.getLogger("worker.job")
_UNSAFE = re.compile(r"[^A-Za-z0-9_.:-]")
_PACKAGES = frozenset({"analysis_worker", "nl3d_worker"})


def _value(value):
    if value is None:
        return "-"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return f"{value:.2f}"
    return _UNSAFE.sub("_", str(value))[:64] or "-"


def _where(exc):
    """워커 패키지 안에서 예외가 지나간 마지막 위치(`nl3d_worker.service:57`)."""
    place = None
    for frame in traceback.extract_tb(exc.__traceback__):
        path = Path(frame.filename)
        if path.parent.name in _PACKAGES:
            place = f"{path.parent.name}.{path.stem}:{frame.lineno}"
    return place


def error_fields(exc):
    cause = exc.__cause__ or exc.__context__
    return {
        "code": exc.code if isinstance(exc, WorkerError) else None,
        "error": type(exc).__name__,
        "cause": type(cause).__name__ if cause is not None else None,
        "at": _where(exc),
    }


class JobLog:
    """같은 작업의 줄에 worker·job·attempt를 붙인다."""

    def __init__(self, **fields):
        self.fields = fields

    def bind(self, **fields):
        return JobLog(**self.fields, **fields)

    def log(self, level, event, **fields):
        values = {**self.fields, **fields}
        line = " ".join([event, *(f"{k}={_value(v)}" for k, v in values.items())])
        logger.log(level, "%s", line)

    def info(self, event, **fields):
        self.log(logging.INFO, event, **fields)

    def warning(self, event, **fields):
        self.log(logging.WARNING, event, **fields)

    def error(self, event, **fields):
        self.log(logging.ERROR, event, **fields)

    @contextmanager
    def stage(self, name, **fields):
        started = time.monotonic()
        self.info("STAGE_STARTED", stage=name, **fields)
        try:
            yield
        except BaseException:
            self.warning("STAGE_FAILED", stage=name, seconds=since(started))
            raise
        self.info("STAGE_FINISHED", stage=name, seconds=since(started))


def since(started):
    return time.monotonic() - started
