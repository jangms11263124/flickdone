"""DB가 확정된 경우에만 ACK한다. DB 장애 때는 메시지를 남겨 재배달시킨다."""

from dataclasses import replace
from pathlib import Path
import tempfile
import time

from analysis_worker.joblog import JobLog, add_describer, error_fields, since
from analysis_worker.lease import Lease
from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.process import run_analyzer
from .execution import ContractFailure, prepare, sanitized_failure, upload_result
from .korean import describe
from .models import job_public_id


class CpuLease(Lease):
    def check(self):
        if self.clock() >= self.deadline:
            raise WorkerError("CPU_ATTEMPT_TIMEOUT")
        if self.lost.is_set():
            raise LeaseLost()


class CpuWorker:
    name = "nl3d"

    def __init__(
        self,
        repository,
        queue,
        storage,
        *,
        memory_limit_bytes=7 * 1024**3,
        runner=run_analyzer,
    ):
        self.repository, self.queue, self.storage = repository, queue, storage
        self.memory_limit_bytes, self.runner = memory_limit_bytes, runner
        self.metrics = {}

    def handle(self, message):
        log = JobLog(worker=self.name)
        try:
            public_id = job_public_id(message)
        except WorkerError:
            self.queue.ack(message)
            log.warning("JOB_MESSAGE_INVALID")
            return "INVALID"
        log = log.bind(job=public_id)
        log.info("JOB_RECEIVED")
        try:
            return self._handle(message, public_id, log)
        except Exception as exc:
            # ACK 전 중단: 메시지가 다시 배달된다. 루프의 WORKER_CYCLE_FAILED와 짝을 이룬다.
            log.error("JOB_ABORTED", **error_fields(exc))
            raise

    def _handle(self, message, public_id, log):
        claim = self.repository.claim(public_id)
        if claim is None:
            self.queue.ack(message)
            log.info("JOB_SKIPPED", reason="NOT_CLAIMABLE")
            return "SKIPPED"
        log = log.bind(attempt=claim.row.get("attempts"))
        log.info("JOB_CLAIMED", limit_s=claim.remaining)
        started = time.monotonic()
        try:
            stored = self.execute(claim, message, log)
        except LeaseLost:
            # 갱신 실패만으로 ACK하지 않는다. 취소·다른 실행·실제 만료를 DB에서 재확인한다.
            if not self.repository.fenced_out(claim):
                raise
            outcome = "FENCED"
            log.warning("JOB_FENCED", reason="LEASE_LOST", seconds=since(started))
        except ContractFailure as exc:
            outcome = self._contract_failed(claim, exc, log, started)
        except Exception as exc:
            # 트랜잭션 결과가 불명확하면 재확인 SQL도 실패하며 ACK까지 도달하지 않는다.
            outcome = self._retry(claim, exc, log, started)
        else:
            outcome = self._stored(stored, log, started)
        self.queue.ack(message)
        return outcome

    def _contract_failed(self, claim, exc, log, started):
        code = exc.failure.get("code")
        if self.repository.finish(claim, failure=exc.failure):
            log.error("JOB_FAILED", code=code, seconds=since(started))
            return "FAILED"
        log.warning("JOB_FENCED", reason="NOT_OWNER", seconds=since(started))
        return "FENCED"

    def _retry(self, claim, exc, log, started):
        code = exc.code if isinstance(exc, WorkerError) else "CPU_EXECUTION_FAILED"
        status = self.repository.retry(claim, code)
        outcome = "RETRY_OR_FAILED" if status else "FENCED"
        cause = error_fields(exc)
        del cause["code"]
        if not status:
            log.warning("JOB_FENCED", reason="NOT_OWNER", seconds=since(started))
        elif status == "FAILED":
            # 시도 횟수를 다 써서 끝남. 고객에게는 WORKER_LOST로 저장된다.
            log.error("JOB_FAILED", code=code, seconds=since(started), **cause)
        else:
            log.warning("JOB_RETRY", code=code, seconds=since(started), **cause)
        return outcome

    def _stored(self, stored, log, started):
        if stored is None:
            log.warning("JOB_FENCED", reason="NOT_OWNER", seconds=since(started))
            return "FENCED"
        dfm = stored.get("dfmPreview")
        log.info(
            "JOB_COMPLETED",
            seconds=since(started),
            dfm=dfm.get("verdict") if isinstance(dfm, dict) else None,
            warnings=len(stored.get("warnings") or ()),
        )
        return "COMPLETED"

    def execute(self, claim, message, log=None):
        """저장한 결과를 돌려준다. 저장 직전에 점유를 잃었으면 None."""
        log = log or JobLog(worker=self.name)
        with (
            CpuLease(
                self.repository,
                claim,
                interval=20,
                renew_message=lambda: self.queue.renew(message),
            ) as lease,
            tempfile.TemporaryDirectory(prefix="nl3d-cpu-") as temp,
        ):
            directory = Path(temp)
            with log.stage("prepare"):
                key, size, extension, execution, expected_hash = prepare(
                    self.repository, claim
                )
            claim = replace(claim, request=execution)
            source = directory / ("source." + extension)
            with log.stage("download"):
                digest = self.storage.download(key, source, size, lease.check)
            if expected_hash is not None and digest != expected_hash:
                raise WorkerError("SOURCE_HASH_MISMATCH")
            with log.stage(
                "cpu_stage", source_kind=execution.settings.get("sourceKind")
            ):
                result = self.runner(
                    "nl3d_worker.child:analyze",
                    source,
                    claim,
                    directory,
                    lease,
                    deadline=claim.deadline - 30,
                    memory_limit_bytes=self.memory_limit_bytes,
                    metrics=self.metrics,
                    direct_python=True,
                )
            lease.check()
            bundle = result.get("stage")
            if not isinstance(bundle, dict):
                raise WorkerError("INVALID_CPU_RESULT")
            if "failure" in bundle:
                raise ContractFailure(sanitized_failure(bundle["failure"]))
            # run_stage의 timingSeconds는 결과 외부에도 있으므로 계약 결과만 보낸다.
            with log.stage("upload"):
                self.repository.uploading(claim)
                stored = upload_result(
                    {"result": bundle.get("result")},
                    directory,
                    self.storage,
                    claim,
                    lease.check,
                )
            lease.check()
            return stored if self.repository.finish(claim, result=stored) else None


# `worker=nl3d` 줄 앞에 한국어 설명을 붙인다(nl3d_worker/korean.py)
add_describer(CpuWorker.name, describe)
