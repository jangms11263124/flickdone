"""작업 흐름 로그: 받음→단계→완료·재시도·실패·fenced 한 줄씩, 비밀·주소·고객 글 없이."""

import base64
from dataclasses import replace
import json
import threading
import time
import unittest
from unittest.mock import Mock, patch

import httpx

from analysis_worker.__main__ import run_loop
from analysis_worker.joblog import JobLog, error_fields
from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.pubsub import Message
from analysis_worker.service import AnalysisWorker
from nl3d_worker.models import Claim as CpuClaim
from nl3d_worker.service import CpuWorker
from tests.fixtures import (
    ANALYZER_VERSION,
    FakeQueue,
    FakeStorage,
    claim,
    measurement,
    message,
)

PRIVATE = (
    "https://storage.example/files/a.stl?X-Amz-Signature=abc",
    "postgresql://worker:pw@db.internal/app",
    "customer@example.com",
    "내 강아지 이름",
)


def cpu_message(public_id):
    data = json.dumps({"jobPublicId": public_id}).encode()
    return Message("ack", base64.b64encode(data).decode())


def lines(logs):
    return [record.getMessage() for record in logs.records]


def event(logs, name):
    return next(r for r in logs.records if r.getMessage().startswith(name + " "))


class FormatTests(unittest.TestCase):
    def test_line_is_event_then_safe_key_values(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            JobLog(worker="nl3d", job="mjb_a1").bind(attempt=2).info(
                "JOB_COMPLETED", seconds=1.23456, ok=True, none=None, text=PRIVATE[0]
            )
        (line,) = lines(logs)
        self.assertTrue(
            line.startswith(
                "JOB_COMPLETED worker=nl3d job=mjb_a1 attempt=2 seconds=1.23 ok=true none=-"
            )
        )
        # 값에는 공백·/·?·=·@가 남지 않아 한 줄의 key=value 구조가 깨지지 않는다
        value = line.split(" text=", 1)[1]
        self.assertRegex(value, r"^[A-Za-z0-9_.:-]{1,64}$")
        self.assertNotIn("/", value)

    def test_error_fields_never_contain_exception_text(self):
        try:
            try:
                raise httpx.ConnectError(PRIVATE[0])
            except httpx.ConnectError as exc:
                raise WorkerError("PUBSUB_UNAVAILABLE") from exc
        except WorkerError as exc:
            fields = error_fields(exc)
        self.assertEqual(fields["code"], "PUBSUB_UNAVAILABLE")
        self.assertEqual(
            (fields["error"], fields["cause"]), ("WorkerError", "ConnectError")
        )
        self.assertNotIn("storage", repr(fields))


class AnalysisLogTests(unittest.TestCase):
    def setUp(self):
        self.claim = replace(claim(), attempt=2)
        self.job = self.claim.request.job_id
        self.repository = Mock()
        self.repository.claim.return_value = self.claim
        self.repository.reusable.return_value = None
        self.repository.fail.return_value = "QUEUED"
        self.queue, self.storage = FakeQueue(), FakeStorage()
        self.worker = AnalysisWorker(
            self.repository,
            self.queue,
            self.storage,
            "tests.fixtures:analyze",
            ANALYZER_VERSION,
            execute=lambda *_: measurement(),
        )

    def handle(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            outcome = self.worker.handle(message(self.claim.request.payload()))
        return outcome, logs

    def test_received_stages_completed(self):
        outcome, logs = self.handle()
        self.assertEqual(outcome, "SUCCEEDED")
        prefix = f"worker=analysis job={self.job}"
        found = lines(logs)
        self.assertEqual(found[0], f"JOB_RECEIVED {prefix}")
        self.assertEqual(
            found[1], f"JOB_CLAIMED {prefix} attempt=2 format=STL size_bytes=5"
        )
        stages = [
            line.split()[0] + ":" + line.split("stage=")[1].split()[0]
            for line in found
            if line.startswith("STAGE_")
        ]
        self.assertEqual(
            stages,
            [
                "STAGE_STARTED:download",
                "STAGE_FINISHED:download",
                "STAGE_STARTED:analyze",
                "STAGE_FINISHED:analyze",
                "STAGE_STARTED:upload",
                "STAGE_FINISHED:upload",
            ],
        )
        self.assertRegex(
            found[-1],
            rf"^JOB_COMPLETED {prefix} attempt=2 outcome=SUCCEEDED "
            r"seconds=\d+\.\d\d target=ORIGINAL repair=NOT_NEEDED$",
        )
        self.assertTrue(all(r.levelname == "INFO" for r in logs.records))

    def test_retry_then_final_failure(self):
        self.worker.execute = Mock(side_effect=WorkerError("ANALYZER_MEMORY_LIMIT"))
        outcome, logs = self.handle()
        self.assertEqual(outcome, "QUEUED")
        retry = event(logs, "JOB_RETRY")
        self.assertEqual(retry.levelname, "WARNING")
        self.assertIn("attempt=2 code=ANALYZER_MEMORY_LIMIT", retry.getMessage())
        self.assertIn("stage=analyze", event(logs, "STAGE_FAILED").getMessage())
        self.repository.fail.return_value = "FAILED"
        outcome, logs = self.handle()
        self.assertEqual(outcome, "FAILED")
        failed = event(logs, "JOB_FAILED")
        self.assertEqual(failed.levelname, "ERROR")
        self.assertIn("code=ANALYZER_MEMORY_LIMIT", failed.getMessage())
        self.assertFalse(any(line.startswith("JOB_RETRY") for line in lines(logs)))

    def test_lost_lease_is_fenced(self):
        self.repository.bind_source.side_effect = LeaseLost()
        outcome, logs = self.handle()
        self.assertEqual(outcome, "LEASE_LOST")
        fenced = event(logs, "JOB_FENCED")
        self.assertEqual(fenced.levelname, "WARNING")
        self.assertIn("attempt=2 reason=LEASE_LOST", fenced.getMessage())

    def test_skipped_and_invalid_message(self):
        self.repository.claim.return_value = None
        outcome, logs = self.handle()
        self.assertEqual(outcome, "SKIPPED")
        self.assertIn("reason=NOT_CLAIMABLE", lines(logs)[-1])
        with self.assertLogs("worker.job", "INFO") as logs:
            self.worker.handle(Message("bad", "not-base64"))
        self.assertEqual(lines(logs), ["JOB_MESSAGE_INVALID worker=analysis"])

    def test_private_text_in_exceptions_never_reaches_the_log(self):
        self.worker.execute = Mock(side_effect=ValueError(" ".join(PRIVATE)))
        _, logs = self.handle()
        retry = event(logs, "JOB_RETRY").getMessage()
        self.assertIn("code=WORKER_EXECUTION_FAILED", retry)
        self.assertIn("error=ValueError", retry)
        self.repository.claim.side_effect = RuntimeError(" ".join(PRIVATE))
        with (
            self.assertLogs("worker.job", "INFO") as logs,
            self.assertRaises(RuntimeError),
        ):
            self.worker.handle(message(self.claim.request.payload()))
        aborted = event(logs, "JOB_ABORTED")
        self.assertEqual(aborted.levelname, "ERROR")
        self.assertIn("error=RuntimeError", aborted.getMessage())
        for record in logs.records:
            self.assertIsNone(record.exc_info)
            for text in (
                "storage.example",
                "db.internal",
                "customer@",
                "강아지",
                "pw@",
            ):
                self.assertNotIn(text, record.getMessage())

    def test_cycle_failure_names_code_cause_and_place_only(self):
        queue = Mock()

        def pull():
            try:
                raise httpx.ConnectError(PRIVATE[0])
            except httpx.ConnectError as exc:
                raise WorkerError("PUBSUB_UNAVAILABLE") from exc

        queue.pull.side_effect = pull
        with self.assertLogs("worker.job", "INFO") as logs:
            code = run_loop(
                self.worker, queue, threading.Event(), local=True, once=True
            )
        self.assertEqual(code, 1)
        (record,) = logs.records
        self.assertEqual(record.levelname, "ERROR")
        self.assertIsNone(record.exc_info)
        self.assertRegex(
            record.getMessage(),
            r"^WORKER_CYCLE_FAILED worker=analysis code=PUBSUB_UNAVAILABLE "
            r"error=WorkerError cause=ConnectError at=analysis_worker\.__main__:\d+$",
        )


class CpuLogTests(unittest.TestCase):
    def setUp(self):
        self.repository, self.queue, self.storage = Mock(), Mock(), Mock()
        self.repository.claim.return_value = CpuClaim(
            {"attempts": 3, "public_id": "mjb_log1"},
            "attempt",
            600,
            time.monotonic() + 600,
        )
        self.runner = Mock(return_value={"stage": {"result": {}}})
        self.worker = CpuWorker(
            self.repository, self.queue, self.storage, runner=self.runner
        )

    def handle(self):
        execution = Mock(settings={"sourceKind": "GPU_BAKED"})
        with (
            patch(
                "nl3d_worker.service.prepare",
                return_value=("files/private-name.stl", 5, "stl", execution, None),
            ),
            patch(
                "nl3d_worker.service.upload_result",
                return_value={"dfmPreview": {"verdict": "PASS"}, "warnings": []},
            ),
            self.assertLogs("worker.job", "INFO") as logs,
        ):
            outcome = self.worker.handle(cpu_message("mjb_log1"))
        return outcome, logs

    def test_received_stages_completed(self):
        outcome, logs = self.handle()
        self.assertEqual(outcome, "COMPLETED")
        found = lines(logs)
        self.assertEqual(found[0], "JOB_RECEIVED worker=nl3d job=mjb_log1")
        self.assertTrue(
            found[1].startswith("JOB_CLAIMED worker=nl3d job=mjb_log1 attempt=3")
        )
        started = [
            line.split("stage=")[1].split()[0]
            for line in found
            if line.startswith("STAGE_STARTED")
        ]
        self.assertEqual(started, ["prepare", "download", "cpu_stage", "upload"])
        self.assertIn("stage=cpu_stage source_kind=GPU_BAKED", "|".join(found))
        self.assertRegex(
            found[-1],
            r"^JOB_COMPLETED worker=nl3d job=mjb_log1 attempt=3 seconds=\d+\.\d\d "
            r"dfm=PASS warnings=0$",
        )
        self.assertFalse(any("private-name" in line for line in found))

    def test_retry_and_exhausted_retry(self):
        self.runner.side_effect = WorkerError("CPU_ATTEMPT_TIMEOUT")
        self.repository.retry.return_value = "WAITING_CPU"
        outcome, logs = self.handle()
        self.assertEqual(outcome, "RETRY_OR_FAILED")
        retry = event(logs, "JOB_RETRY")
        self.assertEqual(retry.levelname, "WARNING")
        self.assertIn("attempt=3 code=CPU_ATTEMPT_TIMEOUT", retry.getMessage())
        self.repository.retry.return_value = "FAILED"
        _, logs = self.handle()
        failed = event(logs, "JOB_FAILED")
        self.assertEqual(failed.levelname, "ERROR")
        self.assertIn("code=CPU_ATTEMPT_TIMEOUT", failed.getMessage())

    def test_contract_failure_is_final(self):
        self.runner.return_value = {"stage": {"failure": {"code": "NOT_REPAIRABLE"}}}
        self.repository.finish.return_value = True
        outcome, logs = self.handle()
        self.assertEqual(outcome, "FAILED")
        failed = event(logs, "JOB_FAILED")
        self.assertEqual(failed.levelname, "ERROR")
        self.assertIn("attempt=3 code=NOT_REPAIRABLE", failed.getMessage())

    def test_fenced_after_cancel(self):
        self.runner.side_effect = LeaseLost()
        self.repository.fenced_out.return_value = True
        outcome, logs = self.handle()
        self.assertEqual(outcome, "FENCED")
        fenced = event(logs, "JOB_FENCED")
        self.assertEqual(fenced.levelname, "WARNING")
        self.assertIn("attempt=3 reason=LEASE_LOST", fenced.getMessage())

    def test_unfenced_lease_loss_logs_abort_with_job(self):
        self.runner.side_effect = LeaseLost()
        self.repository.fenced_out.return_value = False
        with (
            self.assertLogs("worker.job", "INFO") as logs,
            self.assertRaises(LeaseLost),
        ):
            with patch(
                "nl3d_worker.service.prepare",
                return_value=("k", 5, "stl", Mock(settings={}), None),
            ):
                self.worker.handle(cpu_message("mjb_log1"))
        aborted = event(logs, "JOB_ABORTED")
        self.assertIn("job=mjb_log1", aborted.getMessage())
        self.assertIn("code=LEASE_LOST", aborted.getMessage())
        self.queue.ack.assert_not_called()  # 진행 중인 작업은 ACK하지 않는다


if __name__ == "__main__":
    unittest.main()
