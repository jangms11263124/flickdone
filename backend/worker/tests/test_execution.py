from dataclasses import replace
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock

from analysis_worker.lease import Lease
from analysis_worker.models import LeaseLost, ParseFailure, WorkerError
from analysis_worker.process import run_analyzer
from analysis_worker.service import (
    ANALYZER_RESERVE_SECONDS,
    MIN_ANALYZER_SECONDS,
    AnalysisWorker,
)
from tests.fixtures import (
    ANALYZER_VERSION,
    FakeQueue,
    FakeStorage,
    claim,
    measurement,
    message,
)


class LeaseTests(unittest.TestCase):
    def test_deadline_uses_monotonic_clock(self):
        clock = Mock(return_value=100)
        lease = Lease(Mock(), claim(remaining=10), clock=clock)
        clock.return_value = 109.999
        lease.check()
        clock.return_value = 110
        with self.assertRaises(LeaseLost):
            lease.check()

    def test_remaining_counts_down_and_never_goes_negative(self):
        clock = Mock(return_value=100)
        lease = Lease(Mock(), claim(remaining=10), clock=clock)
        self.assertEqual(lease.remaining(), 10)
        clock.return_value = 109
        self.assertEqual(lease.remaining(), 1)
        clock.return_value = 111
        self.assertEqual(lease.remaining(), 0)

    def test_heartbeat_failure_fences_execution(self):
        repository = Mock()
        repository.heartbeat.side_effect = RuntimeError("db unavailable")
        with Lease(repository, claim(), interval=0.01) as lease:
            self.assertTrue(lease.lost.wait(1))
            with self.assertRaises(LeaseLost):
                lease.check()

    def test_heartbeat_runs_outside_business_transaction(self):
        repository = Mock()
        with Lease(repository, claim(), interval=0.01) as lease:
            time.sleep(0.04)
            lease.check()
        self.assertGreater(repository.heartbeat.call_count, 0)
        self.assertFalse(lease.thread.is_alive())


class ProcessTests(unittest.TestCase):
    def invoke(self, name, remaining=5, budget=None):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            source = directory / "source.stl"
            source.write_bytes(b"input")
            c = claim(remaining=remaining)
            with Lease(Mock(), c) as lease:
                return run_analyzer(
                    f"tests.fixtures:{name}", source, c, directory, lease, budget
                )

    def test_separate_process_result(self):
        self.assertEqual(self.invoke("analyze"), measurement())

    def test_remaining_seconds_reach_only_analyzers_that_declare_it(self):
        # 자식 시작·모듈 불러오기 시간만큼 줄어든 값을 받는다
        seen = self.invoke("budgeted_analyze", budget=100.0)["remainingSeconds"]
        self.assertTrue(90 < seen <= 100, seen)
        options = self.invoke("options_analyze", budget=100.0)["options"]
        self.assertEqual(set(options), {"remaining_seconds"})
        # 기존 4개 인자 함수(AI 검사 도구·104)는 그대로 불린다
        self.assertEqual(self.invoke("analyze", budget=100.0), measurement())
        # 남은 시간을 주지 않은 호출(AI 시험의 직접 호출)은 넘기지 않는다
        self.assertEqual(self.invoke("options_analyze")["options"], {})

    def test_parse_error_has_no_original_exception_text(self):
        with self.assertRaises(ParseFailure) as error:
            self.invoke("parse_failure")
        self.assertEqual(str(error.exception), "ANALYZER_PARSE_ERROR")

    def test_crash_has_no_original_exception_text(self):
        with self.assertRaises(WorkerError) as error:
            self.invoke("crash")
        self.assertEqual(str(error.exception), "ANALYZER_EXECUTION_FAILED")

    def test_timeout_kills_child(self):
        start = time.monotonic()
        with self.assertRaises(LeaseLost):
            self.invoke("slow_analyze", remaining=0.4)
        self.assertLess(time.monotonic() - start, 4)


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.claim = claim()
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

    def test_ack_after_committed_claim(self):
        order = []
        self.repository.claim.side_effect = lambda _: (
            order.append("committed") or self.claim
        )
        self.queue.ack = lambda _: order.append("ack")
        self.assertEqual(
            self.worker.handle(message(self.claim.request.payload())), "SUCCEEDED"
        )
        self.assertEqual(order, ["committed", "ack"])

    def test_claim_or_ack_error_never_executes_measurement(self):
        self.repository.claim.side_effect = RuntimeError("db down")
        with self.assertRaises(RuntimeError):
            self.worker.handle(message())
        self.assertEqual(self.queue.acks, [])
        self.repository.claim.side_effect = None
        self.queue.ack = Mock(side_effect=WorkerError("PUBSUB_ACK_FAILED"))
        with self.assertRaises(WorkerError):
            self.worker.handle(message())
        self.repository.bind_source.assert_not_called()
        self.repository.fail.assert_not_called()

    def test_completed_or_owned_job_is_acknowledged_without_execution(self):
        self.repository.claim.return_value = None
        self.assertEqual(self.worker.handle(message()), "SKIPPED")
        self.assertEqual(len(self.queue.acks), 1)
        self.repository.bind_source.assert_not_called()

    def test_ack_wait_does_not_extend_attempt_deadline(self):
        self.repository.claim.return_value = replace(
            self.claim, deadline=time.monotonic() + 0.03
        )
        self.queue.ack = lambda _: time.sleep(0.05)
        self.assertEqual(self.worker.handle(message()), "LEASE_LOST")
        self.repository.bind_source.assert_not_called()
        self.repository.fail.assert_not_called()

    def test_invalid_message_is_acknowledged_without_db_access(self):
        from analysis_worker.pubsub import Message

        self.assertEqual(
            self.worker.handle(Message("bad", "not-base64")), "INVALID_MESSAGE"
        )
        self.repository.claim.assert_not_called()

    def test_lost_lease_never_stores_failure_or_success(self):
        self.repository.bind_source.side_effect = LeaseLost()
        self.assertEqual(self.worker.handle(message()), "LEASE_LOST")
        self.repository.succeed.assert_not_called()
        self.repository.fail.assert_not_called()

    def test_analyzer_gets_remaining_attempt_time_minus_upload_reserve(self):
        self.worker.execute = Mock(return_value=measurement())
        self.assertEqual(self.worker.handle(message()), "SUCCEEDED")
        budget = self.worker.execute.call_args.args[5]
        self.assertTrue(
            900 - ANALYZER_RESERVE_SECONDS - 5
            < budget
            <= 900 - ANALYZER_RESERVE_SECONDS,
            budget,
        )

    def test_too_little_time_fails_the_attempt_without_measuring(self):
        # 짧은 예산의 미측정이 성공으로 저장·재사용되지 않게 측정하지 않고 재시도로 넘긴다
        minimum = ANALYZER_RESERVE_SECONDS + MIN_ANALYZER_SECONDS
        for remaining, ran in ((minimum - 1, False), (minimum + 5, True)):
            with self.subTest(remaining=remaining):
                self.repository.reset_mock()
                self.repository.claim.return_value = replace(
                    self.claim, remaining=remaining
                )
                self.worker.execute = Mock(return_value=measurement())
                status = self.worker.handle(message())
                self.assertEqual(self.worker.execute.called, ran)
                if ran:
                    self.assertEqual(status, "SUCCEEDED")
                else:
                    self.assertEqual(status, "QUEUED")
                    self.assertEqual(
                        self.repository.fail.call_args.args[1],
                        "ANALYSIS_TIME_EXHAUSTED",
                    )
                    self.repository.succeed.assert_not_called()

    def test_incomplete_and_unknown_errors_do_not_leak_text(self):
        self.worker.execute = Mock(side_effect=WorkerError("PRIVATE_SECRET"))
        self.assertEqual(self.worker.handle(message()), "QUEUED")
        self.assertEqual(
            self.repository.fail.call_args.args[1], "WORKER_EXECUTION_FAILED"
        )

    def test_inch_and_repaired_results_require_output_file(self):
        self.claim = replace(
            self.claim, request=replace(self.claim.request, unit="INCH")
        )
        self.repository.claim.return_value = self.claim
        self.assertEqual(self.worker.handle(message()), "QUEUED")
        self.assertEqual(
            self.repository.fail.call_args.args[1], "OUTPUT_ARTIFACT_REQUIRED"
        )

    def test_original_over_10_mib_requires_preview(self):
        self.repository.claim.return_value = replace(
            self.claim, size_bytes=10 * 1024 * 1024 + 1
        )
        self.assertEqual(self.worker.handle(message()), "QUEUED")
        self.assertEqual(
            self.repository.fail.call_args.args[1], "PREVIEW_ARTIFACT_REQUIRED"
        )

    def test_artifacts_are_namespaced_by_attempt_and_do_not_trust_plugin_keys(self):
        def execute(_, source, claim, directory, lease, remaining_seconds):
            (directory / "output.stl").write_bytes(b"output")
            return measurement() | {
                "outputPath": "output.stl",
                "outputStorageKey": "files/overwrite",
            }

        self.worker.execute = execute
        self.assertEqual(self.worker.handle(message()), "SUCCEEDED")
        key = self.storage.uploads[0][0]
        self.assertIn(f"/{self.claim.attempt_id}/", key)
        self.assertTrue(key.startswith("analyses/"))
        saved = self.repository.succeed.call_args.args[2]
        self.assertEqual(saved["outputStorageKey"], key)

    def test_version_mismatch_leaves_work_unclaimed(self):
        self.worker.analyzer_version = "not-deployed"
        with self.assertRaises(WorkerError):
            self.worker.handle(message())
        self.repository.claim.assert_not_called()
        self.assertEqual(self.queue.acks, [])
