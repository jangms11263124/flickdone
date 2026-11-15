"""Trusted analyzer module in a disposable child process; no shell or remote code."""

import json
import os
from pathlib import Path
import subprocess
import sys
import sysconfig

from .models import ParseFailure, WorkerError, compact_json
from .process_memory import oom_kill_count, resident_bytes

MAX_RESULT_BYTES = 1024 * 1024
MESH_ANALYZER = "analysis_worker.mesh_analyzer:analyze"
MESH_MAX_RSS_BYTES = 5 * 1024**3  # provisional; hard cgroup cap belongs to deployment
# shortcut: 업로드·저장 여유는 고정값, 통합 시험에서 큰 출력 파일 업로드 시간을 재면 조정
ANALYZER_RESERVE_SECONDS = 60
# 이보다 짧으면 측정을 시작하지 않는다. 짧은 예산의 미측정이 성공으로 저장돼 같은 파일에 재사용되지 않게 (S15P31D110-219)
MIN_ANALYZER_SECONDS = 60


def run_analyzer(
    analyzer,
    source: Path,
    claim,
    directory: Path,
    lease,
    deadline=None,
    *,
    memory_limit_bytes=None,
    metrics=None,
    direct_python=False,
):
    if memory_limit_bytes is None and analyzer == MESH_ANALYZER:
        memory_limit_bytes = MESH_MAX_RSS_BYTES
    if memory_limit_bytes is not None and (
        type(memory_limit_bytes) is not int or memory_limit_bytes <= 0
    ):
        raise ValueError("Positive memory limit required")
    # 112 splits its stage deadlines inside this budget; it never measures unbounded
    if analyzer == MESH_ANALYZER and deadline is None:
        raise ValueError("Mesh analyzer requires a parent deadline")
    request_path, result_path = directory / "request.json", directory / "result.json"
    request = {
        "analyzer": analyzer,
        "source": str(source),
        "unit": claim.request.unit,
        "settings": claim.request.settings,
        "analyzerVersion": claim.request.analyzer_version,
        "directory": str(directory),
    }
    # 측정을 끝내야 하는 time.monotonic() 시각. 같은 머신의 프로세스는 이 시계를 공유한다
    # (Linux CLOCK_MONOTONIC·Windows QPC). 설정이 아니므로 분석 키·settingsHash에 들어가지 않는다
    if deadline is not None:
        request["deadline"] = deadline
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
    # Windows venv 실행기는 별도 Python 자식을 띄운다. CPU 워커는 실제 계산 PID의
    # RSS·종료를 제어하도록 같은 버전의 기본 실행기에 현재 venv 패키지만 연결한다.
    # 기존 분석 워커의 실행 방식은 기본값으로 유지한다.
    if direct_python and os.name == "nt" and sys._base_executable != sys.executable:
        command = [
            sys._base_executable,
            "-c",
            "import runpy,site,sys;site.addsitedir(sys.argv.pop(1));runpy.run_module('analysis_worker.child',run_name='__main__')",
            sysconfig.get_path("purelib"),
            str(request_path),
            str(result_path),
        ]
    oom_before = oom_kill_count()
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
                if memory_limit_bytes is not None and process.poll() is None:
                    try:
                        rss = resident_bytes(process.pid)
                        if metrics is not None:
                            metrics["peakRssBytes"] = max(
                                metrics.get("peakRssBytes", 0), rss
                            )
                        exceeded = rss > memory_limit_bytes
                    except OSError as exc:
                        # /proc may lose VmRSS just before waitpid can reap the
                        # child. Confirm exit before treating that as a broken
                        # counter; a still-running child remains fail-closed.
                        try:
                            process.wait(timeout=0.2)
                        except subprocess.TimeoutExpired:
                            raise WorkerError("ANALYZER_RESOURCE_CHECK_FAILED") from exc
                        exceeded = False
                    if exceeded:
                        raise WorkerError("ANALYZER_MEMORY_LIMIT")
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
    if process.returncode == -9 and oom_before is not None:
        oom_after = oom_kill_count()
        if oom_after is not None and oom_after > oom_before:
            raise WorkerError("ANALYZER_MEMORY_LIMIT")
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
    if result.get("error") == "TIME_EXHAUSTED":
        raise WorkerError("ANALYSIS_TIME_EXHAUSTED")
    if "error" in result:
        raise WorkerError("ANALYZER_EXECUTION_FAILED")
    if result.get("analyzerVersion") != claim.request.analyzer_version:
        raise WorkerError("ANALYZER_VERSION_MISMATCH")
    return result
