"""Admit before claiming; retries run alone with a fresh attempt budget."""

from contextlib import contextmanager
import threading

from .joblog import JobLog
from .models import WorkerError
from .process import MESH_ANALYZER, MESH_MAX_RSS_BYTES, run_analyzer

SMALL_FILE_BYTES = 10 * 1024**2
PARALLEL_RSS_BYTES = 2 * 1024**3


class AnalysisCapacity:
    def __init__(self, execute=run_analyzer, *, analyzer=MESH_ANALYZER, stop=None):
        self.execute = execute
        self.analyzer = analyzer
        self.stop = stop if stop is not None else threading.Event()
        self.condition = threading.Condition()
        self.active = 0
        self.exclusive = False
        self.waiting_exclusive = 0

    def needs_exclusive(self, size, previous_attempts):
        return (
            self.analyzer != MESH_ANALYZER
            or size > SMALL_FILE_BYTES
            or previous_attempts > 0
        )

    @contextmanager
    def slot(self, exclusive, renew, log=None):
        with self.condition:
            if exclusive:
                self.waiting_exclusive += 1
        waited = False
        try:
            while True:
                if self.stop.is_set():
                    raise WorkerError("WORKER_STOPPING")
                # Renew queue visibility outside the condition lock, before DB ownership.
                renew()
                with self.condition:
                    busy = (
                        self.exclusive
                        or self.active >= 2
                        or (
                            self.active > 0 if exclusive else self.waiting_exclusive > 0
                        )
                    )
                    if not busy:
                        self.active += 1
                        self.exclusive = exclusive
                        break
                    if not waited and log is not None:
                        # 한 파일 분석이 길면 다른 분석이 여기서 기다린다(4차 QA 16). 처음 한 번만 남긴다
                        waited = True
                        log.info(
                            "SLOT_WAITING", exclusive=exclusive, active=self.active
                        )
                    self.condition.wait(timeout=0.2)
        finally:
            with self.condition:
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

    @contextmanager
    def admit(self, request, repository, renew):
        while True:
            row = repository.admission(request)
            exclusive = row is None or self.needs_exclusive(
                row["size_bytes"], row["attempts"]
            )
            log = JobLog(worker="analysis", job=request.job_id)
            with self.slot(exclusive, renew, log):
                current = repository.admission(request)
                current_exclusive = current is None or self.needs_exclusive(
                    current["size_bytes"], current["attempts"]
                )
                if current_exclusive != exclusive:
                    continue
                claim = repository.claim(request, first_attempt_only=not exclusive)
                if claim is None and not exclusive:
                    current = repository.admission(request)
                    # Another delivery can consume the first attempt between read and claim.
                    if current is not None and current["attempts"] > 0:
                        continue
                yield claim
                return

    def __call__(self, analyzer, source, claim, directory, lease, deadline, **options):
        exclusive = self.needs_exclusive(claim.size_bytes, (claim.attempt or 1) - 1)
        try:
            return self.execute(
                analyzer,
                source,
                claim,
                directory,
                lease,
                deadline,
                **options,
                memory_limit_bytes=MESH_MAX_RSS_BYTES
                if exclusive
                else PARALLEL_RSS_BYTES,
            )
        except WorkerError as exc:
            if not exclusive and exc.code == "ANALYZER_MEMORY_LIMIT":
                JobLog(
                    worker="analysis", job=claim.request.job_id, attempt=claim.attempt
                ).info(
                    "JOB_MEMORY_FALLBACK",
                    memory_mib=MESH_MAX_RSS_BYTES // 1024**2,
                )
            raise
