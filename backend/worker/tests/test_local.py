import copy
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from psycopg.types.json import Jsonb

from analysis_worker.config import Settings, require_local_database
from analysis_worker.local import LocalSubscription
from analysis_worker.models import AnalysisRequest, WorkerError
from analysis_worker.service import AnalysisWorker
from tests.database import TestDatabase
from tests.fixtures import (
    MESH_ERRORS,
    with_mesh_errors,
    ANALYZER_VERSION,
    FakeStorage,
    measurement,
    measurement_v2,
    unmeasured_feature,
    with_pin_split,
)


class LocalSettingsTests(unittest.TestCase):
    def environment(self):
        return {
            "DATABASE_URL": "postgresql://test@127.0.0.1/test",
            "STORAGE_ENDPOINT": "http://127.0.0.1:9000",
            "STORAGE_BUCKET": "test",
            "STORAGE_ACCESS_KEY": "test",
            "STORAGE_SECRET_KEY": "test-secret",
            "WORKER_ANALYZER": "tests.fixtures:analyze",
            "WORKER_ANALYZER_VERSION": ANALYZER_VERSION,
        }

    def test_explicit_local_mode_does_not_require_pubsub(self):
        with patch.dict(os.environ, self.environment(), clear=True):
            settings = Settings.from_env(mode="local")
            self.assertEqual(settings.pubsub_endpoint, "")
            self.assertEqual(settings.analyzer_version, ANALYZER_VERSION)
            self.assertNotIn("test-secret", repr(settings))
            with self.assertRaises(WorkerError):
                Settings.from_env()

    def test_local_mode_still_requires_real_storage_and_analyzer_config(self):
        for key in ("STORAGE_ENDPOINT", "STORAGE_SECRET_KEY", "WORKER_ANALYZER"):
            env = self.environment()
            del env[key]
            with (
                patch.dict(os.environ, env, clear=True),
                self.assertRaises(WorkerError),
            ):
                Settings.from_env(mode="local")

    def test_remote_production_and_libpq_address_override_are_rejected(self):
        for changes in (
            {"NODE_ENV": "production"},
            {"NODE_ENV": "test"},
            {"DATABASE_URL": "postgresql://test@remote.invalid/test"},
            {"DATABASE_URL": "postgresql://test@127.0.0.1/test?hostaddr=192.0.2.1"},
            {"PGHOSTADDR": "192.0.2.1"},
            {"PGSERVICE": "external"},
        ):
            with (
                self.subTest(changes=changes),
                patch.dict(os.environ, self.environment() | changes, clear=True),
                self.assertRaises(WorkerError),
            ):
                Settings.from_env(mode="local")

    def test_invalid_mode_and_invalid_database(self):
        with self.assertRaises(WorkerError):
            Settings.from_env(mode="automatic")
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(WorkerError):
            require_local_database("not a connection string")


class LocalSubscriptionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.database = TestDatabase()
        cls.repository = cls.database.repository

    @classmethod
    def tearDownClass(cls):
        cls.database.close()

    def setUp(self):
        self.database.reset()
        # The production/test mode guard is tested separately; fixtures use a disposable DB.
        self.env = patch.dict(os.environ, {"NODE_ENV": "development"})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.queue = LocalSubscription(self.repository, ANALYZER_VERSION)

    def sql(self, query, params=()):
        with self.repository.connect() as conn:
            return conn.execute(query, params)

    def test_pending_event_is_read_without_changing_outbox(self):
        value = self.database.fixture()
        msg = self.queue.pull()[0]
        self.assertEqual(msg.request().payload(), value)
        self.assertEqual(self.database.row(value["jobId"])["attempts"], 0)
        self.queue.ack(msg)
        row = self.sql(
            "SELECT status,publish_attempts,published_at FROM outbox_events"
        ).fetchone()
        self.assertEqual(
            row, {"status": "PENDING", "publish_attempts": 0, "published_at": None}
        )

    def test_published_wakeup_can_still_recover_a_due_job(self):
        value = self.database.fixture()
        self.sql(
            "UPDATE outbox_events SET status='PUBLISHED',published_at=clock_timestamp()"
        )
        self.assertEqual(self.queue.pull()[0].request().payload(), value)

    def test_running_work_is_skipped_and_expired_lease_is_reclaimed(self):
        value = self.database.fixture()
        request = AnalysisRequest.parse(value)
        first = self.repository.claim(request)
        self.assertEqual(self.queue.pull(), [])
        self.sql(
            "UPDATE analysis_jobs SET lease_until=clock_timestamp()-interval '1 second'"
        )
        second = self.repository.claim(self.queue.pull()[0].request())
        self.assertNotEqual(first.attempt_id, second.attempt_id)
        self.assertEqual(self.database.row(value["jobId"])["attempts"], 2)

    def test_retry_wait_is_honored_and_three_failures_end_the_job(self):
        value = self.database.fixture()
        worker = self.worker(execute=lambda *_, **__: {"status": "BASIC_MEASURED"})
        for attempt in (1, 2, 3):
            status = worker.handle(self.queue.pull()[0])
            self.assertEqual(status, "FAILED" if attempt == 3 else "QUEUED")
            self.assertEqual(self.database.row(value["jobId"])["attempts"], attempt)
            self.assertEqual(self.queue.pull(), [])
            if attempt < 3:
                self.sql(
                    "UPDATE analysis_jobs SET next_attempt_at=clock_timestamp()-interval '1 second'"
                )
        self.assertEqual(self.database.count(), 0)
        self.assertEqual(
            self.database.row(value["jobId"])["failure_reason"], "WORKER_ERROR"
        )

    def test_success_is_saved_once_and_outbox_stays_pending(self):
        value = self.database.fixture()
        worker = self.worker()
        msg = self.queue.pull()[0]
        self.assertEqual(worker.handle(msg), "SUCCEEDED")
        self.assertEqual(worker.handle(msg), "SKIPPED")
        self.assertEqual(self.queue.pull(), [])
        self.assertEqual(self.database.count(), 1)
        self.assertEqual(self.database.row(value["jobId"])["attempts"], 1)
        row = self.sql("SELECT status FROM outbox_events").fetchone()
        self.assertEqual(row["status"], "PENDING")

    def test_unmeasured_feature_succeeds_on_first_attempt_and_is_reused(self):
        value = self.database.fixture()
        result = with_pin_split(unmeasured_feature())
        worker = self.worker(execute=lambda *_, **__: result)
        self.assertEqual(worker.handle(self.queue.pull()[0]), "SUCCEEDED")
        row = self.database.row(value["jobId"])
        self.assertEqual((row["status"], row["attempts"]), ("SUCCEEDED", 1))
        stored = self.sql(
            "SELECT min_feature_mm, measurement_status FROM mesh_analyses"
        ).fetchone()
        self.assertIsNone(stored["min_feature_mm"])
        self.assertEqual(stored["measurement_status"], result["measurementStatus"])
        # 같은 파일을 다시 분석하면 측정하지 않고 저장된 미측정 결과를 쓴다
        again = self.database.fixture()
        worker = self.worker(
            execute=lambda *_, **__: self.fail("측정을 다시 하면 안 됨")
        )
        self.assertEqual(worker.handle(self.queue.pull()[0]), "REUSED")
        self.assertEqual(self.database.row(again["jobId"])["status"], "SUCCEEDED")

    def handle_twice(self, result):
        """같은 파일을 두 번 분석한다. 두 번째 작업이 다시 분석했는지(분석 횟수)를 돌려준다"""
        runs = []

        def execute(*_, **__):
            runs.append(1)
            return copy.deepcopy(result)

        first = self.database.fixture()
        self.assertEqual(
            self.worker(execute=execute).handle(self.queue.pull()[0]), "SUCCEEDED"
        )
        second = self.database.fixture()
        outcome = self.worker(execute=execute).handle(self.queue.pull()[0])
        for value in (first, second):
            job = self.database.row(value["jobId"])
            self.assertEqual(job["status"], "SUCCEEDED")
            stored = self.sql(
                "SELECT analysis_key FROM mesh_analyses WHERE id = %s",
                (job["mesh_analysis_id"],),
            ).fetchone()
            # BE는 작업과 결과의 분석 키가 같아야 이 결과로 가격을 낸다(quote-analysis.ts)
            self.assertEqual(job["analysis_key"], stored["analysis_key"])
        return outcome, len(runs)

    def test_review_only_nulls_are_analyzed_again_instead_of_failing_reuse(self):
        # P01·내부 빈 공간 미측정 사유는 analysisDiagnostics에만 있어 DB 행으로는 다시 검증할 수 없다 (MR !442 리뷰)
        result = measurement_v2("NOT_RUN")
        result["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = (
            "NO_OPPOSING_WALL_OBSERVATION"
        )
        result.update(wallThicknessP01Mm=None, hasEnclosedCavity=None)
        result["analysisDiagnostics"] = {
            "p01Reason": "NO_OPPOSING_WALL_OBSERVATION",
            "cavityReason": "CAVITY_UNSUPPORTED",
        }
        self.assertEqual(self.handle_twice(result), ("SUCCEEDED", 2))
        self.assertEqual(self.database.count(), 2)

    def test_resource_limited_results_are_analyzed_again(self):
        # 서버가 바빠 시간 상한에 걸린 측정은 다시 분석하면 채워질 수 있다 (MR !442 리뷰)
        wall = measurement_v2("FAILED")
        wall["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = (
            "LOCAL_WALL_TIME_LIMIT"
        )
        cavity = measurement()
        cavity["hasEnclosedCavity"] = None
        cavity["analysisDiagnostics"] = {"cavityReason": "CAVITY_TIMEOUT"}
        pins = with_pin_split(measurement(), state="ABANDONED")
        pins["analysisDiagnostics"]["pinSplit"]["reasonCode"] = "PIN_TIME_LIMIT"
        for name, result in (("wall", wall), ("cavity", cavity), ("pins", pins)):
            with self.subTest(name):
                self.sql("TRUNCATE mesh_analyses CASCADE")
                self.assertEqual(self.handle_twice(result), ("SUCCEEDED", 2))

    def test_complete_results_are_still_reused(self):
        complete = with_mesh_errors(with_pin_split(measurement()))
        self.assertEqual(self.handle_twice(complete), ("REUSED", 1))
        self.assertEqual(self.database.count(), 1)

    def test_pin_split_summary_is_stored_and_missing_diagnostics_stay_null(self):
        self.database.fixture()
        result = unmeasured_feature()
        result["analysisDiagnostics"] = {
            "pinSplit": {
                "state": "NOT_NEEDED",
                "reasonCode": None,
                "pinFaceCount": 0,
                "minimumPinWidthMm": None,
                "p01State": "NOT_APPLIED",
            }
        }
        worker = self.worker(execute=lambda *_, **__: result)
        self.assertEqual(worker.handle(self.queue.pull()[0]), "SUCCEEDED")
        stored = self.sql("SELECT pin_split FROM mesh_analyses").fetchone()
        self.assertEqual(
            stored["pin_split"],
            {
                "state": "NOT_NEEDED",
                "p01State": "NOT_APPLIED",
                "minimumPinWidthMm": None,
                "reasonCode": None,
                "p01Reason": None,
            },
        )
        # 진단값이 없는 결과도 성공 저장하고 칸은 비운다
        self.sql("TRUNCATE mesh_analyses CASCADE")
        self.database.fixture()
        worker = self.worker(execute=lambda *_, **__: unmeasured_feature())
        self.assertEqual(worker.handle(self.queue.pull()[0]), "SUCCEEDED")
        stored = self.sql("SELECT pin_split FROM mesh_analyses").fetchone()
        self.assertIsNone(stored["pin_split"])

    def stored_pin_split(self):
        return self.sql("SELECT pin_split FROM mesh_analyses").fetchone()["pin_split"]

    def reuse_old_row(self, execute):
        """저장 전 분석 행(pin_split null)을 만든 뒤 같은 파일을 다시 처리한다"""
        self.database.fixture()
        old = self.worker(execute=lambda *_, **__: unmeasured_feature())
        self.assertEqual(old.handle(self.queue.pull()[0]), "SUCCEEDED")
        self.assertIsNone(self.stored_pin_split())
        again = self.database.fixture()
        worker = self.worker(execute=execute)
        self.assertEqual(worker.handle(self.queue.pull()[0]), "REUSED")
        self.assertEqual(self.database.row(again["jobId"])["status"], "SUCCEEDED")
        self.assertEqual(self.database.count(), 1)

    def test_reuse_fills_missing_pin_split_when_measurements_match(self):
        self.reuse_old_row(lambda *_, **__: with_pin_split(unmeasured_feature()))
        self.assertEqual(
            self.stored_pin_split(),
            {
                "state": "NOT_NEEDED",
                "p01State": "NOT_APPLIED",
                "minimumPinWidthMm": None,
                "reasonCode": None,
                "p01Reason": None,
            },
        )

    def test_reuse_keeps_null_when_rerun_differs_or_fails(self):
        def changed(*_, **__):
            # 핀 분리가 기한 등으로 달라지면 벽 값도 달라진다 → 채우지 않는다
            value = with_pin_split(unmeasured_feature(), "ABANDONED")
            value["wallThicknessP01Mm"] = 0.9
            return value

        def broken(*_, **__):
            raise WorkerError("ANALYZER_FAILED")

        def other_version(*_, **__):
            value = with_pin_split(unmeasured_feature())
            value["analyzerVersion"] = "0.0.0"
            return value

        for execute in (changed, broken, other_version):
            with self.subTest(execute=execute.__name__):
                self.database.reset()
                self.reuse_old_row(execute)
                self.assertIsNone(self.stored_pin_split())

    def stored_mesh_errors(self):
        return self.sql("SELECT mesh_errors FROM mesh_analyses").fetchone()[
            "mesh_errors"
        ]

    def test_mesh_errors_are_stored_and_bad_diagnostics_stay_null(self):
        """메시 오류 개수는 저장하고, 모양이 다르면 분석은 성공시키고 칸만 비운다 (S15P31D110-435)"""
        self.database.fixture()
        result = with_mesh_errors(with_pin_split(unmeasured_feature()))
        worker = self.worker(execute=lambda *_, **__: result)
        self.assertEqual(worker.handle(self.queue.pull()[0]), "SUCCEEDED")
        self.assertEqual(self.stored_mesh_errors(), MESH_ERRORS)
        self.database.reset()
        self.database.fixture()
        broken = with_mesh_errors(
            with_pin_split(unmeasured_feature()), {**MESH_ERRORS, "holeCount": -1}
        )
        worker = self.worker(execute=lambda *_, **__: broken)
        self.assertEqual(worker.handle(self.queue.pull()[0]), "SUCCEEDED")
        self.assertIsNone(self.stored_mesh_errors())

    def test_reuse_fills_missing_mesh_errors_and_keeps_pin_split(self):
        """핀 분리는 있고 메시 오류 개수만 없는 옛 행도 한 번 다시 분석해 채운다"""
        self.database.fixture()
        old = self.worker(execute=lambda *_, **__: with_pin_split(unmeasured_feature()))
        self.assertEqual(old.handle(self.queue.pull()[0]), "SUCCEEDED")
        pin = self.stored_pin_split()
        self.assertIsNotNone(pin)
        self.assertIsNone(self.stored_mesh_errors())
        again = self.database.fixture()
        worker = self.worker(
            execute=lambda *_, **__: with_mesh_errors(
                with_pin_split(unmeasured_feature(), "ABANDONED")
            )
        )
        self.assertEqual(worker.handle(self.queue.pull()[0]), "REUSED")
        self.assertEqual(self.database.row(again["jobId"])["status"], "SUCCEEDED")
        self.assertEqual(self.stored_mesh_errors(), MESH_ERRORS)
        # 이미 채운 핀 분리는 다시 분석한 값으로 덮지 않는다
        self.assertEqual(self.stored_pin_split(), pin)
        # 다 채운 행은 다시 분석하지 않는다
        self.database.fixture()
        worker = self.worker(execute=lambda *_, **__: self.fail("다시 분석하면 안 됨"))
        self.assertEqual(worker.handle(self.queue.pull()[0]), "REUSED")

    def test_unmeasured_feature_with_copied_number_is_retried(self):
        value = self.database.fixture()
        result = unmeasured_feature()
        result["minFeatureMm"] = 0.27
        worker = self.worker(execute=lambda *_, **__: result)
        self.assertEqual(worker.handle(self.queue.pull()[0]), "QUEUED")
        row = self.database.row(value["jobId"])
        self.assertEqual((row["status"], row["attempts"]), ("QUEUED", 1))
        self.assertEqual(self.database.count(), 0)

    def test_two_local_workers_share_the_existing_atomic_claim(self):
        value = self.database.fixture()
        second = LocalSubscription(self.repository, ANALYZER_VERSION)
        messages = [self.queue.pull()[0], second.pull()[0]]
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(self.worker().handle, messages))
        self.assertCountEqual(outcomes, ["SUCCEEDED", "SKIPPED"])
        self.assertEqual(self.database.row(value["jobId"])["attempts"], 1)
        self.assertEqual(self.database.count(), 1)

    def test_malformed_first_event_does_not_starve_later_jobs(self):
        bad = self.database.fixture()
        self.sql(
            "UPDATE outbox_events SET payload='{}' WHERE aggregate_id=%s",
            (bad["jobId"],),
        )
        good = self.database.fixture()
        self.assertEqual(self.queue.pull(), [])
        self.assertEqual(self.queue.pull()[0].request().payload(), good)
        self.assertEqual(self.database.row(bad["jobId"])["attempts"], 0)

    def test_payload_cannot_override_the_db_file_or_version(self):
        value = self.database.fixture()
        self.sql(
            "UPDATE outbox_events SET payload=%s",
            (Jsonb(value | {"storageKey": "files/not-this-file.stl"}),),
        )
        self.assertEqual(self.worker().handle(self.queue.pull()[0]), "SKIPPED")
        self.assertEqual(self.database.row(value["jobId"])["attempts"], 0)
        self.sql(
            "UPDATE outbox_events SET payload=%s",
            (Jsonb(value | {"analyzerVersion": "other"}),),
        )
        self.assertEqual(self.queue.pull(), [])

    def test_missing_outbox_deleted_file_and_other_version_are_not_executed(self):
        value = self.database.fixture()
        self.sql("DELETE FROM outbox_events")
        self.assertEqual(self.queue.pull(), [])
        self.database.fixture(analyzerVersion="other")
        deleted = self.database.fixture()
        self.sql(
            "UPDATE uploaded_files SET deleted_at=clock_timestamp() WHERE id=%s",
            (deleted["fileId"],),
        )
        self.assertEqual(self.queue.pull(), [])
        self.assertEqual(self.database.row(value["jobId"])["attempts"], 0)

    def test_terminal_deadlines_are_applied_without_reentering_analysis(self):
        for fields, reason in (
            (
                "queue_deadline_at=clock_timestamp()-interval '1 second'",
                "QUEUE_TIMEOUT",
            ),
            (
                "attempts=1,job_deadline_at=clock_timestamp()-interval '1 second'",
                "WORKER_ERROR",
            ),
            (
                "status='RUNNING',attempts=3,lease_until=clock_timestamp()-interval '1 second'",
                "WORKER_ERROR",
            ),
        ):
            with self.subTest(fields=fields):
                self.database.reset()
                value = self.database.fixture()
                # Fixed internal test expressions only, never customer input.
                self.sql("UPDATE analysis_jobs SET " + fields)
                self.assertEqual(self.queue.pull(), [])
                row = self.database.row(value["jobId"])
                self.assertEqual(row["status"], "FAILED")
                self.assertEqual(row["failure_reason"], reason)
                self.assertIsNotNone(row["finished_at"])

    def test_live_attempt_and_other_analyzer_are_not_expired(self):
        value = self.database.fixture()
        self.repository.claim(AnalysisRequest.parse(value))
        self.sql(
            "UPDATE analysis_jobs SET job_deadline_at=clock_timestamp()-interval '1 second'"
        )
        other = self.database.fixture(analyzerVersion="other")
        self.sql(
            "UPDATE analysis_jobs SET queue_deadline_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (other["jobId"],),
        )
        self.assertEqual(self.queue.pull(), [])
        self.assertEqual(self.database.row(value["jobId"])["status"], "RUNNING")
        self.assertEqual(self.database.row(other["jobId"])["status"], "QUEUED")

    def test_retry_is_not_subject_to_the_initial_queue_deadline(self):
        value = self.database.fixture()
        claim = self.repository.claim(AnalysisRequest.parse(value))
        self.repository.fail(claim, "ANALYZER_EXECUTION_FAILED")
        self.sql(
            "UPDATE analysis_jobs SET next_attempt_at=clock_timestamp()-interval '1 second',queue_deadline_at=clock_timestamp()-interval '1 second'"
        )
        self.assertEqual(self.queue.pull()[0].request().payload(), value)

    def worker(self, **kwargs):
        return AnalysisWorker(
            self.repository,
            self.queue,
            FakeStorage(),
            "tests.fixtures:analyze",
            ANALYZER_VERSION,
            **({"execute": lambda *_, **__: measurement()} | kwargs),
        )
