"""Trusted analyzer module in a disposable child process; no shell or remote code."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import sysconfig
import time

from .joblog import JobLog
from .models import ParseFailure, WorkerError, compact_json
from .process_memory import oom_kill_count, resident_bytes

MAX_RESULT_BYTES = 1024 * 1024
MESH_ANALYZER = "analysis_worker.mesh_analyzer:analyze"
MESH_MAX_RSS_BYTES = 5 * 1024**3  # provisional; hard cgroup cap belongs to deployment
# shortcut: 업로드·저장 여유는 고정값, 통합 시험에서 큰 출력 파일 업로드 시간을 재면 조정
ANALYZER_RESERVE_SECONDS = 60
# 이보다 짧으면 측정을 시작하지 않는다. 짧은 예산의 미측정이 성공으로 저장돼 같은 파일에 재사용되지 않게 (S15P31D110-219)
MIN_ANALYZER_SECONDS = 60
MAX_PROGRESS_BYTES = 64 * 1024
# 형상 분석 한 번의 최대 시간. 측정 단계 90초(분석기 MEASUREMENT_SECONDS) + 결과 파일 p99 86초 + 여유.
# 이 시간을 넘기는 모델은 거부하지 않고 운영자 검토(MODEL_TOO_COMPLEX)로 보낸다 (docs/ai/complex-model-review.md)
ANALYZER_HARD_SECONDS = 240
# 분석기 기한을 넘기고도 자식이 끝나지 않으면 이만큼 더 기다린 뒤 죽인다(시간 확인이 없는 단계 대비)
ANALYZER_KILL_GRACE_SECONDS = 30
# 측정을 끝까지 못 한 모델. 자기 교차 검사 상한(분석기 ANALYSIS_DIAGNOSTICS_INCOMPLETE)·분석 기한 초과·
# 부모가 죽인 경우다. BE는 실패 사유 대신 운영자 검토(COMPLEX_MODEL)로 보낸다
MODEL_TOO_COMPLEX = "MODEL_TOO_COMPLEX"
_COMPLEX_CODES = frozenset({"ANALYSIS_DIAGNOSTICS_INCOMPLETE"})
_COMPLEX_EXCEPTIONS = frozenset({"AnalysisDeadlineExceeded"})
# re.ASCII: \w를 [A-Za-z0-9_]로만 해석한다(유니코드 글자·숫자는 통과시키지 않는다)
_NAME = re.compile(r"[A-Za-z]\w{0,31}", re.ASCII)
_REASON = re.compile(r"[A-Za-z]\w{0,63}", re.ASCII)  # 사유 코드는 32자를 넘기도 한다


class ProgressReader:
    """자식이 덧붙인 단계 진행 줄을 읽어 바로 로그로 낸다 (S15P31D110-436).

    자식이 쓴 값은 이름 모양만 통과시키고 나머지는 버린다. 로그 값은 joblog가 한 번 더 거른다.
    """

    def __init__(self, path: Path, log):
        self.path, self.log = path, log
        self.offset, self.pending, self.stage = 0, b"", None

    def poll(self):
        try:
            with self.path.open("rb") as stream:
                stream.seek(self.offset)
                data = stream.read(MAX_PROGRESS_BYTES)
        except OSError:
            return
        self.offset += len(data)
        *lines, self.pending = (self.pending + data).split(b"\n")
        for line in lines:
            self._emit(line)

    def _emit(self, line):
        try:
            event = json.loads(line)
        except ValueError:
            return
        if not isinstance(event, dict):
            return
        stage, state = event.get("stage"), event.get("state")
        if not isinstance(stage, str) or not _NAME.fullmatch(stage):
            return
        if not isinstance(state, str) or not _NAME.fullmatch(state):
            return
        self.stage = stage if state == "STARTED" else None
        fields = {"stage": stage, "state": state}
        reason = event.get("reason")
        if isinstance(reason, str) and _REASON.fullmatch(reason):
            fields["reason"] = reason
        for key in ("seconds", "triangles"):
            value = event.get(key)
            if type(value) in (int, float):
                fields[key] = value
        if self.log is not None:
            self.log.info("ANALYZER_STAGE", **fields)


def _failure_detail(result, stage):
    """자식이 넘긴 실패 원인(상수 코드·예외 종류·위치)만 골라 붙인다. DB에는 저장하지 않는다."""
    raw = result.get("detail") if isinstance(result, dict) else None
    detail = {"stage": stage}
    if isinstance(raw, dict):
        for key, pattern in (
            ("code", r"[A-Z][A-Z0-9_]{0,63}"),
            ("exception", r"[A-Za-z_][A-Za-z0-9_]{0,63}"),
            ("at", r"[a-z_]+\.[a-z0-9_]+:\d{1,6}"),
            ("library", r"\w{1,32}"),
        ):
            value = raw.get(key)
            if isinstance(value, str) and re.fullmatch(pattern, value):
                detail[key] = value
    return detail


def _with_detail(exc, detail):
    if getattr(exc, "detail", None) is None:
        exc.detail = detail
    return exc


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
    kill_after=None,
    complex_failures=False,
):
    """kill_after: 이 time.monotonic() 시각을 넘기면 자식을 죽인다(형상 분석의 하드 상한).
    complex_failures: 측정을 끝까지 못 한 실패를 MODEL_TOO_COMPLEX로 낸다. 분석기가 하드 상한 전체를
    받았을 때만 켠다(대기로 시도 시간이 줄어 못 끝낸 것은 모델 탓이 아니다).
    말로 만들기 CPU 워커도 이 함수를 쓰므로 둘 다 기본은 꺼져 있다.
    """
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
    # 단계 진행 알림 파일. 설정이 아니므로 분석 키·settingsHash에 들어가지 않는다 (S15P31D110-436)
    progress_path = directory / "progress.jsonl"
    progress_path.unlink(
        missing_ok=True
    )  # 같은 폴더에서 다시 부르면 지난 줄을 다시 내지 않게
    request["progress"] = str(progress_path)
    # 말로 만들기 CPU 워커도 이 함수를 쓴다. 형상 분석 작업(claim.request)일 때만 단계 줄을 남긴다
    request_of = getattr(claim, "request", None)
    progress = ProgressReader(
        progress_path,
        JobLog(
            worker="analysis",
            job=request_of.job_id,
            attempt=getattr(claim, "attempt", None),
        )
        if hasattr(request_of, "job_id")
        else None,
    )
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
    try:
        return _run(
            command,
            env,
            result_path,
            lease,
            memory_limit_bytes,
            metrics,
            claim,
            progress,
            kill_after,
            complex_failures,
        )
    except WorkerError as exc:
        # 어느 분석 단계에서 멈췄는지 붙인다(메모리 상한·점유 끊김 포함)
        raise _with_detail(exc, {"stage": progress.stage})


def _complex_failure(result):
    detail = result.get("detail") if isinstance(result, dict) else None
    if not isinstance(detail, dict):
        return False
    return (
        detail.get("code") in _COMPLEX_CODES
        or detail.get("exception") in _COMPLEX_EXCEPTIONS
    )


def _memory_exceeded(process, memory_limit_bytes, metrics):
    try:
        rss = resident_bytes(process.pid)
        if metrics is not None:
            metrics["peakRssBytes"] = max(metrics.get("peakRssBytes", 0), rss)
        return rss > memory_limit_bytes
    except OSError as exc:
        # /proc may lose VmRSS just before waitpid can reap the
        # child. Confirm exit before treating that as a broken
        # counter; a still-running child remains fail-closed.
        try:
            process.wait(timeout=0.2)
        except subprocess.TimeoutExpired:
            raise WorkerError("ANALYZER_RESOURCE_CHECK_FAILED") from exc
        return False


def _watch(
    process,
    lease,
    memory_limit_bytes,
    metrics,
    progress,
    kill_after,
    complex_failures,
):
    """자식이 끝날 때까지 0.2초마다 진행·점유·하드 상한·메모리를 확인한다."""
    while True:
        progress.poll()
        lease.check()
        if kill_after is not None and time.monotonic() > kill_after:
            # finally가 자식을 죽인다. 대기로 줄어든 시도면 모델 탓이 아니라 시간 부족이다
            raise WorkerError(
                MODEL_TOO_COMPLEX if complex_failures else "ANALYSIS_TIME_EXHAUSTED"
            )
        if (
            memory_limit_bytes is not None
            and process.poll() is None
            and _memory_exceeded(process, memory_limit_bytes, metrics)
        ):
            raise WorkerError("ANALYZER_MEMORY_LIMIT")
        try:
            process.wait(timeout=0.2)
            return
        except subprocess.TimeoutExpired:
            continue


def _check_exit(process, result_path, oom_before):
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


def _read_result(result_path, claim, progress, complex_failures):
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
    if "error" in result and complex_failures and _complex_failure(result):
        raise _with_detail(
            WorkerError(MODEL_TOO_COMPLEX), _failure_detail(result, progress.stage)
        )
    if "error" in result:
        raise _with_detail(
            WorkerError("ANALYZER_EXECUTION_FAILED"),
            _failure_detail(result, progress.stage),
        )
    if result.get("analyzerVersion") != claim.request.analyzer_version:
        raise WorkerError("ANALYZER_VERSION_MISMATCH")
    return result


def _run(
    command,
    env,
    result_path,
    lease,
    memory_limit_bytes,
    metrics,
    claim,
    progress,
    kill_after=None,
    complex_failures=False,
):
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
            _watch(
                process,
                lease,
                memory_limit_bytes,
                metrics,
                progress,
                kill_after,
                complex_failures,
            )
            lease.check()
        finally:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)
            progress.poll()
    _check_exit(process, result_path, oom_before)
    return _read_result(result_path, claim, progress, complex_failures)
