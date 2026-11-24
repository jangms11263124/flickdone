"""명시적으로만 시작하는 CPU 워커. --check-config는 네트워크에 접근하지 않는다."""

import argparse
import logging

from analysis_worker.__main__ import run_loop, start_cli, stop_on_signals
from analysis_worker.joblog import JobLog
from analysis_worker.models import WorkerError
from analysis_worker.pubsub import KakaoSubscription
from analysis_worker.storage import ObjectStorage
from .config import Settings
from .local import LocalSubscription
from .repository import CpuRepository
from .service import CpuWorker


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("pubsub", "local"), default="pubsub")
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--check-config", action="store_true")
    # 작업 줄 앞의 한국어 설명은 nl3d_worker/korean.py가 만든다
    args = start_cli(parser)
    try:
        settings = Settings.from_env(mode=args.mode)
    except (WorkerError, ValueError):
        logging.error("INVALID_CPU_WORKER_CONFIG")
        return 2
    if args.check_config:
        logging.info("CPU_WORKER_CONFIG_VALID")
        return 0
    stop = stop_on_signals()
    repository = CpuRepository(
        settings.connection.database_url,
        local=args.mode == "local",
        attempt_seconds=settings.attempt_seconds,
    )
    queue = (
        LocalSubscription(repository)
        if args.mode == "local"
        else KakaoSubscription(settings.connection)
    )
    storage = ObjectStorage(settings.connection)
    worker = CpuWorker(
        repository, queue, storage, memory_limit_bytes=settings.rss_limit_bytes
    )
    log = JobLog(worker=worker.name)
    log.info(
        "WORKER_STARTED",
        mode=args.mode,
        stage_version=settings.connection.analyzer_version,
        concurrency=1,
        attempt_limit_s=settings.attempt_seconds,
        rss_limit_mib=settings.rss_limit_bytes // 1024**2,
    )
    code = 1
    try:
        code = run_loop(worker, queue, stop, local=args.mode == "local", once=args.once)
        return code
    finally:
        queue.close()
        storage.close()
        log.info("WORKER_STOPPED", exit_code=code)


if __name__ == "__main__":
    raise SystemExit(main())
