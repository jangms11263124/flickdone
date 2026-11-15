"""Two small analyses share memory; large jobs and memory retries run alone."""

from contextlib import contextmanager
import threading
import time

from .joblog import JobLog
from .models import WorkerError
from .process import MESH_ANALYZER, MESH_MAX_RSS_BYTES, run_analyzer

SMALL_FILE_BYTES = 10 * 1024**2
PARALLEL_RSS_BYTES = 2 * 1024**3


class AnalysisCapacity:
    def __init__(self, execute=run_analyzer):
        self.execute = execute
        self.condition = threading.Condition()
        self.active = 0
        self.exclusive = False
        self.waiting_exclusive = 0

    @contextmanager
    def slot(self, exclusive, lease, deadline):
        with self.condition:
            if exclusive:
                self.waiting_exclusive += 1
            try:
                while (
                    self.exclusive
                    or self.active >= 2
                    or (self.active > 0 if exclusive else self.waiting_exclusive > 0)
                ):
                    lease.check()
                    if deadline is not None and time.monotonic() >= deadline:
                        raise WorkerError("ANALYSIS_TIME_EXHAUSTED")
                    self.condition.wait(timeout=0.2)
                lease.check()
                if deadline is not None and time.monotonic() >= deadline:
                    raise WorkerError("ANALYSIS_TIME_EXHAUSTED")
                self.active += 1
                self.exclusive = exclusive
            finally:
                if exclusive:
                    self.waiting_exclusive -= 1
                self.condition.notify_all()
        try:
            yield
        finally:
            with self.condition:
                self.active -= 1
                self.exclusive = False
                self.condition.notify_all()

    def __call__(self, analyzer, source, claim, directory, lease, deadline):
        exclusive = analyzer != MESH_ANALYZER or claim.size_bytes > SMALL_FILE_BYTES
        try:
            with self.slot(exclusive, lease, deadline):
                return self.execute(
                    analyzer,
                    source,
                    claim,
                    directory,
                    lease,
                    deadline,
                    memory_limit_bytes=MESH_MAX_RSS_BYTES
                    if exclusive
                    else PARALLEL_RSS_BYTES,
                )
        except WorkerError as exc:
            if exclusive or exc.code != "ANALYZER_MEMORY_LIMIT":
                raise
        JobLog(worker="analysis", job=claim.request.job_id, attempt=claim.attempt).info(
            "JOB_MEMORY_FALLBACK",
            memory_mib=5120,
        )
        with self.slot(True, lease, deadline):
            return self.execute(
                analyzer,
                source,
                claim,
                directory,
                lease,
                deadline,
                memory_limit_bytes=MESH_MAX_RSS_BYTES,
            )
