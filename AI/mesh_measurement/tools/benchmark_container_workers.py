"""Test two independent resource-bounded containers; no production deployment.

Run from the host with an explicit absolute Docker executable path. The image
must already exist locally. No environment file, network or DB is exposed.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import time
from uuid import uuid4

from tools.benchmark_worker_capacity import passed

IMAGE = "orinu-spatial-worker-check:170"
MEMORY_BYTES = 5 * 1024**3
WORK_DIR = "/work"


def parse_record(stdout):
    for line in reversed(stdout.splitlines()):
        if line.startswith("{"):
            try:
                value = json.loads(line)
            except ValueError:
                continue
            if isinstance(value, dict) and "completed" in value:
                return value
    return {"completed": False, "errorType": "NO_RESULT_RECORD"}


def command(docker, repo, source, name):
    relative = source.resolve().relative_to(repo.resolve()).as_posix()
    return [
        str(docker),
        "run",
        "--rm",
        "--pull=never",
        "--name",
        name,
        "--cpus=2",
        "--memory=5g",
        "--memory-swap=5g",
        "--network=none",
        "-e",
        "OMP_NUM_THREADS=2",
        "-e",
        "OPENBLAS_NUM_THREADS=2",
        # 임시 파일과 결과는 컨테이너 전용 256MiB tmpfs(/work)에만 쓴다.
        "-e",
        f"TMPDIR={WORK_DIR}",
        "--mount",
        f"type=bind,source={repo.resolve()},target=/workspace,readonly",
        "--tmpfs",
        f"{WORK_DIR}:rw,size=256m",
        IMAGE,
        "python",
        "tools/benchmark_spatial_worker.py",
        "--source",
        f"/workspace/{relative}",
        "--output",
        f"{WORK_DIR}/result.json",
    ]


def execute(docker, repo, source):
    name = f"orinu-170-probe-{uuid4().hex}"
    started = time.monotonic()
    timed_out = False
    try:
        run = subprocess.run(
            command(docker, repo, source, name),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=420,
            check=False,
        )
        record = parse_record(run.stdout)
        exit_code = run.returncode
    except subprocess.TimeoutExpired:
        timed_out = True
        record = {"completed": False, "errorType": "CONTAINER_DEADLINE"}
        exit_code = None
    finally:
        if timed_out:
            # Only this invocation's UUID-named disposable test container.
            subprocess.run(
                [str(docker), "rm", "-f", name],
                capture_output=True,
                timeout=15,
                check=False,
            )
    return {
        "exitCode": exit_code,
        "wallSecondsIncludingDocker": time.monotonic() - started,
        "result": record,
    }


def summarize(jobs, elapsed):
    peaks = [job["result"].get("cgroupMemory", {}).get("peakBytes") for job in jobs]
    return {
        "scope": "Two independent geometry-child containers; no Pull/DB/cloud integration",
        "planned": 2,
        "executed": len(jobs),
        "passed": sum(job["exitCode"] == 0 and passed(job["result"]) for job in jobs),
        "wallSecondsIncludingDocker": elapsed,
        "perContainer": {
            "cpuQuota": 2,
            "memoryBytes": MEMORY_BYTES,
            "swapBytes": 0,
            "ompThreads": 2,
            "openblasThreads": 2,
        },
        "sumIndividualPeaksUpperBoundBytes": sum(peaks)
        if len(peaks) == 2 and all(isinstance(value, int) for value in peaks)
        else None,
        "memoryMeaning": "Sum of individual maxima is an upper bound, not simultaneous group peak",
        "jobs": jobs,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--docker", type=Path, required=True)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--source", type=Path, action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not args.docker.is_absolute() or not args.docker.is_file():
        parser.error("Docker must be an existing absolute executable path")
    if args.output.exists() or len(args.source) != 2:
        parser.error("Output must be new and exactly two sources are required")
    try:
        for source in args.source:
            source.resolve().relative_to(args.repo.resolve())
            if not source.is_file():
                raise ValueError
    except ValueError:
        parser.error("Sources must be existing files inside the repository")
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [
            pool.submit(execute, args.docker, args.repo, source)
            for source in args.source
        ]
        jobs = [future.result() for future in pending]
    report = summarize(jobs, time.monotonic() - started)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps(report, allow_nan=False))
    return 0 if report["passed"] == report["planned"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
