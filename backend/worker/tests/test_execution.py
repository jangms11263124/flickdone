from dataclasses import replace
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from analysis_worker.lease import Lease
from analysis_worker.models import LeaseLost, ParseFailure, WorkerError
from analysis_worker.process import (
    ANALYZER_HARD_SECONDS,
    ANALYZER_KILL_GRACE_SECONDS,
    ANALYZER_RESERVE_SECONDS,
    MIN_ANALYZER_SECONDS,
    run_analyzer,
)
from analysis_worker.service import AnalysisWorker
from tests.fixtures import (
    ANALYZER_VERSION,
    FakeQueue,
    FakeStorage,
    claim,
    measurement,
    measurement_v2,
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
    def invoke(self, name, remaining=5, budget=None, **options):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            source = directory / "source.stl"
            source.write_bytes(b"input")
            c = claim(remaining=remaining)
            # 측정 마감 시각은 부모의 단조 시계로 정한다
            deadline = None if budget is None else time.monotonic() + budget
            with Lease(Mock(), c) as lease:
                result = run_analyzer(
                    f"tests.fixtures:{name}",
                    source,
                    c,
                    directory,
                    lease,
                    deadline,
                    **options,
                )
            return result, deadline

    def test_unfinished_measurement_is_model_too_complex_only_when_opted_in(self):
        # 메시 검사 상한·분석 기한 초과는 하드 상한을 다 받은 형상 분석에서만 복잡한 모델이다
        for name in ("incomplete_diagnostics", "deadline_exceeded"):
            for opted, code in (
                (True, "MODEL_TOO_COMPLEX"),
                (False, "ANALYZER_EXECUTION_FAILED"),
            ):
                with (
                    self.subTest(name=name, opted=opted),
                    self.assertRaises(WorkerError) as error,
                ):
                    self.invoke(name, complex_failures=opted)
                self.assertEqual(error.exception.code, code)
        # 다른 실행 실패는 그대로 실행 실패다
        with self.assertRaises(WorkerError) as error:
            self.invoke("crash", complex_failures=True)
        self.assertEqual(error.exception.code, "ANALYZER_EXECUTION_FAILED")

    def test_child_past_the_hard_deadline_is_killed(self):
        # 시간 확인이 없는 단계에서 멈춘 자식도 하드 상한 + 유예에서 죽인다(15분 점유까지 기다리지 않음)
        for opted, code in (
            (True, "MODEL_TOO_COMPLEX"),
            (False, "ANALYSIS_TIME_EXHAUSTED"),
        ):
            with self.subTest(opted=opted):
                started = time.monotonic()
                with self.assertRaises(WorkerError) as error:
                    self.invoke(
                        "slow_analyze",
                        remaining=30,
                        kill_after=started + 0.5,
                        complex_failures=opted,
                    )
                self.assertEqual(error.exception.code, code)
                self.assertLess(time.monotonic() - started, 5)

    def test_separate_process_result(self):
        self.assertEqual(self.invoke("analyze")[0], measurement())

    def test_remaining_seconds_reach_only_analyzers_that_declare_it(self):
        # 측정 함수를 부르는 그 시각 기준 → 파이썬 시작·모듈 불러오기에 쓴 시간이 빠진다 (MR !137 리뷰)
        result, deadline = self.invoke("budgeted_analyze", budget=100.0)
        self.assertAlmostEqual(
            result["remainingSeconds"], deadline - result["calledAt"], delta=0.05
        )
        options = self.invoke("options_analyze", budget=100.0)[0]["options"]
        self.assertEqual(set(options), {"remaining_seconds"})
        # 기존 4개 인자 함수(AI 검사 도구·104)는 그대로 불린다
        self.assertEqual(self.invoke("analyze", budget=100.0)[0], measurement())
        # 마감 시각을 주지 않은 호출(AI 시험의 직접 호출)은 넘기지 않는다
        self.assertEqual(self.invoke("options_analyze")[0]["options"], {})

    def test_stage_progress_is_logged_and_failure_detail_names_stage_and_code(self):
        # S15P31D110-436: 분석기 안 단계 진행을 실시간으로 남기고, 실패하면 단계·코드를 붙인다
        with self.assertLogs("worker.job", "INFO") as logs:
            with self.assertRaises(WorkerError) as error:
                self.invoke("staged_failure", budget=100.0)
        self.assertEqual(error.exception.code, "ANALYZER_EXECUTION_FAILED")
        self.assertEqual(
            error.exception.detail,
            {
                "stage": "artifacts",
                "code": "OUTPUT_PRECISION_LOSS",
                "exception": "StageError",
            },
        )
        found = [r.getMessage().split(" attempt=- ")[1] for r in logs.records]
        self.assertEqual(
            found,
            [
                "stage=load state=STARTED",
                "stage=load state=PASSED seconds=0.25",
                "stage=cavity state=NOT_RUN reason=CAVITY_TIMEOUT",
                "stage=artifacts state=STARTED",
            ],
        )
        for record in logs.records:
            self.assertTrue(record.getMessage().startswith("ANALYZER_STAGE "))
            self.assertNotIn("customer@", record.getMessage())
        self.assertNotIn("customer@", repr(error.exception.detail))

    def test_progress_values_that_are_not_names_are_dropped(self):
        with self.assertLogs("worker.job", "INFO") as logs:
            result = self.invoke("staged_success", budget=100.0)[0]
        self.assertEqual(result, measurement())
        found = [r.getMessage().split(" attempt=- ")[1] for r in logs.records]
        self.assertEqual(
            found,
            [
                "stage=p01 state=STARTED",
                "stage=p01 state=MEASURED seconds=1.50",
                "stage=feature state=NOT_RUN",
            ],
        )

    def test_child_rechecks_minimum_time_right_before_measuring(self):
        # 부모 확인을 통과해도 자식이 뜨는 사이 최소 시간 밑으로 떨어지면 측정하지 않는다
        for name in ("budgeted_analyze", "analyze"):
            with self.subTest(name=name):
                with self.assertRaises(WorkerError) as error:
                    self.invoke(name, budget=MIN_ANALYZER_SECONDS - 0.5)
                self.assertEqual(error.exception.code, "ANALYSIS_TIME_EXHAUSTED")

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
            execute=lambda *_, **__: measurement(),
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

    def test_analyzer_deadline_is_hard_cap_inside_attempt_deadline(self):
        # 15분 시도라도 분석기는 240초까지만 돈다. 넘으면 30초 유예 뒤 죽이고 운영자 검토로 보낸다
        self.worker.execute = Mock(return_value=measurement())
        started = time.monotonic()
        self.assertEqual(self.worker.handle(message()), "SUCCEEDED")
        call = self.worker.execute.call_args
        deadline = call.args[5]
        self.assertAlmostEqual(deadline, started + ANALYZER_HARD_SECONDS, delta=5)
        self.assertEqual(
            call.kwargs,
            {
                "kill_after": deadline + ANALYZER_KILL_GRACE_SECONDS,
                "complex_failures": True,
            },
        )

    def test_short_attempt_keeps_upload_reserve_and_is_not_complex(self):
        # 대기로 시도 시간이 줄었으면 업로드 여유를 뺀 시도 기한까지만, 못 끝내도 모델 탓으로 보지 않는다
        remaining = ANALYZER_RESERVE_SECONDS + MIN_ANALYZER_SECONDS + 30
        self.repository.claim.return_value = replace(self.claim, remaining=remaining)
        self.worker.execute = Mock(return_value=measurement())
        started = time.monotonic()
        self.assertEqual(self.worker.handle(message()), "SUCCEEDED")
        call = self.worker.execute.call_args
        expected = started + remaining - ANALYZER_RESERVE_SECONDS
        self.assertAlmostEqual(call.args[5], expected, delta=5)
        self.assertFalse(call.kwargs["complex_failures"])

    def test_model_too_complex_is_stored_as_its_own_code(self):
        # BE가 last_error로 '모델이 복잡하여 운영자 검토'를 구분한다(실행 실패로 뭉개지 않음)
        self.worker.execute = Mock(side_effect=WorkerError("MODEL_TOO_COMPLEX"))
        self.worker.handle(message())
        self.assertEqual(self.repository.fail.call_args.args[1], "MODEL_TOO_COMPLEX")
        self.assertFalse(self.repository.fail.call_args.kwargs["extra_attempt"])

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

    def test_inch_numeric_range_failure_is_saved_once_for_review(self):
        self.claim = replace(
            self.claim, request=replace(self.claim.request, unit="INCH")
        )
        self.repository.claim.return_value = self.claim

        def execute(_, source, claim, directory, lease, deadline, **__):
            (directory / "output.stl").write_bytes(b"output")
            value = measurement_v2("FAILED")
            value["wallThicknessP01Mm"] = None
            value["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = (
                "NUMERIC_RANGE_UNSUPPORTED"
            )
            return value | {"outputPath": "output.stl"}

        self.worker.execute = Mock(side_effect=execute)
        self.assertEqual(
            self.worker.handle(message(self.claim.request.payload())), "SUCCEEDED"
        )
        self.worker.execute.assert_called_once()
        self.repository.fail.assert_not_called()
        saved = self.repository.succeed.call_args.args[2]
        self.assertEqual(saved["bboxMm"], measurement()["bboxMm"])
        self.assertEqual(saved["volumeMm3"], measurement()["volumeMm3"])
        self.assertIsNone(saved["wallThicknessP01Mm"])
        self.assertEqual(len(self.storage.uploads), 1)

    def test_original_over_10_mib_requires_preview(self):
        self.repository.claim.return_value = replace(
            self.claim, size_bytes=10 * 1024 * 1024 + 1
        )
        self.assertEqual(self.worker.handle(message()), "QUEUED")
        self.assertEqual(
            self.repository.fail.call_args.args[1], "PREVIEW_ARTIFACT_REQUIRED"
        )

    def test_display_preview_request_requires_preview_for_small_files(self):
        # 말로 만든 결과 · 작품 복사본은 크기와 상관없이 화면용 미리보기가 있어야 한다 (S15P31D110-452)
        request = self.claim.request
        self.repository.claim.return_value = replace(
            self.claim,
            request=replace(
                request, settings={**request.settings, "displayPreview": True}
            ),
        )
        self.assertEqual(self.worker.handle(message()), "QUEUED")
        self.assertEqual(
            self.repository.fail.call_args.args[1], "PREVIEW_ARTIFACT_REQUIRED"
        )

    def test_artifacts_are_namespaced_by_attempt_and_do_not_trust_plugin_keys(self):
        def execute(_, source, claim, directory, lease, deadline, **__):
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


class MeshAnalyzerBudgetTests(unittest.TestCase):
    def test_budget_must_be_a_positive_number(self):
        from analysis_worker import mesh_analyzer

        # NaN·bool·문자열도 부모 예산으로 받지 않는다
        for value in (None, 0, -1, 0.0, -0.5, float("nan"), float("-inf"), True, "5"):
            with (
                self.subTest(value=value),
                patch.object(mesh_analyzer, "analyze_file") as analyze_file,
                self.assertRaisesRegex(ValueError, "Parent execution budget required"),
            ):
                mesh_analyzer.analyze(
                    Path("x.stl"), "MM", {}, Path("."), remaining_seconds=value
                )
            analyze_file.assert_not_called()
        for value in (0.001, 5, float("inf")):
            with (
                self.subTest(value=value),
                patch.object(mesh_analyzer, "analyze_file") as analyze_file,
                patch.object(mesh_analyzer, "AnalysisBudget") as budget,
            ):
                result = mesh_analyzer.analyze(
                    Path("x.stl"), "MM", {}, Path("."), remaining_seconds=value
                )
                self.assertIs(result, analyze_file.return_value)
                budget.assert_called_once()
        # 아주 큰 정수는 검사를 통과하고 기한 계산에서 실패한다(검사가 막지 않음)
        with (
            patch.object(mesh_analyzer, "analyze_file") as analyze_file,
            self.assertRaises(OverflowError),
        ):
            mesh_analyzer.analyze(
                Path("x.stl"), "MM", {}, Path("."), remaining_seconds=10**400
            )
        analyze_file.assert_not_called()
