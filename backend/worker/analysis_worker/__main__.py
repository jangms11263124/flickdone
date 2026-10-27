"""Explicitly start a configured Pull worker; never starts with NestJS tests."""

import argparse
import logging
import signal
import threading

from .config import Settings
from .local import LocalSubscription
from .models import WorkerError
from .pubsub import KakaoSubscription
from .repository import JobRepository
from .service import AnalysisWorker
from .storage import ObjectStorage


def process_messages(worker, queue, stop):
    for message in queue.pull():
        if stop.is_set():
            break
        outcome = worker.handle(message)
        logging.info("JOB_%s", outcome)


def run_loop(worker, queue, stop, *, local, once):
    while not stop.is_set():
        try:
            process_messages(worker, queue, stop)
        except Exception:
            logging.error("WORKER_CYCLE_FAILED")
            if once:
                return 1
            stop.wait(5)
        if once:
            break
        if local:
            stop.wait(1)
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-config", action="store_true")
    parser.add_argument("--mode", choices=("pubsub", "local"), default="pubsub")
    parser.add_argument(
        "--once", action="store_true", help="Local mode: one polling cycle"
    )
    args = parser.parse_args()
    if args.once and args.mode != "local":
        parser.error("--once requires --mode local")
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    # Third-party HTTP/DB loggers must never emit credential-bearing URLs or headers.
    for name in ("httpx", "httpcore", "boto3", "botocore", "psycopg"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    try:
        settings = Settings.from_env(mode=args.mode)
    except (WorkerError, ValueError):
        logging.error("INVALID_WORKER_CONFIG")
        return 2
    if args.check_config:
        logging.info("WORKER_CONFIG_VALID")
        return 0
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    repository = JobRepository(settings.database_url)
    queue = (
        LocalSubscription(repository, settings.analyzer_version)
        if args.mode == "local"
        else KakaoSubscription(settings)
    )
    storage = ObjectStorage(settings)
    worker = AnalysisWorker(
        repository,
        queue,
        storage,
        settings.analyzer,
        settings.analyzer_version,
    )
    try:
        return run_loop(worker, queue, stop, local=args.mode == "local", once=args.once)
    finally:
        queue.close()
        storage.close()


if __name__ == "__main__":
    raise SystemExit(main())
