"""Trusted analyzer module in a disposable child process; no shell or remote code."""

import json
import os
from pathlib import Path
import subprocess
import sys
import time

from .models import ParseFailure, WorkerError, compact_json
from .process_memory import resident_bytes

MAX_RESULT_BYTES = 1024 * 1024
MESH_ANALYZER = "analysis_worker.mesh_analyzer:analyze"
MESH_MAX_RSS_BYTES = 5 * 1024**3  # provisional; hard cgroup cap belongs to deployment


def run_analyzer(
    analyzer, source: Path, claim, directory: Path, lease, *, memory_limit_bytes=None
):
    lease.check()
    if memory_limit_bytes is None and analyzer == MESH_ANALYZER:
        memory_limit_bytes = MESH_MAX_RSS_BYTES
    if memory_limit_bytes is not None and (
        type(memory_limit_bytes) is not int or memory_limit_bytes <= 0
    ):
        raise ValueError("Positive memory limit required")
    deadline = getattr(lease, "deadline", None)
    if type(deadline) not in (int, float):
        deadline = getattr(claim, "deadline", None)
    if deadline is None and type(getattr(claim, "remaining", None)) in (int, float):
        deadline = time.monotonic() + claim.remaining
    if analyzer == MESH_ANALYZER and deadline is None:
        raise ValueError("Mesh analyzer requires a parent deadline")
    request_path, result_path = directory / "request.json", directory / "result.json"
    request_path.write_text(
        compact_json(
            {
                "analyzer": analyzer,
                "source": str(source),
                "unit": claim.request.unit,
                "settings": claim.request.settings,
                "analyzerVersion": claim.request.analyzer_version,
                "directory": str(directory),
                "execution": {
                    "deadlineMonotonic": deadline,
                    "remainingSeconds": (
                        max(0.0, deadline - time.monotonic())
                        if deadline is not None
                        else None
                    ),
                },
            }
        ),
        encoding="utf-8",
    )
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
                if memory_limit_bytes is not None and process.poll() is None:
                    try:
                        exceeded = resident_bytes(process.pid) > memory_limit_bytes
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
