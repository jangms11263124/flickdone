"""Trusted analyzer module in a disposable child process; no shell or remote code."""

import json
import os
from pathlib import Path
import subprocess
import sys

from .models import ParseFailure, WorkerError, compact_json

MAX_RESULT_BYTES = 1024 * 1024


def run_analyzer(
    analyzer, source: Path, claim, directory: Path, lease, remaining_seconds=None
):
    request_path, result_path = directory / "request.json", directory / "result.json"
    request = {
        "analyzer": analyzer,
        "source": str(source),
        "unit": claim.request.unit,
        "settings": claim.request.settings,
        "analyzerVersion": claim.request.analyzer_version,
        "directory": str(directory),
    }
    # 측정 함수가 쓸 수 있는 시간. 설정이 아니므로 분석 키·settingsHash에 들어가지 않는다
    if remaining_seconds is not None:
        request["remainingSeconds"] = remaining_seconds
    request_path.write_text(compact_json(request), encoding="utf-8")
    # Exclude DB, cloud and Qwen secrets from the measurement process.
    env = {
        key: value
        for key, value in os.environ.items()
        if key
        in {
            "PATH",
            "SYSTEMROOT",
            "WINDIR",
            "TEMP",
            "TMP",
            "PYTHONPATH",
            "VIRTUAL_ENV",
            "LD_LIBRARY_PATH",
            "OMP_NUM_THREADS",
            "OPENBLAS_NUM_THREADS",
        }
    }
    command = [
        sys.executable,
        "-m",
        "analysis_worker.child",
        str(request_path),
        str(result_path),
    ]
    with subprocess.Popen(
        command,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env,
        shell=False,
    ) as process:
        try:
            while True:
                lease.check()
                try:
                    process.wait(timeout=0.2)
                    break
                except subprocess.TimeoutExpired:
                    continue
            lease.check()
        finally:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)
    if (
        process.returncode != 0
        or not result_path.is_file()
        or result_path.stat().st_size > MAX_RESULT_BYTES
    ):
        raise WorkerError("ANALYZER_PROCESS_FAILED")
    try:
        result = json.loads(result_path.read_text(encoding="utf-8"))
    except (ValueError, OSError) as exc:
        raise WorkerError("INVALID_ANALYZER_RESULT") from exc
    if not isinstance(result, dict):
        raise WorkerError("INVALID_ANALYZER_RESULT")
    if result.get("error") == "PARSE_ERROR":
        raise ParseFailure("ANALYZER_PARSE_ERROR")
    if "error" in result:
        raise WorkerError("ANALYZER_EXECUTION_FAILED")
    if result.get("analyzerVersion") != claim.request.analyzer_version:
        raise WorkerError("ANALYZER_VERSION_MISMATCH")
    return result
