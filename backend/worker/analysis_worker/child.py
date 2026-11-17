"""Measurement plug-in entry: analyze(path, unit, settings, workdir[, *, remaining_seconds, progress]) -> dict."""

import importlib
import inspect
import json
from pathlib import Path
import re
import sys
import time
import traceback

from .models import ParseFailure, compact_json
from .process import MAX_RESULT_BYTES, MIN_ANALYZER_SECONDS

# 실패 원인으로 넘기는 값은 상수 코드·예외 종류·코드 위치뿐이다(예외 원문에는 입력 이름·환경값이 섞인다)
_CODE = re.compile(r"[A-Z][A-Z0-9_]{0,63}")
_PACKAGES = frozenset({"analysis_worker", "mesh_measurement"})
MAX_PROGRESS_EVENTS = 200


class TimeExhausted(Exception):
    pass


def _accepts(function, name, *, var_keyword=True):
    """Older 4-argument analyzers (AI probes, 104) are still called without it."""
    try:
        parameters = inspect.signature(function).parameters.values()
    except (TypeError, ValueError):  # 서명을 읽을 수 없으면 예전 방식으로 부른다
        return False
    return any(
        p.name == name or (var_keyword and p.kind is inspect.Parameter.VAR_KEYWORD)
        for p in parameters
    )


def _accepts_remaining(function):
    return _accepts(function, "remaining_seconds")


def _accepts_progress(function):
    # **options로 받는 함수는 알림 객체를 결과에 담을 수 있어 이름으로 받을 때만 넘긴다
    return _accepts(function, "progress", var_keyword=False)


def failure_detail(exc):
    """분석기 예외를 로그에 남길 수 있는 값으로 줄인다 (S15P31D110-436)."""
    code = getattr(exc, "code", None)
    if not isinstance(code, str) or not _CODE.fullmatch(code):
        code = None
    place, library = None, None
    for frame in traceback.extract_tb(exc.__traceback__):
        path = Path(frame.filename)
        if path.parent.name == "analysis_worker" and path.stem == "child":
            continue  # 측정 함수를 부른 자리라 원인 위치가 아니다
        if path.parent.name in _PACKAGES:
            place = f"{path.parent.name}.{path.stem}:{frame.lineno}"
            library = None
        elif library is None and "site-packages" in path.parts:
            # 우리 코드가 마지막으로 부른 외부 라이브러리 이름(numpy, open3d 등)
            index = path.parts.index("site-packages")
            if index + 1 < len(path.parts):
                library = Path(path.parts[index + 1]).stem.split("-")[0]
    return {
        "code": code,
        "exception": type(exc).__name__[:64],
        "at": place,
        "library": library if library and re.fullmatch(r"\w{1,32}", library) else None,
    }


class ProgressFile:
    """단계 진행을 한 줄 JSON으로 덧붙인다. 부모가 같은 파일을 읽어 로그로 낸다."""

    def __init__(self, path):
        self.path, self.count = Path(path), 0

    def __call__(self, event):
        if self.count >= MAX_PROGRESS_EVENTS or not isinstance(event, dict):
            return
        self.count += 1
        try:
            with self.path.open("a", encoding="utf-8") as stream:
                stream.write(compact_json(event) + "\n")
        except (OSError, TypeError, ValueError):
            # 알림을 못 써도 측정은 계속한다(로그만 빠진다)
            pass


def main():
    request = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    try:
        module_name, function_name = request["analyzer"].split(":", 1)
        module = importlib.import_module(module_name)
        if getattr(module, "ANALYZER_VERSION", None) != request["analyzerVersion"]:
            raise ValueError("analyzer version mismatch")
        function = getattr(module, function_name)
        options = {}
        if "deadline" in request:
            # 호출 직전에 잰다 → 파이썬 시작·모듈 불러오기에 쓴 시간이 빠진다
            remaining = request["deadline"] - time.monotonic()
            if remaining < MIN_ANALYZER_SECONDS:
                raise TimeExhausted
            if _accepts_remaining(function):
                options["remaining_seconds"] = remaining
        if "progress" in request and _accepts_progress(function):
            options["progress"] = ProgressFile(request["progress"])
        result = function(
            Path(request["source"]),
            request["unit"],
            request["settings"],
            Path(request["directory"]),
            **options,
        )
        result = compact_json(result)
        if len(result.encode()) > MAX_RESULT_BYTES:
            raise ValueError("analyzer output limit")
    except ParseFailure:
        result = compact_json({"error": "PARSE_ERROR"})
    except TimeExhausted:
        result = compact_json({"error": "TIME_EXHAUSTED"})
    except Exception as exc:
        # Original exceptions may include input names, environment values or model outputs.
        result = compact_json(
            {"error": "EXECUTION_FAILED", "detail": failure_detail(exc)}
        )
    Path(sys.argv[2]).write_text(result, encoding="utf-8")


if __name__ == "__main__":
    main()
