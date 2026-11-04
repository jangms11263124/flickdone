"""명시적으로만 시작하는 CPU 워커. --check-config는 네트워크에 접근하지 않는다."""

import argparse
import logging
import signal
import threading

from analysis_worker.__main__ import run_loop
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
    args = parser.parse_args()
    if args.once and args.mode != "local":
        parser.error("--once requires --mode local")
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    for name in ("httpx", "httpcore", "boto3", "botocore", "psycopg"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    try:
        settings = Settings.from_env(mode=args.mode)
    except (WorkerError, ValueError):
        logging.error("INVALID_CPU_WORKER_CONFIG")
        return 2
    if args.check_config:
        logging.info("CPU_WORKER_CONFIG_VALID")
        return 0
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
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
    try:
        return run_loop(worker, queue, stop, local=args.mode == "local", once=args.once)
    finally:
        queue.close()
        storage.close()


if __name__ == "__main__":
    raise SystemExit(main())
