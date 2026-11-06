"""Run GPU jobs on this server without a notebook:

    python -m nl3d_gpu --job j1.json --job j2.json --out DIR

Loads the three models and the BiRefNet sidecar once (about 2.5 minutes), then runs the jobs in
order into DIR/<jobId>/ and writes DIR/<jobId>/job.json. A job file is
{"jobId", "kind": GENERATE|SHAPE_EDIT, "promptEn", "seed", "sourcePath"?, "sourceUnit"?}.
CUDA_VISIBLE_DEVICES must name the GPU to use (the server is shared). Paths come from
NL3D_GPU_* (settings.GpuPaths); the backends of settings.RUNTIME_ENV are set
unless the environment already has them. Exit code 75 after a CUDA error: start the
process again, as a service manager would; jobs that already have job.json are skipped.
"""

import argparse
import json
import os
from pathlib import Path
import sys
import time

from .bake import bake
from .cutout import Cutout
from .failures import classify, failure_record
from .host import ModelHost, gpu_state
from .loaders import server_loaders
from .pipeline import GpuJob, WorkerParts, run_job
from .render import BlenderRenderer
from .settings import RUNTIME_ENV, GpuPaths, chosen_gpus

RESTART_EXIT_CODE = 75


def read_job(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return GpuJob(
        job_id=data["jobId"],
        kind=data["kind"],
        prompt_en=data["promptEn"],
        seed=int(data["seed"]),
        source_path=Path(data["sourcePath"]) if data.get("sourcePath") else None,
        source_unit=data.get("sourceUnit", "MM"),
    )


def record_gpu_after(record):
    """Add the GPU state after the job, a diagnostic only: it is skipped after a CUDA error, and if
    it fails the job record is still written and a CUDA failure still restarts the worker."""
    if record["restartWorker"]:
        return
    try:
        record["gpuAfter"] = gpu_state()
    except Exception as error:
        failure = classify(error)
        record["gpuAfterFailure"] = failure_record(failure, error)
        record["restartWorker"] = failure.restart_worker


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def start_parts(directory):
    """일괄 실행과 Pull 워커가 공유하는 시작 순서. torch를 불러오기 전에 GPU·환경을 정한다."""
    gpus = chosen_gpus()
    for key, value in RUNTIME_ENV.items():
        os.environ.setdefault(key, value)
    paths = GpuPaths.from_env().check()
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    clock = time.perf_counter()
    stamp = time.strftime("%Y%m%dT%H%M%S")
    cutout = Cutout(
        paths.cutout_python, paths.birefnet_dir, directory / f"cutout_{stamp}.log"
    )
    try:
        host = ModelHost(server_loaders(paths))
        startup = {
            "seconds": round(time.perf_counter() - clock, 2),
            "cudaVisibleDevices": gpus,
            "cutout": cutout.ready,
            **host.loads,
            "gpu": gpu_state(),
        }
        return WorkerParts(host, cutout, BlenderRenderer(paths.blender), bake), startup
    except BaseException:
        cutout.close()
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(prog="nl3d_gpu")
    parser.add_argument("--job", required=True, action="append", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    jobs = [read_job(path) for path in args.job]
    pending = [j for j in jobs if not (args.out / j.job_id / "job.json").is_file()]
    if not pending:
        print("남은 작업 없음", flush=True)
        return 0
    stamp = time.strftime("%Y%m%dT%H%M%S")
    parts, startup = start_parts(args.out)
    try:
        write_json(args.out / f"startup_{stamp}.json", startup)
        print("워커 시작:", json.dumps(startup, ensure_ascii=False), flush=True)
        for job in pending:
            print(f"\n=== {job.job_id} [{job.kind}]", flush=True)
            folder = args.out / job.job_id
            record = run_job(
                job, folder, parts, on_stage=lambda s: print(" -", s, flush=True)
            )
            record_gpu_after(record)
            write_json(folder / "job.json", record)
            failure = record.get("failure", {})
            print(
                record["status"],
                failure.get("code", ""),
                record["totalSeconds"],
                "초",
                flush=True,
            )
            if record["restartWorker"]:
                print("CUDA 오류: 프로세스를 새로 시작해야 합니다.", flush=True)
                return RESTART_EXIT_CODE
    finally:
        parts.cutout.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
