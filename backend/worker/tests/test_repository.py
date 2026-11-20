from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from threading import Event
import time
import unittest
from unittest.mock import Mock

import psycopg

from analysis_worker.models import AnalysisRequest, LeaseLost, WorkerError
from analysis_worker.capacity import AnalysisCapacity, PARALLEL_RSS_BYTES
from analysis_worker.process import MESH_ANALYZER, MESH_MAX_RSS_BYTES
from analysis_worker.results import row_measurements, validate_measurements
from analysis_worker.service import AnalysisWorker
from tests.database import TestDatabase
from tests.fixtures import (
    ANALYZER_VERSION,
    FakeQueue,
    FakeStorage,
    measurement,
    measurement_v2,
    message,
    witness,
)


class RepositoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.database = TestDatabase()
        cls.repository = cls.database.repository

    @classmethod
    def tearDownClass(cls):
        cls.database.close()

    def setUp(self):
        self.database.reset()
        self.value = self.database.fixture()
        self.request = AnalysisRequest.parse(self.value)

    def claim(self):
        return self.repository.claim(self.request)

    def sql(self, query, params=()):
        with self.repository.connect() as conn:
            return conn.execute(query, params)

    def test_claim_is_committed_before_ack_and_duplicate_does_not_increment(self):
        claim = self.claim()
        self.assertEqual(self.database.row(self.request.job_id)["attempts"], 1)
        self.assertIsNone(self.claim())
        self.assertEqual(self.database.row(self.request.job_id)["attempts"], 1)
        self.assertGreater(claim.remaining, 890)
        self.assertEqual(claim.attempt_id.version, 7)

    def test_atomic_concurrent_claim(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            rows = list(pool.map(lambda _: self.claim(), range(2)))
        self.assertEqual(sum(row is not None for row in rows), 1)
        self.assertEqual(self.database.row(self.request.job_id)["attempts"], 1)

    def test_admission_is_read_only_and_first_attempt_guard_rejects_retry(self):
        self.assertEqual(self.repository.admission(self.request)["attempts"], 0)
        self.assertEqual(self.database.row(self.request.job_id)["attempts"], 0)
        self.assertIsNone(self.repository.admission(replace(self.request, unit="INCH")))
        first = self.repository.claim(self.request, first_attempt_only=True)
        self.repository.fail(first, "ANALYZER_MEMORY_LIMIT")
        self.sql(
            "UPDATE analysis_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        self.assertEqual(self.repository.admission(self.request)["attempts"], 1)
        self.assertIsNone(self.repository.claim(self.request, first_attempt_only=True))
        second = self.claim()
        self.assertEqual(second.attempt, 2)
        self.assertGreater(second.remaining, 890)

    def test_capacity_wait_precedes_db_claim_and_attempt_deadline(self):
        waiting = Event()
        queue = FakeQueue()
        queue.renew = Mock(side_effect=lambda _: waiting.set())
        execute = Mock(return_value=measurement())
        capacity = AnalysisCapacity(execute)
        worker = AnalysisWorker(
            self.repository,
            queue,
            FakeStorage(),
            MESH_ANALYZER,
            ANALYZER_VERSION,
            execute=capacity,
            capacity=capacity,
        )
        with ThreadPoolExecutor(max_workers=1) as pool:
            with capacity.slot(True, Mock()):
                future = pool.submit(worker.handle, message(self.value))
                self.assertTrue(waiting.wait(timeout=3))
                row = self.database.row(self.request.job_id)
                self.assertEqual(row["attempts"], 0)
                self.assertIsNone(row["attempt_deadline_at"])
                released = time.monotonic()
            self.assertEqual(future.result(timeout=5), "SUCCEEDED")
        claimed = execute.call_args.args[2]
        self.assertGreater(claimed.deadline, released + 890)
        self.assertEqual(capacity.active, 0)

    def test_memory_retry_starts_new_attempt_alone_with_full_budget(self):
        execute = Mock(
            side_effect=[WorkerError("ANALYZER_MEMORY_LIMIT"), measurement()]
        )
        capacity = AnalysisCapacity(execute)
        worker = AnalysisWorker(
            self.repository,
            FakeQueue(),
            FakeStorage(),
            MESH_ANALYZER,
            ANALYZER_VERSION,
            execute=capacity,
            capacity=capacity,
        )
        self.assertEqual(worker.handle(message(self.value)), "QUEUED")
        self.assertEqual(self.database.count(), 0)
        self.assertEqual(execute.call_count, 1)
        self.sql(
            "UPDATE analysis_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        self.assertEqual(worker.handle(message(self.value)), "SUCCEEDED")
        calls = execute.call_args_list
        self.assertEqual([call.args[2].attempt for call in calls], [1, 2])
        self.assertEqual(
            [call.kwargs["memory_limit_bytes"] for call in calls],
            [PARALLEL_RSS_BYTES, MESH_MAX_RSS_BYTES],
        )
        self.assertTrue(all(call.args[2].remaining > 890 for call in calls))

    def single_attempt_worker(self, execute):
        # BE는 새 분석 작업을 최대 1번만 시도하게 만든다(analysis-request.ts ANALYSIS_MAX_ATTEMPTS)
        self.sql(
            "UPDATE analysis_jobs SET max_attempts=1 WHERE id=%s",
            (self.request.job_id,),
        )
        capacity = AnalysisCapacity(execute)
        return AnalysisWorker(
            self.repository,
            FakeQueue(),
            FakeStorage(),
            MESH_ANALYZER,
            ANALYZER_VERSION,
            execute=capacity,
            capacity=capacity,
        )

    def test_single_attempt_fails_at_once_without_retry(self):
        execute = Mock(side_effect=WorkerError("ANALYZER_EXECUTION_FAILED"))
        worker = self.single_attempt_worker(execute)
        self.assertEqual(worker.handle(message(self.value)), "FAILED")
        row = self.database.row(self.request.job_id)
        self.assertEqual(
            (row["attempts"], row["max_attempts"], row["failure_reason"]),
            (1, 1, "WORKER_ERROR"),
        )
        self.assertIsNone(row["next_attempt_at"])
        self.assertIsNotNone(row["finished_at"])

    def test_single_attempt_keeps_one_alone_rerun_after_parallel_memory_limit(self):
        # 작은 파일의 동시 실행(2GiB) 메모리 초과만 단독(6GiB)으로 한 번 더 돌린다
        execute = Mock(
            side_effect=[
                WorkerError("ANALYZER_MEMORY_LIMIT"),
                WorkerError("ANALYZER_MEMORY_LIMIT"),
            ]
        )
        worker = self.single_attempt_worker(execute)
        self.assertEqual(worker.handle(message(self.value)), "QUEUED")
        row = self.database.row(self.request.job_id)
        self.assertEqual((row["attempts"], row["max_attempts"]), (1, 2))
        self.assertIsNone(row["failure_reason"])
        self.sql(
            "UPDATE analysis_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        # 단독 실행에서도 넘으면 더 늘리지 않고 끝낸다
        self.assertEqual(worker.handle(message(self.value)), "FAILED")
        row = self.database.row(self.request.job_id)
        self.assertEqual(
            (row["attempts"], row["max_attempts"], row["failure_reason"]),
            (2, 2, "WORKER_ERROR"),
        )
        self.assertEqual(
            [call.kwargs["memory_limit_bytes"] for call in execute.call_args_list],
            [PARALLEL_RSS_BYTES, MESH_MAX_RSS_BYTES],
        )

    def test_single_attempt_retries_a_transient_error_once(self):
        # 저장소 연결 같은 일시 오류는 첫 시도에서만 한 번 더 돌린다. 장애가 이어지면 두 번째에서 끝낸다 (MR !442 리뷰)
        execute = Mock(
            side_effect=[
                WorkerError("STORAGE_UNAVAILABLE"),
                WorkerError("STORAGE_UNAVAILABLE"),
            ]
        )
        worker = self.single_attempt_worker(execute)
        self.assertEqual(worker.handle(message(self.value)), "QUEUED")
        row = self.database.row(self.request.job_id)
        self.assertEqual((row["attempts"], row["max_attempts"]), (1, 2))
        self.sql(
            "UPDATE analysis_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        self.assertEqual(worker.handle(message(self.value)), "FAILED")
        row = self.database.row(self.request.job_id)
        self.assertEqual(
            (row["attempts"], row["max_attempts"], row["failure_reason"]),
            (2, 2, "WORKER_ERROR"),
        )

    def test_untrusted_payload_cannot_claim(self):
        self.assertIsNone(
            self.repository.claim(replace(self.request, storage_key="files/other.stl"))
        )
        self.assertIsNone(
            self.repository.claim(replace(self.request, settings={"arbitrary": True}))
        )
        self.assertEqual(self.database.row(self.request.job_id)["attempts"], 0)

    def test_deleted_file_cannot_claim(self):
        self.sql(
            "UPDATE uploaded_files SET deleted_at=clock_timestamp() WHERE id=%s",
            (self.request.file_id,),
        )
        self.assertIsNone(self.claim())

    def test_first_queue_deadline_and_job_deadline(self):
        self.sql(
            "UPDATE analysis_jobs SET queue_deadline_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        self.assertIsNone(self.claim())
        self.sql(
            "UPDATE analysis_jobs SET attempts=1 WHERE id=%s", (self.request.job_id,)
        )
        self.assertIsNotNone(self.claim())
        self.sql(
            "UPDATE analysis_jobs SET lease_until=clock_timestamp()-interval '1 second',job_deadline_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        self.assertIsNone(self.claim())

    def test_retry_backoff_and_total_three_attempts(self):
        for number in (1, 2, 3):
            claim = self.claim()
            self.assertEqual(claim.attempt, number)  # 로그의 attempt=
            status = self.repository.fail(claim, "ANALYZER_EXECUTION_FAILED")
            row = self.database.row(self.request.job_id)
            self.assertEqual(row["attempts"], number)
            self.assertEqual(status, "FAILED" if number == 3 else "QUEUED")
            self.assertEqual(row["finished_at"] is not None, number == 3)
            self.assertIsNone(self.claim())
            if number < 3:
                self.sql(
                    "UPDATE analysis_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=%s",
                    (self.request.job_id,),
                )
        self.assertEqual(
            self.database.row(self.request.job_id)["failure_reason"], "WORKER_ERROR"
        )

    def test_old_owner_loses_all_write_permissions(self):
        old = self.claim()
        self.sql(
            "UPDATE analysis_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        new = self.claim()
        self.assertNotEqual(old.attempt_id, new.attempt_id)
        for operation in (
            lambda: self.repository.heartbeat(old),
            lambda: self.repository.bind_source(old, "a" * 64, "key"),
            lambda: self.repository.succeed(old, "key", measurement()),
            lambda: self.repository.fail(old, "ERROR"),
        ):
            with self.assertRaises(LeaseLost):
                operation()
        self.assertEqual(self.database.count(), 0)
        self.repository.heartbeat(new)

    def test_deadline_blocks_heartbeat_and_late_success_even_without_replacement(self):
        claim = self.claim()
        self.sql(
            "UPDATE analysis_jobs SET attempt_deadline_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (self.request.job_id,),
        )
        with self.assertRaises(LeaseLost):
            self.repository.heartbeat(claim)
        with self.assertRaises(LeaseLost):
            self.repository.succeed(claim, "key", measurement())
        self.assertEqual(self.database.count(), 0)

    def test_success_precision_and_notify_are_atomic(self):
        claim = self.claim()
        with self.repository.connect() as listener:
            listener.execute("LISTEN analysis_events")
            analysis_id = self.repository.succeed(claim, "precision-key", measurement())
            notices = list(listener.notifies(timeout=0.1, stop_after=1))
        self.assertEqual(notices[0].payload, str(self.request.job_id))
        row = self.repository.reusable("precision-key")
        self.assertEqual(row["id"], analysis_id)
        self.assertEqual(float(row["overhang_ratio"]), measurement()["overhangRatio"])
        validate_measurements(row_measurements(row))
        self.assertEqual(self.database.row(self.request.job_id)["status"], "SUCCEEDED")

    def test_v2_wall_local_is_stored_and_reusable(self):
        numeric_range = measurement_v2("FAILED")
        numeric_range["wallThicknessP01Mm"] = None
        numeric_range["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = (
            "NUMERIC_RANGE_UNSUPPORTED"
        )
        excluded = measurement_v2()
        excluded["measurementStatus"]["wallLocalMinMm"]["excludedObservation"] = {
            "minimumMm": 0.2,
            "reasonCode": "NON_OPPOSING_NORMAL",
            "witness": witness() | {"hitFaceIds": [1, 2]},
        }
        for key, value in (
            ("probed-key", measurement_v2()),
            ("not-run-key", measurement_v2("NOT_RUN")),
            ("excluded-key", excluded),
            ("numeric-range-key", numeric_range),
        ):
            with self.subTest(key=key):
                claim = self.repository.claim(
                    AnalysisRequest.parse(self.database.fixture())
                )
                self.repository.succeed(claim, key, value)
                row = self.repository.reusable(key)
                self.assertEqual(
                    row_measurements(row)["wallLocalMinMm"], value["wallLocalMinMm"]
                )
                self.assertEqual(row["measurement_status"], value["measurementStatus"])
                validate_measurements(row_measurements(row))
                self.assertEqual(
                    row_measurements(row)["wallThicknessP01Mm"],
                    value["wallThicknessP01Mm"],
                )
                self.assertEqual(
                    self.database.row(claim.request.job_id)["status"], "SUCCEEDED"
                )

    def test_two_files_with_same_key_create_only_one_analysis(self):
        first = self.claim()
        second = self.repository.claim(AnalysisRequest.parse(self.database.fixture()))
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [
                pool.submit(self.repository.succeed, c, "shared-key", measurement())
                for c in (first, second)
            ]
            ids = [future.result() for future in futures]
        self.assertEqual(ids[0], ids[1])
        self.assertEqual(self.database.count(), 1)

    def test_existing_incomplete_key_is_not_overwritten(self):
        self.repository.succeed(self.claim(), "incomplete-key", measurement())
        self.sql(
            "UPDATE mesh_analyses SET overhang_ratio=NULL WHERE analysis_key='incomplete-key'"
        )
        second = self.repository.claim(AnalysisRequest.parse(self.database.fixture()))
        with self.assertRaises(WorkerError) as error:
            self.repository.succeed(second, "incomplete-key", measurement())
        self.assertEqual(error.exception.code, "ANALYSIS_KEY_CONFLICT")
        self.assertEqual(self.database.count(), 1)
        self.assertEqual(self.database.row(second.request.job_id)["status"], "RUNNING")

    def test_write_failure_rolls_back_result_and_notification(self):
        claim = self.claim()
        self.sql("""CREATE FUNCTION worker_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN IF NEW.status = 'SUCCEEDED' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$;
            CREATE TRIGGER worker_test_fail BEFORE UPDATE ON analysis_jobs FOR EACH ROW EXECUTE FUNCTION worker_test_fail()""")
        try:
            with self.repository.connect() as listener:
                listener.execute("LISTEN analysis_events")
                with self.assertRaises(psycopg.Error):
                    self.repository.succeed(claim, "rollback-key", measurement())
                self.assertEqual(list(listener.notifies(timeout=0.05)), [])
            self.assertEqual(self.database.count(), 0)
            self.assertEqual(
                self.database.row(self.request.job_id)["status"], "RUNNING"
            )
        finally:
            self.sql(
                "DROP TRIGGER worker_test_fail ON analysis_jobs; DROP FUNCTION worker_test_fail()"
            )

    def test_deadline_expiring_during_insert_rolls_back(self):
        claim = self.claim()
        self.sql("""CREATE FUNCTION worker_test_delay() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN PERFORM pg_sleep(0.2); RETURN NEW; END $$;
            CREATE TRIGGER worker_test_delay BEFORE INSERT ON mesh_analyses FOR EACH ROW EXECUTE FUNCTION worker_test_delay()""")
        try:
            self.sql(
                "UPDATE analysis_jobs SET attempt_deadline_at=clock_timestamp()+interval '0.1 seconds' WHERE id=%s",
                (self.request.job_id,),
            )
            with self.assertRaises(LeaseLost):
                self.repository.succeed(claim, "late-key", measurement())
            self.assertEqual(self.database.count(), 0)
        finally:
            self.sql(
                "DROP TRIGGER worker_test_delay ON mesh_analyses; DROP FUNCTION worker_test_delay()"
            )

    def test_parse_failure_invalidates_only_file_without_success(self):
        claim = self.claim()
        self.assertEqual(
            self.repository.fail(claim, "ANALYZER_PARSE_ERROR", parse_error=True),
            "FAILED",
        )
        row = self.database.row(self.request.job_id)
        self.assertEqual(row["failure_reason"], "PARSE_ERROR")
        with self.repository.connect() as conn:
            self.assertEqual(
                conn.execute(
                    "SELECT status FROM uploaded_files WHERE id=%s",
                    (self.request.file_id,),
                ).fetchone()["status"],
                "INVALID",
            )

    def test_end_to_end_synthetic_success_and_reuse(self):
        queue, storage = FakeQueue(), FakeStorage()
        worker = AnalysisWorker(
            self.repository, queue, storage, "tests.fixtures:analyze", ANALYZER_VERSION
        )
        self.assertEqual(worker.handle(message(self.value)), "SUCCEEDED")
        self.assertEqual(worker.handle(message(self.value)), "SKIPPED")
        second = self.database.fixture()
        self.assertEqual(worker.handle(message(second)), "REUSED")
        self.assertEqual(self.database.count(), 1)
        self.assertTrue(self.database.row(second["jobId"])["reused"])
        self.assertEqual(len(queue.acks), 3)

    def test_end_to_end_incomplete_measurement_does_not_create_success(self):
        worker = AnalysisWorker(
            self.repository,
            FakeQueue(),
            FakeStorage(),
            "tests.fixtures:basic_only",
            ANALYZER_VERSION,
        )
        self.assertEqual(worker.handle(message(self.value)), "QUEUED")
        self.assertEqual(self.database.count(), 0)
        self.assertEqual(
            self.database.row(self.request.job_id)["last_error"],
            "INCOMPLETE_MEASUREMENTS",
        )
