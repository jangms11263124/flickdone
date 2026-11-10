"""DB가 확정된 경우에만 ACK한다. DB 장애 때는 메시지를 남겨 재배달시킨다."""

from dataclasses import replace
from pathlib import Path
import tempfile

from analysis_worker.lease import Lease
from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.process import run_analyzer
from .execution import ContractFailure, prepare, sanitized_failure, upload_result
from .models import job_public_id


class CpuLease(Lease):
    def check(self):
        if self.clock() >= self.deadline:
            raise WorkerError("CPU_ATTEMPT_TIMEOUT")
        if self.lost.is_set():
            raise LeaseLost()


class CpuWorker:
    def __init__(
        self,
        repository,
        queue,
        storage,
        *,
        memory_limit_bytes=5 * 1024**3,
        runner=run_analyzer,
    ):
        self.repository, self.queue, self.storage = repository, queue, storage
        self.memory_limit_bytes, self.runner = memory_limit_bytes, runner
        self.metrics = {}

    def handle(self, message):
        try:
            public_id = job_public_id(message)
        except WorkerError:
            self.queue.ack(message)
            return "INVALID"
        claim = self.repository.claim(public_id)
        if claim is None:
            self.queue.ack(message)
            return "SKIPPED"
        try:
            stored = self.execute(claim, message)
        except LeaseLost:
            # 갱신 실패만으로 ACK하지 않는다. 취소·다른 실행·실제 만료를 DB에서 재확인한다.
            if not self.repository.fenced_out(claim):
                raise
            outcome = "FENCED"
        except ContractFailure as exc:
            outcome = (
                "FAILED"
                if self.repository.finish(claim, failure=exc.failure)
                else "FENCED"
            )
        except Exception as exc:
            # 트랜잭션 결과가 불명확하면 재확인 SQL도 실패하며 ACK까지 도달하지 않는다.
            code = exc.code if isinstance(exc, WorkerError) else "CPU_EXECUTION_FAILED"
            outcome = (
                "RETRY_OR_FAILED" if self.repository.retry(claim, code) else "FENCED"
            )
        else:
            outcome = "COMPLETED" if stored else "FENCED"
        self.queue.ack(message)
        return outcome

    def execute(self, claim, message):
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
            key, size, extension, execution, expected_hash = prepare(
                self.repository, claim
            )
            claim = replace(claim, request=execution)
            source = directory / ("source." + extension)
            digest = self.storage.download(key, source, size, lease.check)
            if expected_hash is not None and digest != expected_hash:
                raise WorkerError("SOURCE_HASH_MISMATCH")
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
            self.repository.uploading(claim)
            stored = upload_result(
                {"result": bundle.get("result")},
                directory,
                self.storage,
                claim,
                lease.check,
            )
            lease.check()
            return self.repository.finish(claim, result=stored)
