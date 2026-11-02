"""Measurement plug-in entry: analyze(path, unit, settings, workdir[, *, remaining_seconds]) -> dict."""

import importlib
import inspect
import json
from pathlib import Path
import sys
import time

from .models import ParseFailure, compact_json
from .process import MAX_RESULT_BYTES, MIN_ANALYZER_SECONDS


class TimeExhausted(Exception):
    pass


def _accepts_remaining(function):
    """Older 4-argument analyzers (AI probes, 104) are still called without it."""
    try:
        parameters = inspect.signature(function).parameters.values()
    except (TypeError, ValueError):  # 서명을 읽을 수 없으면 예전 방식으로 부른다
        return False
    return any(
        p.name == "remaining_seconds" or p.kind is inspect.Parameter.VAR_KEYWORD
        for p in parameters
    )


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
    except Exception:
        # Original exceptions may include input names, environment values or model outputs.
        result = compact_json({"error": "EXECUTION_FAILED"})
    Path(sys.argv[2]).write_text(result, encoding="utf-8")


if __name__ == "__main__":
    main()
