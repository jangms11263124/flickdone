"""Explicitly start a configured Pull worker; never starts with NestJS tests."""

import argparse
import logging
import signal
import threading

from .config import Settings
from .models import WorkerError
from .pubsub import KakaoSubscription
from .repository import JobRepository
from .service import AnalysisWorker
from .storage import ObjectStorage


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-config", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    # Third-party HTTP/DB loggers must never emit credential-bearing URLs or headers.
    for name in ("httpx", "httpcore", "boto3", "botocore", "psycopg"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    try:
        settings = Settings.from_env()
    except (WorkerError, ValueError):
        logging.error("INVALID_WORKER_CONFIG")
        return 2
    if args.check_config:
        logging.info("WORKER_CONFIG_VALID")
        return 0
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    queue, storage = KakaoSubscription(settings), ObjectStorage(settings)
    worker = AnalysisWorker(
        JobRepository(settings.database_url),
        queue,
        storage,
        settings.analyzer,
        settings.analyzer_version,
    )
    try:
        while not stop.is_set():
            try:
                for message in queue.pull():
                    if stop.is_set():
                        break
                    outcome = worker.handle(message)
                    logging.info("JOB_%s", outcome)
            except Exception:
                logging.error("WORKER_CYCLE_FAILED")
                stop.wait(5)
    finally:
        queue.close()
        storage.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
