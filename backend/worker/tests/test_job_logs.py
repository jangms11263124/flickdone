"""작업 흐름 로그: 받음→단계→완료·재시도·실패·fenced 한 줄씩, 비밀·주소·고객 글 없이."""

import base64
from dataclasses import replace
import json
from pathlib import Path
import re
import threading
import time
import unittest
from unittest.mock import Mock, patch

import httpx

from analysis_worker.__main__ import run_loop
from analysis_worker.joblog import JobLineFormatter, JobLog, error_fields
from analysis_worker.korean import REASONS, describe as describe_analysis
from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.pubsub import Message
from analysis_worker.service import AnalysisWorker
from nl3d_worker.models import Claim as CpuClaim
from nl3d_worker.korean import describe as describe_cpu
from nl3d_worker.service import CpuWorker
from tests.fixtures import (
    ANALYZER_VERSION,
    FakeQueue,
    FakeStorage,
    claim,
    measurement,
    measurement_v2,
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


def say(record):
    """줄 앞에 붙는 한국어 설명(JobLineFormatter의 대괄호 안)."""
    return getattr(record, "say", None)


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
            execute=lambda *_, **__: measurement(),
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
            found[1],
            f"JOB_CLAIMED {prefix} attempt=2 max_attempts=- format=STL size_bytes=5",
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
        self.assertEqual(
            say(aborted), "처리 중 오류로 중단 · 요청이 다시 배달됨 · 작업 점유가 끊김"
        )

    def assert_not_owner(self, outcome, logs):
        self.assertEqual(outcome, "FENCED")
        fenced = event(logs, "JOB_FENCED")
        self.assertEqual(fenced.levelname, "WARNING")
        self.assertRegex(
            fenced.getMessage(),
            r"^JOB_FENCED worker=nl3d job=mjb_log1 attempt=3 reason=NOT_OWNER "
            r"seconds=\d+\.\d\d$",
        )
        self.assertFalse(
            any(
                r.getMessage().startswith(("JOB_FAILED", "JOB_RETRY"))
                for r in logs.records
            )
        )
        self.queue.ack.assert_called_once()

    def test_contract_failure_after_losing_ownership_is_fenced(self):
        self.runner.return_value = {"stage": {"failure": {"code": "NOT_REPAIRABLE"}}}
        self.repository.finish.return_value = False
        self.assert_not_owner(*self.handle())

    def test_retry_after_losing_ownership_is_fenced(self):
        self.runner.side_effect = WorkerError("CPU_ATTEMPT_TIMEOUT")
        self.repository.retry.return_value = None
        self.assert_not_owner(*self.handle())
        self.repository.retry.assert_called_once()
        self.assertEqual(self.repository.retry.call_args.args[1], "CPU_ATTEMPT_TIMEOUT")

    def test_unknown_error_retries_with_execution_code(self):
        self.runner.side_effect = RuntimeError("private text")
        self.repository.retry.return_value = "WAITING_CPU"
        outcome, logs = self.handle()
        self.assertEqual(outcome, "RETRY_OR_FAILED")
        self.assertEqual(
            self.repository.retry.call_args.args[1], "CPU_EXECUTION_FAILED"
        )
        retry = event(logs, "JOB_RETRY").getMessage()
        self.assertRegex(
            retry,
            r"^JOB_RETRY worker=nl3d job=mjb_log1 attempt=3 code=CPU_EXECUTION_FAILED "
            r"seconds=\d+\.\d\d error=RuntimeError cause=- at=\S+$",
        )

    def test_success_saved_after_losing_ownership_is_fenced(self):
        self.repository.finish.return_value = False
        self.assert_not_owner(*self.handle())

    def test_korean_prefix_for_each_step_keeps_message(self):
        """말로 만들기 CPU 줄도 앞에 한국어 설명이 붙고 뒤 EVENT key=value는 그대로다."""
        _, logs = self.handle()
        formatter = JobLineFormatter()
        for record in logs.records:
            self.assertEqual(
                formatter.format(record),
                f"{record.levelname} [{say(record)}] {record.getMessage()}",
            )
        found = [say(record) for record in logs.records]
        self.assertEqual(found[0], "말로 만들기 후처리 요청 받음")
        self.assertEqual(
            found[1], "말로 만들기 후처리 재시도 중 · 3회차 · 남은 시간 600초"
        )
        self.assertEqual(found[2], "작업 준비 시작")
        self.assertRegex(found[3], r"^작업 준비 통과 · \d+\.\d초$")
        self.assertIn("출력용 모델 정리 시작 · GPU에서 만든 모델", found)
        self.assertIn("결과 올리기 시작", found)
        self.assertRegex(
            found[-1], r"^말로 만들기 후처리 완료 · \d+\.\d초 · 출력 검사 통과$"
        )

    def test_korean_prefix_for_retry_failure_and_fence(self):
        self.runner.side_effect = WorkerError("CPU_ATTEMPT_TIMEOUT")
        self.repository.retry.return_value = "WAITING_CPU"
        _, logs = self.handle()
        self.assertRegex(
            say(event(logs, "JOB_RETRY")),
            r"^말로 만들기 후처리 실패 · 시도 시간 상한을 넘음 · \d+\.\d초 · 다시 시도\(4회차\)$",
        )
        self.assertRegex(
            say(event(logs, "STAGE_FAILED")), r"^출력용 모델 정리 실패 · \d+\.\d초$"
        )
        self.runner.side_effect = None
        self.runner.return_value = {"stage": {"failure": {"code": "NOT_REPAIRABLE"}}}
        self.repository.finish.return_value = True
        _, logs = self.handle()
        self.assertRegex(
            say(event(logs, "JOB_FAILED")),
            r"^말로 만들기 후처리 최종 실패 · 출력 가능한 모델로 정리하지 못함 · 3회차 · "
            r"\d+\.\d초 · 더 시도하지 않음$",
        )
        self.runner.side_effect = LeaseLost()
        self.repository.fenced_out.return_value = True
        _, logs = self.handle()
        self.assertRegex(
            say(event(logs, "JOB_FENCED")),
            r"^이 시도 중단 · 작업 점유가 끊김\(취소됐거나 시도 시간이 끝남\) · \d+\.\d초$",
        )

    def test_korean_prefix_never_carries_private_text_or_logfmt_marks(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            log = JobLog(worker="nl3d", job="mjb_1").bind(attempt=1)
            for text in PRIVATE:
                log.error("JOB_FAILED", code=text, error=text)
                log.warning("JOB_FENCED", reason=text)
                log.info("STAGE_STARTED", stage=text, source_kind=text)
                log.info("JOB_COMPLETED", dfm=text, warnings=text)
        for record in logs.records:
            text = say(record)
            self.assertTrue(text)
            self.assertNotIn("=", text)
            self.assertNotIn('"', text)
            for private in PRIVATE:
                self.assertNotIn(private, text)


if __name__ == "__main__":
    unittest.main()


class KoreanLineTests(unittest.TestCase):
    """줄 앞 한국어 설명 (S15P31D110-436). 메시지(EVENT key=value)는 그대로다."""

    def formatted(self, logs):
        formatter = JobLineFormatter()
        return [formatter.format(record) for record in logs.records]

    def test_prefix_goes_before_event_and_message_is_unchanged(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            JobLog(worker="analysis", job="j1").bind(attempt=1).info(
                "JOB_CLAIMED", max_attempts=3, format="STL", size_bytes=3 * 1024**2
            )
        (record,) = logs.records
        self.assertEqual(
            record.getMessage(),
            "JOB_CLAIMED worker=analysis job=j1 attempt=1 max_attempts=3 "
            "format=STL size_bytes=3145728",
        )
        self.assertEqual(
            self.formatted(logs),
            ["INFO [형상 분석 시작 · 1/3회차 · 파일 3.0MB] " + record.getMessage()],
        )
        # Grafana 대시보드 정규식(service-logs.json)이 그대로 이벤트를 찾는다
        self.assertRegex(self.formatted(logs)[0], r"(?P<event>[A-Z_]+) worker=")

    def test_retry_explains_stage_reason_place_and_next_round(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            JobLog(worker="analysis", job="j1").bind(attempt=1).warning(
                "JOB_RETRY",
                context={"exclusive_next": True},
                code="ANALYZER_EXECUTION_FAILED",
                max_attempts=3,
                step="artifacts",
                reason="OUTPUT_PRECISION_LOSS",
                where="mesh_measurement.output_files:68",
            )
        (line,) = self.formatted(logs)
        self.assertTrue(
            line.startswith(
                "WARNING [형상 분석 실패 · 결과 파일 만들기 단계 · "
                "출력용 STL로 바꾸면 좌표 정밀도가 너무 떨어짐 · "
                "위치 mesh_measurement.output_files:68 · "
                "약 1~2분 뒤 다시 시도(2/3회차) · 다음 시도는 단독 실행] JOB_RETRY "
            ),
            line,
        )
        self.assertNotIn("exclusive_next", line)

    def test_analyzer_stage_states(self):
        log = JobLog(worker="analysis", job="j1")
        with self.assertLogs("worker.job", "INFO") as logs:
            log.info("ANALYZER_STAGE", stage="cavity", state="STARTED")
            log.info(
                "ANALYZER_STAGE",
                stage="cavity",
                state="NOT_RUN",
                reason="CAVITY_TIMEOUT",
                seconds=300.0,
            )
            log.info(
                "ANALYZER_STAGE",
                stage="inspection",
                state="PASSED",
                reason="SUCCEEDED",
                triangles=1040000,
                seconds=41.0,
            )
            log.info("ANALYZER_STAGE", stage="feature", state="FAILED", reason="ZZZ")
        prefixes = [line.split("] ")[0] + "]" for line in self.formatted(logs)]
        self.assertEqual(
            prefixes,
            [
                "INFO [내부 빈 공간 시작]",
                "INFO [내부 빈 공간 미측정 · 시간 안에 끝나지 않아 건너뜀 · 300.0초]",
                "INFO [메시 검사·수리 통과 · 수리함 · 삼각형 1,040,000개 · 41.0초]",
                "INFO [미세 형상 측정 못함 · 사유 코드 ZZZ]",
            ],
        )

    def test_unknown_values_never_bring_free_text_into_the_prefix(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            JobLog(worker="analysis").error(
                "JOB_FAILED",
                code=PRIVATE[0],
                step=PRIVATE[3],
                reason=PRIVATE[2],
                exception='x" y=z',
            )
        (line,) = self.formatted(logs)
        prefix = line.split("] JOB_FAILED")[0]
        for text in ("storage.example", "customer@", "강아지", '"', "="):
            self.assertNotIn(text, prefix)

    def test_every_analyzer_code_has_a_korean_sentence(self):
        # 분석기가 내는 상수 코드(예외·단계 사유)는 모두 한국어 문장이 있어야 한다
        root = Path(__file__).resolve().parents[3] / "AI/mesh_measurement"
        codes = set()
        for path in (root / "mesh_measurement").glob("*.py"):
            text = path.read_text(encoding="utf-8")
            codes |= set(re.findall(r'(?:Error|Abandoned)\("([A-Z][A-Z0-9_]+)"', text))
            codes |= set(re.findall(r'reasonCode[=\]"\': ]+"([A-Z][A-Z0-9_]+)"', text))
        self.assertGreater(len(codes), 80)
        self.assertEqual(sorted(codes - set(REASONS)), [])

    def test_repair_failure_is_not_called_a_pass(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            JobLog(worker="analysis").info(
                "ANALYZER_STAGE", stage="inspection", state="PASSED", reason="FAILED"
            )
        self.assertTrue(
            self.formatted(logs)[0].startswith("INFO [메시 검사·수리 완료 · 수리 실패]")
        )

    def test_saved_with_missing_inspection_is_logged_apart_from_failure(self):
        # 실패가 아니라 '확인 필요 → 운영자 검토'로 따로 남긴다 (2026-11-17)
        value = measurement_v2("NOT_RUN")
        value["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = (
            "NO_OPPOSING_WALL_OBSERVATION"
        )
        value.update(
            wallThicknessP01Mm=None,
            analysisDiagnostics={"p01Reason": "WALL_BELOW_NUMERIC_RESOLUTION"},
        )
        repository = Mock()
        work = replace(claim(), attempt=1, max_attempts=1)
        repository.claim.return_value = work
        repository.reusable.return_value = None
        worker = AnalysisWorker(
            repository,
            FakeQueue(),
            FakeStorage(),
            "tests.fixtures:analyze",
            ANALYZER_VERSION,
            execute=lambda *_, **__: value,
        )
        with self.assertLogs("worker.job", "INFO") as logs:
            self.assertEqual(
                worker.handle(message(work.request.payload())), "SUCCEEDED"
            )
        review = event(logs, "JOB_NEEDS_REVIEW")
        self.assertEqual(review.levelname, "INFO")
        self.assertIn(
            "missing_p01=WALL_BELOW_NUMERIC_RESOLUTION "
            "missing_localWall=NO_OPPOSING_WALL_OBSERVATION",
            review.getMessage(),
        )
        self.assertEqual(
            JobLineFormatter().format(review).split("] ")[0],
            "INFO [제작 검사 확인 필요 · 벽 두께(벽이 계산 정밀도보다 얇음) · "
            "국소 벽 두께(마주 보는 벽을 찾지 못함) · 운영자 검토로 넘김(가격은 계산)",
        )
        self.assertFalse(any("JOB_FAILED" in line for line in lines(logs)))

    def test_other_workers_and_unknown_events_have_no_prefix(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            JobLog(worker="other", job="mjb_1").info("JOB_RECEIVED")
            JobLog().warning("LEASE_RENEW_FAILED")
            JobLog(worker="analysis").info("SOMETHING_NEW")
            JobLog(worker="nl3d").info("SOMETHING_NEW")
        self.assertEqual(
            self.formatted(logs),
            [
                "INFO JOB_RECEIVED worker=other job=mjb_1",
                "WARNING LEASE_RENEW_FAILED",
                "INFO SOMETHING_NEW worker=analysis",
                "INFO SOMETHING_NEW worker=nl3d",
            ],
        )

    def test_failure_detail_from_process_reaches_retry_line(self):
        repository = Mock()
        work = replace(claim(), attempt=1, max_attempts=3)
        repository.claim.return_value = work
        repository.reusable.return_value = None
        repository.fail.return_value = "QUEUED"
        error = WorkerError("ANALYZER_EXECUTION_FAILED")
        error.detail = {
            "stage": "artifacts",
            "code": "OUTPUT_PRECISION_LOSS",
            "exception": "MeasurementError",
            "at": "mesh_measurement.output_files:68",
        }
        worker = AnalysisWorker(
            repository,
            FakeQueue(),
            FakeStorage(),
            "tests.fixtures:analyze",
            ANALYZER_VERSION,
            execute=Mock(side_effect=error),
        )
        with self.assertLogs("worker.job", "INFO") as logs:
            worker.handle(message(work.request.payload()))
        retry = event(logs, "JOB_RETRY").getMessage()
        self.assertIn("code=ANALYZER_EXECUTION_FAILED max_attempts=3 seconds=", retry)
        self.assertIn(
            "step=artifacts reason=OUTPUT_PRECISION_LOSS exception=MeasurementError "
            "where=mesh_measurement.output_files:68",
            retry,
        )
        # DB에는 지금처럼 워커 코드만 저장한다
        repository.fail.assert_called_once_with(
            work, "ANALYZER_EXECUTION_FAILED", parse_error=False, extra_attempt=False
        )


class DescribeCharacterizationTests(unittest.TestCase):
    """이벤트마다 한국어 설명을 고정한다(함수를 나눠도 문장이 그대로인지 확인)."""

    ANALYSIS_CASES = (
        ("WORKER_STARTED", {"worker": "other"}, None, None),
        (
            "WORKER_STARTED",
            {"worker": "analysis", "concurrency": 2},
            None,
            "형상 분석 워커 시작 · 동시 처리 2개",
        ),
        ("WORKER_STOPPED", {"worker": "analysis"}, None, "형상 분석 워커 종료"),
        (
            "WORKER_CYCLE_FAILED",
            {"worker": "analysis", "code": "STORAGE_UNAVAILABLE"},
            None,
            "분석 요청 받기 실패 · 5초 뒤 다시 받음 · 파일 저장소에 연결하지 못함",
        ),
        (
            "WORKER_CYCLE_FAILED",
            {"worker": "analysis"},
            None,
            "분석 요청 받기 실패 · 5초 뒤 다시 받음",
        ),
        (
            "JOB_MESSAGE_INVALID",
            {"worker": "analysis"},
            None,
            "형식이 잘못된 분석 요청이라 버림",
        ),
        ("JOB_RECEIVED", {"worker": "analysis"}, None, "분석 요청 받음"),
        (
            "SLOT_WAITING",
            {"worker": "analysis", "exclusive": True},
            None,
            "단독 실행 차례 기다리는 중 · 다른 분석이 끝나야 시작",
        ),
        (
            "SLOT_WAITING",
            {"worker": "analysis", "exclusive": False},
            None,
            "동시 실행 자리 기다리는 중",
        ),
        (
            "JOB_SKIPPED",
            {"worker": "analysis"},
            None,
            "이미 처리됐거나 지금 처리할 수 없는 요청이라 건너뜀",
        ),
        (
            "JOB_CLAIMED",
            {
                "worker": "analysis",
                "attempt": 1,
                "max_attempts": 3,
                "size_bytes": 2097152,
            },
            None,
            "형상 분석 시작 · 1/3회차 · 파일 2.0MB",
        ),
        (
            "JOB_CLAIMED",
            {"worker": "analysis", "attempt": 2, "size_bytes": 512},
            None,
            "형상 분석 재시도 중 · 2회차 · 파일 0.5KB",
        ),
        ("JOB_CLAIMED", {"worker": "analysis", "attempt": "2"}, None, "형상 분석 시작"),
        (
            "STAGE_STARTED",
            {"worker": "analysis", "stage": "download"},
            None,
            "원본 받기 시작",
        ),
        (
            "STAGE_FINISHED",
            {"worker": "analysis", "stage": "analyze", "seconds": 1.25},
            None,
            "형상 분석 통과 · 1.2초",
        ),
        (
            "STAGE_FAILED",
            {"worker": "analysis", "stage": "unknown_x", "seconds": 3},
            None,
            "unknown_x 실패 · 3.0초",
        ),
        (
            "ANALYZER_STAGE",
            {
                "worker": "analysis",
                "stage": "cavity",
                "state": "NOT_RUN",
                "reason": "CAVITY_TIMEOUT",
            },
            None,
            "내부 빈 공간 미측정 · 시간 안에 끝나지 않아 건너뜀",
        ),
        (
            "JOB_COMPLETED",
            {"worker": "analysis", "outcome": "REUSED", "seconds": 0.5},
            None,
            "기존 결과 재사용 완료 · 0.5초",
        ),
        (
            "JOB_COMPLETED",
            {"worker": "analysis", "outcome": "SUCCEEDED", "seconds": 9.0},
            None,
            "형상 분석 완료 · 9.0초",
        ),
        (
            "JOB_NEEDS_REVIEW",
            {"worker": "analysis"},
            {"review": [("cavity", "CAVITY_TIMEOUT"), ("p01", None)]},
            "제작 검사 확인 필요 · 내부 빈 공간(시간 안에 끝나지 않아 건너뜀) · 벽 두께(사유 없음) · 운영자 검토로 넘김(가격은 계산)",
        ),
        (
            "JOB_NEEDS_REVIEW",
            {"worker": "analysis"},
            None,
            "제작 검사 확인 필요 · 운영자 검토로 넘김(가격은 계산)",
        ),
        (
            "JOB_MEMORY_FALLBACK",
            {"worker": "analysis"},
            None,
            "동시 실행 메모리 상한(2GB)을 넘음 · 다음 시도는 단독으로 5GB까지",
        ),
        (
            "JOB_RETRY",
            {
                "worker": "analysis",
                "attempt": 1,
                "max_attempts": 3,
                "step": "analyze",
                "reason": "FEATURE_TIMEOUT",
                "library": "numpy",
                "where": "mesh.x:10",
            },
            {"exclusive_next": True},
            "형상 분석 실패 · 형상 분석 단계 · 시간 안에 끝나지 않아 건너뜀 · numpy 라이브러리에서 오류 · 위치 mesh.x:10 · 약 1~2분 뒤 다시 시도(2/3회차) · 다음 시도는 단독 실행",
        ),
        (
            "JOB_RETRY",
            {"worker": "analysis", "code": "STORAGE_UNAVAILABLE"},
            None,
            "형상 분석 실패 · 파일 저장소에 연결하지 못함 · 약 1~2분 뒤 다시 시도",
        ),
        (
            "JOB_FAILED",
            {"worker": "analysis", "code": "ANALYZER_PARSE_ERROR"},
            None,
            "파일을 읽을 수 없어 분석 중단 · 다시 시도하지 않음",
        ),
        (
            "JOB_FAILED",
            {
                "worker": "analysis",
                "code": "ANALYZER_MEMORY_LIMIT",
                "step": "p01",
                "attempt": 3,
                "max_attempts": 3,
            },
            None,
            "형상 분석 최종 실패 · 벽 두께 단계 · 메모리 상한을 넘어 분석을 멈춤 · 3/3회차 · 더 시도하지 않음",
        ),
        (
            "JOB_FENCED",
            {"worker": "analysis", "step": "upload", "seconds": 2},
            None,
            "작업 점유가 끊겨 이 시도 중단 · 시도 시간이 끝났거나 다른 워커가 가져감 · 결과 저장 단계 · 2.0초",
        ),
        (
            "JOB_FENCED",
            {"worker": "analysis"},
            None,
            "작업 점유가 끊겨 이 시도 중단 · 시도 시간이 끝났거나 다른 워커가 가져감",
        ),
        (
            "JOB_ABORTED",
            {"worker": "analysis", "code": "LEASE_LOST"},
            None,
            "처리 중 오류로 중단 · 요청이 다시 배달됨 · 작업 점유가 끊김",
        ),
        (
            "LEASE_RENEW_FAILED",
            {"worker": "analysis"},
            None,
            "작업 점유 연장 실패 · 이 시도는 곧 중단됨",
        ),
        ("SOMETHING_NEW", {"worker": "analysis"}, None, None),
    )

    CPU_CASES = (
        ("WORKER_STARTED", {"worker": "analysis"}, None, None),
        (
            "WORKER_STARTED",
            {"worker": "nl3d", "attempt_limit_s": 600, "rss_limit_mib": 7168},
            None,
            "말로 만들기 CPU 워커 시작 · 시도 시간 상한 600초 · 메모리 상한 7168MB",
        ),
        (
            "WORKER_STARTED",
            {"worker": "nl3d", "attempt_limit_s": 1.5},
            None,
            "말로 만들기 CPU 워커 시작",
        ),
        ("WORKER_STOPPED", {"worker": "nl3d"}, None, "말로 만들기 CPU 워커 종료"),
        (
            "WORKER_CYCLE_FAILED",
            {"worker": "nl3d", "code": "STORAGE_UNAVAILABLE", "error": "WorkerError"},
            None,
            "작업 요청 받기 실패 · 5초 뒤 다시 받음 · 파일 저장소에 연결하지 못함",
        ),
        (
            "JOB_MESSAGE_INVALID",
            {"worker": "nl3d"},
            None,
            "형식이 잘못된 작업 요청이라 버림",
        ),
        ("JOB_RECEIVED", {"worker": "nl3d"}, None, "말로 만들기 후처리 요청 받음"),
        (
            "JOB_SKIPPED",
            {"worker": "nl3d"},
            None,
            "이미 처리됐거나 지금 처리할 수 없는 요청이라 건너뜀",
        ),
        (
            "JOB_CLAIMED",
            {"worker": "nl3d", "attempt": 1, "limit_s": 599.6},
            None,
            "말로 만들기 후처리 시작 · 1회차 · 남은 시간 600초",
        ),
        (
            "JOB_CLAIMED",
            {"worker": "nl3d", "attempt": 3},
            None,
            "말로 만들기 후처리 재시도 중 · 3회차",
        ),
        (
            "STAGE_STARTED",
            {"worker": "nl3d", "stage": "cpu_stage", "source_kind": "GPU_BAKED"},
            None,
            "출력용 모델 정리 시작 · GPU에서 만든 모델",
        ),
        (
            "STAGE_STARTED",
            {"worker": "nl3d", "stage": "prepare", "source_kind": "NEW_KIND"},
            None,
            "작업 준비 시작 · NEW_KIND",
        ),
        (
            "STAGE_FINISHED",
            {"worker": "nl3d", "stage": "download", "seconds": 0.25},
            None,
            "원본 받기 통과 · 0.2초",
        ),
        (
            "STAGE_FAILED",
            {"worker": "nl3d", "stage": "upload", "seconds": 4},
            None,
            "결과 올리기 실패 · 4.0초",
        ),
        (
            "JOB_COMPLETED",
            {"worker": "nl3d", "seconds": 12.0, "dfm": "WARN", "warnings": 2},
            None,
            "말로 만들기 후처리 완료 · 12.0초 · 출력 검사 주의 · 경고 2개",
        ),
        (
            "JOB_COMPLETED",
            {"worker": "nl3d", "dfm": "OTHER", "warnings": 0},
            None,
            "말로 만들기 후처리 완료",
        ),
        (
            "JOB_RETRY",
            {
                "worker": "nl3d",
                "attempt": 2,
                "code": "CPU_ATTEMPT_TIMEOUT",
                "seconds": 3.5,
            },
            None,
            "말로 만들기 후처리 실패 · 시도 시간 상한을 넘음 · 3.5초 · 다시 시도(3회차)",
        ),
        (
            "JOB_RETRY",
            {"worker": "nl3d", "error": "MemoryError"},
            None,
            "말로 만들기 후처리 실패 · 메모리 부족 · 다시 시도",
        ),
        (
            "JOB_FAILED",
            {"worker": "nl3d", "attempt": 3, "code": "WORKER_LOST", "seconds": 1},
            None,
            "말로 만들기 후처리 최종 실패 · 시도 횟수를 다 씀 · 3회차 · 1.0초 · 더 시도하지 않음",
        ),
        (
            "JOB_FENCED",
            {"worker": "nl3d", "reason": "NOT_OWNER", "seconds": 2.0},
            None,
            "이 시도 중단 · 이 시도가 더 이상 작업 주인이 아님(취소·만료·다른 시도) · 2.0초",
        ),
        (
            "JOB_FENCED",
            {"worker": "nl3d", "reason": "OTHER_REASON"},
            None,
            "이 시도 중단 · OTHER_REASON",
        ),
        (
            "JOB_ABORTED",
            {"worker": "nl3d", "code": "LEASE_LOST"},
            None,
            "처리 중 오류로 중단 · 요청이 다시 배달됨 · 작업 점유가 끊김",
        ),
        ("SOMETHING_NEW", {"worker": "nl3d"}, None, None),
    )

    def check(self, describe, cases):
        for event_name, values, context, expected in cases:
            with self.subTest(event=event_name, values=values):
                self.assertEqual(describe(event_name, values, context), expected)

    def test_analysis_sentences(self):
        self.check(describe_analysis, self.ANALYSIS_CASES)

    def test_cpu_sentences(self):
        self.check(describe_cpu, self.CPU_CASES)
