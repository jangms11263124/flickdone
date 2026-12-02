"""Explicitly start a configured Pull worker; never starts with NestJS tests."""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import ExitStack, closing
import logging
import signal
import threading

from .config import Settings
from .capacity import AnalysisCapacity
from .joblog import JobLineFormatter, JobLog, error_fields
from .local import LocalSubscription
from .models import WorkerError
from .pubsub import KakaoSubscription
from .process import run_analyzer
from .repository import JobRepository
from .service import AnalysisWorker
from .storage import ObjectStorage


def process_messages(worker, queue, stop):
    for message in queue.pull():
        if stop.is_set():
            break
        worker.handle(message)  # 받음·완료·재시도·실패는 handle이 남긴다 (joblog)


def run_loop(worker, queue, stop, *, local, once):
    while not stop.is_set():
        try:
            process_messages(worker, queue, stop)
        except Exception as exc:
            # 예외 원문·스택은 남기지 않는다: 연결 오류 원문에 주소가 섞인다. 코드·종류·위치만.
            JobLog(worker=worker.name).error("WORKER_CYCLE_FAILED", **error_fields(exc))
            if once:
                return 1
            stop.wait(5)
        if once:
            break
        if local:
            stop.wait(1)
    return 0


def start_cli(parser):
    """두 워커(형상 분석·말로 만들기 CPU) 공통: 인수를 읽고 로그 줄 형식을 정한다."""
    args = parser.parse_args()
    if args.once and args.mode != "local":
        parser.error("--once requires --mode local")
    # 작업 줄은 앞에 한국어 설명이 붙는다. 나머지 줄 모양(LEVEL message)은 그대로 (S15P31D110-436)
    handler = logging.StreamHandler()
    handler.setFormatter(JobLineFormatter())
    logging.basicConfig(level=logging.INFO, handlers=[handler])
    # Third-party HTTP/DB loggers must never emit credential-bearing URLs or headers.
    for name in ("httpx", "httpcore", "boto3", "botocore", "psycopg"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    return args


def stop_on_signals():
    """SIGINT·SIGTERM을 받으면 켜지는 종료 신호. 두 워커가 같이 쓴다."""
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    return stop


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-config", action="store_true")
    parser.add_argument("--mode", choices=("pubsub", "local"), default="pubsub")
    parser.add_argument("--workers", type=int, choices=(1, 2), default=1)
    parser.add_argument(
        "--once", action="store_true", help="Local mode: one polling cycle"
    )
    args = start_cli(parser)
    try:
        settings = Settings.from_env(mode=args.mode)
    except (WorkerError, ValueError):
        logging.error("INVALID_WORKER_CONFIG")
        return 2
    if args.check_config:
        logging.info("WORKER_CONFIG_VALID")
        return 0
    stop = stop_on_signals()
    log = JobLog(worker="analysis")
    log.info(
        "WORKER_STARTED",
        mode=args.mode,
        analyzer=settings.analyzer_version,
        concurrency=args.workers,
    )
    code = 1
    try:
        with ExitStack() as resources:
            capacity = (
                AnalysisCapacity(analyzer=settings.analyzer, stop=stop)
                if args.workers == 2
                else None
            )
            workers = []
            for _ in range(args.workers):
                repository = JobRepository(settings.database_url)
                queue = resources.enter_context(
                    closing(
                        LocalSubscription(repository, settings.analyzer_version)
                        if args.mode == "local"
                        else KakaoSubscription(settings)
                    )
                )
                storage = resources.enter_context(closing(ObjectStorage(settings)))
                worker = AnalysisWorker(
                    repository,
                    queue,
                    storage,
                    settings.analyzer,
                    settings.analyzer_version,
                    execute=capacity if capacity is not None else run_analyzer,
                    capacity=capacity,
                )
                workers.append((worker, queue))
            with ThreadPoolExecutor(max_workers=args.workers) as pool:
                futures = [
                    pool.submit(
                        run_loop,
                        worker,
                        queue,
                        stop,
                        local=args.mode == "local",
                        once=args.once,
                    )
                    for worker, queue in workers
                ]
                code = 0
                try:
                    for future in as_completed(futures):
                        if future.result() != 0:
                            code = 1
                            stop.set()
                finally:
                    stop.set()
        return code
    finally:
        log.info("WORKER_STOPPED", exit_code=code)


if __name__ == "__main__":
    raise SystemExit(main())
