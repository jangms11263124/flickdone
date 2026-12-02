"""CPU 큐·점유·ACK·취소·실제 기하 처리를 폐기 가능한 로컬 DB에서 검증한다."""

import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import hashlib
import json
import logging
import os
import sys
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from psycopg.types.json import Jsonb

from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.pubsub import Message
from analysis_worker.process import run_analyzer
from tests.fixtures import claim as analyzer_claim
from nl3d_cpu.plan import validate_plan
from nl3d_worker.config import Settings
from nl3d_worker.__main__ import main as cpu_main
from nl3d_worker.execution import (
    ContractFailure,
    ExecutionRequest,
    policy_rules,
    prepare,
)
from nl3d_worker.local import LocalSubscription
from nl3d_worker.models import job_public_id
from nl3d_worker.repository import CpuRepository
from nl3d_worker.service import CpuLease, CpuWorker
from tests.database import TestDatabase

PLAN = {
    "generative": None,
    "operations": [{"op": "RESIZE", "axis": "LONGEST", "targetMm": 30}],
}


def message(public_id):
    return Message(
        "ack",
        base64.b64encode(json.dumps({"jobPublicId": public_id}).encode()).decode(),
    )


class MemoryStorage:
    """클라우드 통신 대신 바이트를 보관한다. 기하 처리·DB·하위 프로세스는 실제 실행."""

    def __init__(self):
        self.objects = {}
        self.types = {}

    def download(self, key, path, size, checkpoint):
        checkpoint()
        data = self.objects[key]
        if len(data) != size:
            raise WorkerError("SOURCE_SIZE_MISMATCH")
        path.write_bytes(data)
        return hashlib.sha256(data).hexdigest()

    def upload(self, key, path, checkpoint, *, content_type):
        checkpoint()
        self.objects[key] = path.read_bytes()
        self.types[key] = content_type


class CpuValidationTests(unittest.TestCase):
    def test_message_is_only_job_public_id(self):
        self.assertEqual(job_public_id(message("mjb_test")), "mjb_test")
        for value in (
            None,
            "???",
            base64.b64encode(b'{"jobPublicId":"mjb_ok","plan":{}}').decode(),
            base64.b64encode(b"[]").decode(),
        ):
            with self.subTest(value=value), self.assertRaises(WorkerError):
                job_public_id(Message("a", value))

    def test_malformed_faces_and_optional_numbers_are_field_errors(self):
        for face in ([], {}, None, 1, True):
            plan = {
                "operations": [
                    {"op": "HOLE", "face": face, "through": True, "diameterMm": 3}
                ]
            }
            self.assertTrue(
                any(e["path"].endswith("face") for e in validate_plan(plan))
            )
        for value in (None, float("nan"), float("inf"), -float("inf"), 10**1000):
            self.assertTrue(
                validate_plan(
                    {"operations": [{"op": "KEYRING_LOOP", "holeDiameterMm": value}]}
                )
            )
            self.assertTrue(
                validate_plan(
                    {
                        "operations": [
                            {
                                "op": "HOLE",
                                "diameterMm": 3,
                                "through": True,
                                "offsetMm": {"u": value},
                            }
                        ]
                    }
                )
            )

    def test_policy_snapshot_and_invalid_policy(self):
        snapshot = {
            "settings": {
                "DFM": {
                    "min_wall_fail_mm": 0.5,
                    "min_feature_warn_mm": 0.4,
                    "overhang_warn_ratio": 0.2,
                },
                "PRICING": {"default_machine_code": "test"},
            },
            "machineProfiles": [
                {
                    "code": "test",
                    "active": True,
                    "buildXMm": 10,
                    "buildYMm": 20,
                    "buildZMm": 30,
                }
            ],
        }
        self.assertEqual(policy_rules(snapshot)["build_volume_mm"], (10, 20, 30))
        self.assertEqual(policy_rules(None), {})
        with self.assertRaises(WorkerError):
            policy_rules({})

    def prepared(self, row, **repository):
        """DB 없이 prepare만 실행한다. 정책은 개발 기본값(None)."""
        repo = Mock(**repository)
        repo.policy.return_value = None
        row = {"plan": PLAN, "output": {}, "public_id": "mjb_prep", **row}
        return prepare(repo, SimpleNamespace(row=row)), repo

    def test_prepare_inputs_for_each_source(self):
        attempt = str(uuid4())
        key = f"model-jobs/mjb_prep/{attempt}/baked.glb"
        gpu = {
            "attemptId": attempt,
            "files": {"baked.glb": {"key": key, "sizeBytes": 9}},
            "mmPerUnit": 2.5,
        }
        base = {"plan": PLAN, "minWallMm": 0.6, "rules": {}}
        (result, _) = self.prepared(
            {"kind": "GENERATE", "gpu_output": gpu, "output": {"maxDimensionMm": 40}}
        )
        self.assertEqual(
            result,
            (
                key,
                9,
                "glb",
                ExecutionRequest(
                    "MM", {**base, "sourceKind": "GPU_BAKED", "maxDimensionMm": 40}
                ),
                None,
            ),
        )
        for openings, extra in (
            (["TOP"], {"sourceOpenings": ["TOP"]}),
            (None, {}),
        ):
            with self.subTest(openings=openings):
                (result, repo) = self.prepared(
                    {"kind": "SHAPE_EDIT", "gpu_output": gpu},
                    **{"generated_openings.return_value": openings},
                )
                self.assertEqual(
                    result[3].settings,
                    {**base, "sourceKind": "GPU_BAKED", "mmPerUnit": 2.5, **extra},
                )
        (result, repo) = self.prepared(
            {"kind": "PRECISE_EDIT", "output": {"minWallMm": 1}},
            **{
                "source.return_value": {
                    "storage_key": "files/a.obj",
                    "size_bytes": 7,
                    "unit": "INCH",
                    "format": "OBJ",
                    "sha256": "a" * 64,
                }
            },
        )
        self.assertEqual(
            result,
            (
                "files/a.obj",
                7,
                "obj",
                ExecutionRequest(
                    "INCH", {**base, "minWallMm": 1, "sourceKind": "UPLOAD"}
                ),
                "a" * 64,
            ),
        )
        repo.source_job.assert_not_called()
        print_key = "model-jobs/mjb_src/attempt/result.stl"
        (result, repo) = self.prepared(
            {"kind": "PRECISE_EDIT", "source_job_id": 5},
            **{
                "source_job.return_value": {
                    "public_id": "mjb_src",
                    "result": {
                        "files": [
                            {
                                "role": "PRINT",
                                "key": print_key,
                                "sizeBytes": 11,
                                "sha256": "b" * 64,
                            }
                        ]
                    },
                }
            },
        )
        self.assertEqual(
            result,
            (
                print_key,
                11,
                "stl",
                ExecutionRequest("MM", {**base, "sourceKind": "UPLOAD"}),
                "b" * 64,
            ),
        )
        repo.source.assert_not_called()

    def test_prepare_rejects_unusable_sources(self):
        attempt = str(uuid4())
        good = {
            "attemptId": attempt,
            "files": {
                "baked.glb": {
                    "key": f"model-jobs/mjb_prep/{attempt}/baked.glb",
                    "sizeBytes": 9,
                }
            },
        }
        wrong_key = {
            **good,
            "files": {"baked.glb": {"key": "model-jobs/x/baked.glb", "sizeBytes": 9}},
        }
        upload = {
            "storage_key": "files/a.stl",
            "size_bytes": 7,
            "unit": "MM",
            "format": "STL",
            "sha256": None,
        }
        for row, repository in (
            ({"kind": "GENERATE", "gpu_output": None}, {}),
            ({"kind": "GENERATE", "gpu_output": wrong_key}, {}),
            ({"kind": "SHAPE_EDIT", "gpu_output": good}, {}),
            ({"kind": "PRECISE_EDIT"}, {"source.return_value": None}),
            (
                {"kind": "PRECISE_EDIT"},
                {"source.return_value": {**upload, "format": "GLB"}},
            ),
            (
                {"kind": "PRECISE_EDIT"},
                {"source.return_value": {**upload, "unit": "CM"}},
            ),
            (
                {"kind": "PRECISE_EDIT"},
                {"source.return_value": {**upload, "storage_key": ""}},
            ),
            (
                {"kind": "PRECISE_EDIT", "source_job_id": 5},
                {"source_job.return_value": None},
            ),
        ):
            with (
                self.subTest(row=row, repository=repository),
                self.assertRaises(ContractFailure) as error,
            ):
                self.prepared(row, **repository)
            self.assertEqual(error.exception.failure["code"], "SOURCE_UNREADABLE")
        with self.assertRaises(WorkerError) as error:
            self.prepared(
                {"kind": "GENERATE", "gpu_output": good, "output": {"minWallMm": 0}}
            )
        self.assertEqual(error.exception.code, "CPU_OUTPUT_INVALID")

    def test_claim_rejects_first_attempt_only_without_connecting(self):
        repository = CpuRepository("postgresql://localhost/unused")
        with (
            patch.object(repository, "connect") as connect,
            self.assertRaises(NotImplementedError),
        ):
            repository.claim("mjb_x", first_attempt_only=True)
        connect.assert_not_called()

    def test_configuration_validation_does_not_connect(self):
        env = {
            "DATABASE_URL": "postgresql://localhost/test",
            "STORAGE_ENDPOINT": "http://localhost:9000",
            "STORAGE_BUCKET": "test",
            "STORAGE_ACCESS_KEY": "test",
            "STORAGE_SECRET_KEY": "test",
        }
        with patch.dict(os.environ, env, clear=True):
            settings = Settings.from_env(mode="local")
            self.assertEqual(settings.attempt_seconds, 600)
            self.assertEqual(settings.rss_limit_bytes, 7 * 1024**3)
            for changes in (
                {"NODE_ENV": "production"},
                {"DATABASE_URL": "postgresql://remote.invalid/test"},
                {"PGHOSTADDR": "remote.invalid"},
                {"NL3D_WORKER_ATTEMPT_SECONDS": "601"},
                {"NL3D_WORKER_RSS_LIMIT_MIB": "7169"},
            ):
                with (
                    patch.dict(os.environ, changes),
                    self.assertRaises((ValueError, WorkerError)),
                ):
                    Settings.from_env(mode="local")
            with self.assertRaises(WorkerError):
                Settings.from_env()

    def test_lease_timeout_and_lost_ownership(self):
        claim = Mock(deadline=10)
        lease = CpuLease(Mock(), claim, clock=lambda: 11)
        with self.assertRaisesRegex(WorkerError, "CPU_ATTEMPT_TIMEOUT"):
            lease.check()
        lease.lost.set()
        lease.deadline = 12
        with self.assertRaises(LeaseLost):
            lease.check()

    def test_heartbeat_runs_outside_execution(self):
        repo = Mock()
        with CpuLease(repo, Mock(deadline=time.monotonic() + 5), interval=0.01):
            time.sleep(0.05)
        self.assertGreater(repo.heartbeat.call_count, 0)

    def test_cli_check_config_never_constructs_network_clients(self):
        with (
            patch.object(sys, "argv", ["nl3d_worker", "--check-config"]),
            patch("nl3d_worker.__main__.Settings.from_env"),
            patch("nl3d_worker.__main__.CpuRepository") as repo,
            patch("nl3d_worker.__main__.ObjectStorage") as storage,
        ):
            self.assertEqual(cpu_main(), 0)
            repo.assert_not_called()
            storage.assert_not_called()

    def test_cli_local_once_closes_clients(self):
        settings = Mock(attempt_seconds=600, rss_limit_bytes=1024)
        with (
            patch.object(sys, "argv", ["nl3d_worker", "--mode", "local", "--once"]),
            patch("nl3d_worker.__main__.Settings.from_env", return_value=settings),
            patch("nl3d_worker.__main__.CpuRepository"),
            patch("nl3d_worker.__main__.LocalSubscription") as queue,
            patch("nl3d_worker.__main__.KakaoSubscription") as remote,
            patch("nl3d_worker.__main__.ObjectStorage") as storage,
            patch("nl3d_worker.__main__.run_loop", return_value=0) as run,
        ):
            self.assertEqual(cpu_main(), 0)
            self.assertEqual(run.call_args.kwargs, {"local": True, "once": True})
            queue.return_value.close.assert_called_once()
            storage.return_value.close.assert_called_once()
            remote.assert_not_called()

    def test_cli_prints_korean_prefix_before_job_lines(self):
        """실행 진입점이 한국어 설명을 붙이는 형식을 쓴다(예전에는 `LEVEL message`만이라 영어만 나왔다)."""
        with (
            patch.object(sys, "argv", ["nl3d_worker", "--check-config"]),
            patch("nl3d_worker.__main__.Settings.from_env"),
            patch("nl3d_worker.__main__.logging.basicConfig") as configure,
        ):
            self.assertEqual(cpu_main(), 0)
        (handler,) = configure.call_args.kwargs["handlers"]
        record = logging.LogRecord(
            "worker.job",
            logging.INFO,
            __file__,
            1,
            "JOB_RECEIVED worker=nl3d",
            (),
            None,
        )
        record.say = "말로 만들기 후처리 요청 받음"
        self.assertEqual(
            handler.formatter.format(record),
            "INFO [말로 만들기 후처리 요청 받음] JOB_RECEIVED worker=nl3d",
        )

    def test_cli_once_requires_explicit_local_mode(self):
        with (
            patch.object(sys, "argv", ["nl3d_worker", "--once"]),
            patch("sys.stderr"),
            self.assertRaises(SystemExit),
        ):
            cpu_main()

    def test_cpu_child_is_stopped_on_time_memory_and_heartbeat_loss(self):
        for cause in ("time", "memory", "heartbeat"):
            with self.subTest(cause=cause), tempfile.TemporaryDirectory() as folder:
                directory = Path(folder)
                source = directory / "source.stl"
                source.write_bytes(b"input")
                c = analyzer_claim(remaining=5)
                c = replace(
                    c, deadline=time.monotonic() + (0.4 if cause == "time" else 5)
                )
                repo = Mock()
                if cause == "heartbeat":
                    repo.heartbeat.side_effect = LeaseLost()
                began = time.monotonic()
                with (
                    CpuLease(repo, c, interval=0.05) as lease,
                    self.assertRaises(WorkerError) as error,
                ):
                    run_analyzer(
                        "tests.fixtures:slow_analyze",
                        source,
                        c,
                        directory,
                        lease,
                        memory_limit_bytes=1 if cause == "memory" else 5 * 1024**3,
                        direct_python=True,
                    )
                self.assertEqual(
                    error.exception.code,
                    {
                        "time": "CPU_ATTEMPT_TIMEOUT",
                        "memory": "ANALYZER_MEMORY_LIMIT",
                        "heartbeat": "LEASE_LOST",
                    }[cause],
                )
                self.assertLess(time.monotonic() - began, 4)


@unittest.skipUnless(os.environ.get("DATABASE_URL"), "로컬 DB 필요")
class CpuDatabaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.database = TestDatabase()
        cls.repo = CpuRepository(cls.database.url)

    @classmethod
    def tearDownClass(cls):
        cls.database.close()

    def setUp(self):
        with self.repo.connect() as conn:
            conn.execute("TRUNCATE users, guest_sessions, outbox_events CASCADE")
        self.queue = Mock()
        self.storage = MemoryStorage()

    def fixture(self, *, plan=None, kind="PRECISE_EDIT", output=None, gpu=None):
        owner, source, job = uuid4(), uuid4(), uuid4()
        public_id = "mjb_" + uuid4().hex[:16]
        with self.repo.connect() as conn, conn.transaction():
            conn.execute(
                "INSERT INTO users(id,public_id,email,role,status) VALUES (%s,%s,%s,'CUSTOMER','ACTIVE')",
                (owner, "usr_" + uuid4().hex[:16], uuid4().hex + "@example.invalid"),
            )
            conn.execute(
                """INSERT INTO uploaded_files(id,public_id,owner_id,kind,format,unit,upload_key,storage_key,size_bytes,status)
                VALUES (%s,%s,%s,'MODEL','STL','MM','uploads/test','files/test',5,'UPLOADED')""",
                (source, "fil_" + uuid4().hex[:16], owner),
            )
            conn.execute(
                """INSERT INTO model_jobs(id,public_id,customer_id,kind,source_file_id,plan,output,status,job_deadline_at,gpu_output)
                VALUES (%s,%s,%s,%s,%s,%s,%s,'WAITING_CPU',clock_timestamp()+interval '30 minutes',%s)""",
                (
                    job,
                    public_id,
                    owner,
                    kind,
                    None if kind == "GENERATE" else source,
                    Jsonb(plan or PLAN),
                    Jsonb(output or {}),
                    Jsonb(gpu) if gpu else None,
                ),
            )
            conn.execute(
                "INSERT INTO outbox_events(id,event_type,aggregate_id,payload) VALUES (%s,'MODEL_JOB_CPU_REQUESTED',%s,%s)",
                (uuid4(), job, Jsonb({"jobPublicId": public_id})),
            )
        self.storage.objects["files/test"] = b"input"
        return public_id

    def row(self, public_id):
        with self.repo.connect() as conn:
            return conn.execute(
                "SELECT * FROM model_jobs WHERE public_id=%s", (public_id,)
            ).fetchone()

    def change(self, public_id, assignments):
        # 테스트 내부 상수만 SQL 식으로 사용한다.
        with self.repo.connect() as conn:
            conn.execute(
                f"UPDATE model_jobs SET {assignments} WHERE public_id=%s", (public_id,)
            )

    def worker(self, runner):
        return CpuWorker(self.repo, self.queue, self.storage, runner=runner)

    def test_concurrent_claim_once_and_duplicate_ack(self):
        public_id = self.fixture()
        with ThreadPoolExecutor(2) as pool:
            claims = list(pool.map(self.repo.claim, [public_id, public_id]))
        self.assertEqual(sum(c is not None for c in claims), 1)
        self.assertEqual(self.row(public_id)["attempts"], 1)
        self.assertEqual(self.worker(Mock()).handle(message(public_id)), "SKIPPED")
        self.queue.ack.assert_called_once()

    def test_heartbeat_fences_cancelled_and_expired_attempt(self):
        public_id = self.fixture()
        claim = self.repo.claim(public_id)
        self.repo.heartbeat(claim)
        self.change(public_id, "status='CANCELED', attempt_id=NULL, lease_until=NULL")
        with self.assertRaises(LeaseLost):
            self.repo.heartbeat(claim)
        self.assertFalse(self.repo.finish(claim, result={"stale": True}))
        self.assertTrue(self.repo.fenced_out(claim))

    def test_expired_deadline_and_attempt_limit_not_claimed(self):
        for assignments in (
            "job_deadline_at=now()-interval '1 second'",
            "attempts=3",
            "status='SUCCEEDED'",
            "status='FAILED'",
            "status='CANCELED'",
            "status='GPU_RUNNING'",
        ):
            public_id = self.fixture()
            self.change(public_id, assignments)
            self.assertIsNone(self.repo.claim(public_id))

    def test_retry_atomic_backoff_then_final_failure(self):
        public_id = self.fixture()
        for attempt in range(1, 4):
            claim = self.repo.claim(public_id)
            self.assertIsNotNone(claim)
            # 다시 대기인지 시도 소진인지 돌려준다(로그의 JOB_RETRY·JOB_FAILED)
            self.assertEqual(
                self.repo.retry(claim, "STORAGE_UNAVAILABLE"),
                "WAITING_CPU" if attempt < 3 else "FAILED",
            )
            row = self.row(public_id)
            self.assertIsNone(row["attempt_id"])
            self.assertEqual(row["attempts"], attempt)
            if attempt < 3:
                self.assertEqual(row["status"], "WAITING_CPU")
                self.assertIsNone(self.repo.claim(public_id))
                with self.repo.connect() as conn:
                    event = conn.execute(
                        "SELECT * FROM outbox_events WHERE aggregate_id=%s",
                        (row["id"],),
                    ).fetchone()
                self.assertEqual(event["status"], "PENDING")
                self.assertGreater(
                    (event["available_at"] - row["updated_at"]).total_seconds(), 59
                )
                self.change(public_id, "updated_at=now()-interval '2 minutes'")
            else:
                self.assertEqual(row["status"], "FAILED")
                self.assertEqual(row["failure"]["code"], "WORKER_LOST")

    def test_local_poll_preserves_publish_state_on_retry(self):
        public_id = self.fixture()
        local = CpuRepository(self.database.url, local=True)
        with self.repo.connect() as conn:
            conn.execute(
                "UPDATE outbox_events SET status='PUBLISHED', published_at=now(),publish_attempts=4"
            )
        local_queue = LocalSubscription(local)
        claim = local.claim(job_public_id(local_queue.pull()[0]))
        local.retry(claim, "CPU_ATTEMPT_TIMEOUT")
        self.assertEqual(local_queue.pull(), [])
        with self.repo.connect() as conn:
            event = conn.execute("SELECT * FROM outbox_events").fetchone()
        self.assertEqual((event["status"], event["publish_attempts"]), ("PUBLISHED", 4))
        self.assertIsNotNone(event["published_at"])
        self.assertEqual(self.row(public_id)["status"], "WAITING_CPU")

    def test_contract_failure_saved_before_ack(self):
        public_id = self.fixture()
        runner = Mock(
            return_value={
                "stage": {
                    "failure": {
                        "code": "PLAN_INVALID",
                        "details": {
                            "fields": [
                                {
                                    "path": "plan.operations.0.face",
                                    "reason": "값이 필요합니다.",
                                }
                            ]
                        },
                    }
                }
            }
        )
        self.queue.ack.side_effect = lambda _: self.assertEqual(
            self.row(public_id)["status"], "FAILED"
        )
        self.worker(runner).handle(message(public_id))
        failure = self.row(public_id)["failure"]
        self.assertEqual(failure["code"], "PLAN_INVALID")
        self.assertEqual(
            failure["details"]["fields"][0]["path"], "plan.operations.0.face"
        )
        self.assertEqual(failure["details"]["fields"][0]["reason"], "값이 필요합니다.")

    def test_transient_and_late_cancel_and_database_failure_ack_rules(self):
        public_id = self.fixture()
        runner = Mock(side_effect=WorkerError("ANALYZER_MEMORY_LIMIT"))
        self.worker(runner).handle(message(public_id))
        self.assertEqual(self.row(public_id)["status"], "WAITING_CPU")
        self.queue.ack.assert_called_once()
        self.queue.reset_mock()
        public_id = self.fixture()

        def cancel(*_args, **_kwargs):
            self.change(
                public_id, "status='CANCELED', attempt_id=NULL, lease_until=NULL"
            )
            raise LeaseLost()

        self.worker(cancel).handle(message(public_id))
        self.assertEqual(self.row(public_id)["status"], "CANCELED")
        self.queue.ack.assert_called_once()
        self.queue.reset_mock()
        public_id = self.fixture()
        with (
            patch.object(
                self.repo, "retry", side_effect=RuntimeError("DB unavailable")
            ),
            self.assertRaises(RuntimeError),
        ):
            self.worker(runner).handle(message(public_id))
        self.queue.ack.assert_not_called()

    def test_retry_then_completion_logs_follow_the_stored_attempt(self):
        public_id = self.fixture()
        failing = Mock(side_effect=WorkerError("ANALYZER_MEMORY_LIMIT"))
        with self.assertLogs("worker.job", "INFO") as logs:
            self.worker(failing).handle(message(public_id))
        lines = [r.getMessage() for r in logs.records]
        self.assertIn(f"JOB_CLAIMED worker=nl3d job={public_id} attempt=1", lines[1])
        retry = next(r for r in logs.records if r.getMessage().startswith("JOB_RETRY"))
        self.assertEqual(retry.levelname, "WARNING")
        self.assertIn("attempt=1 code=ANALYZER_MEMORY_LIMIT", retry.getMessage())
        self.assertTrue(any(line.startswith("STAGE_FAILED") for line in lines))
        self.change(public_id, "updated_at=now()-interval '2 minutes'")
        runner = Mock(return_value={"stage": {"result": {}}})
        stored = {"dfmPreview": {"verdict": "WARN"}, "warnings": [{"code": "A"}]}
        with (
            patch("nl3d_worker.service.upload_result", return_value=stored),
            self.assertLogs("worker.job", "INFO") as logs,
        ):
            self.assertEqual(
                self.worker(runner).handle(message(public_id)), "COMPLETED"
            )
        done = logs.records[-1].getMessage()
        self.assertRegex(
            done,
            rf"^JOB_COMPLETED worker=nl3d job={public_id} attempt=2 "
            r"seconds=\d+\.\d\d dfm=WARN warnings=1$",
        )
        self.assertEqual(self.row(public_id)["status"], "SUCCEEDED")

    def test_new_attempt_cannot_be_overwritten_by_old_attempt(self):
        public_id = self.fixture()
        old = self.repo.claim(public_id)
        self.change(public_id, "status='WAITING_CPU',attempt_id=NULL,lease_until=NULL")
        current = self.repo.claim(public_id)
        self.assertNotEqual(old.attempt_id, current.attempt_id)
        self.assertEqual(old.row["started_at"], current.row["started_at"])
        self.assertFalse(self.repo.finish(old, result={"old": True}))
        self.assertTrue(self.repo.finish(current, result={"current": True}))
        self.assertEqual(self.row(public_id)["result"], {"current": True})

    def test_retry_outbox_failure_rolls_back_job_and_never_acks(self):
        public_id = self.fixture()
        with self.repo.connect() as conn:
            conn.execute(
                "CREATE FUNCTION cpu_retry_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test'; END $$"
            )
            conn.execute(
                "CREATE TRIGGER cpu_retry_test_fail BEFORE UPDATE ON outbox_events FOR EACH ROW EXECUTE FUNCTION cpu_retry_test_fail()"
            )
        try:
            with self.assertRaises(Exception):
                self.worker(
                    Mock(side_effect=WorkerError("STORAGE_UNAVAILABLE"))
                ).handle(message(public_id))
            self.assertEqual(self.row(public_id)["status"], "CPU_RUNNING")
            self.queue.ack.assert_not_called()
        finally:
            with self.repo.connect() as conn:
                conn.execute("DROP TRIGGER cpu_retry_test_fail ON outbox_events")
                conn.execute("DROP FUNCTION cpu_retry_test_fail()")

    def test_claim_and_terminal_save_notify_committed_state(self):
        public_id = self.fixture()
        with self.repo.connect() as listener:
            listener.execute("LISTEN model_job_events")
            claim = self.repo.claim(public_id)
            self.repo.finish(claim, result={"saved": True})
            notifications = list(listener.notifies(timeout=0.5, stop_after=2))
        self.assertEqual([n.payload for n in notifications], [public_id, public_id])
        self.assertEqual(self.row(public_id)["status"], "SUCCEEDED")

    def test_shape_edit_missing_scale_is_terminal_not_retried(self):
        attempt = uuid4()
        public_id = self.fixture(kind="SHAPE_EDIT")
        gpu = {
            "attemptId": str(attempt),
            "files": {
                "baked.glb": {
                    "key": f"model-jobs/{public_id}/{attempt}/baked.glb",
                    "sizeBytes": 5,
                }
            },
        }
        with self.repo.connect() as conn:
            conn.execute(
                "UPDATE model_jobs SET gpu_output=%s WHERE public_id=%s",
                (Jsonb(gpu), public_id),
            )
        self.worker(Mock()).handle(message(public_id))
        row = self.row(public_id)
        self.assertEqual(row["failure"]["code"], "SOURCE_UNREADABLE")
        self.assertFalse(row["failure"]["retryable"])
        self.assertEqual(row["attempts"], 1)

    def source_job_fixture(self, *, result=None):
        """다 만든 생성 작업(원본)과 다른 고객 하나를 만든다(178)."""
        owner, other, source = uuid4(), uuid4(), uuid4()
        source_public = "mjb_" + uuid4().hex[:16]
        key = f"model-jobs/{source_public}/{uuid4()}/result.stl"
        if result is None:
            result = {
                "files": [
                    {
                        "name": "result.stl",
                        "role": "PRINT",
                        "key": key,
                        "sizeBytes": 5,
                        "sha256": hashlib.sha256(b"input").hexdigest(),
                    }
                ]
            }
        with self.repo.connect() as conn, conn.transaction():
            for user in (owner, other):
                conn.execute(
                    "INSERT INTO users(id,public_id,email,role,status) VALUES (%s,%s,%s,'CUSTOMER','ACTIVE')",
                    (user, "usr_" + uuid4().hex[:16], uuid4().hex + "@example.invalid"),
                )
            conn.execute(
                """INSERT INTO model_jobs(id,public_id,customer_id,kind,plan,output,status,job_deadline_at,result)
                VALUES (%s,%s,%s,'GENERATE',%s,%s,'SUCCEEDED',clock_timestamp()+interval '30 minutes',%s)""",
                (
                    source,
                    source_public,
                    owner,
                    Jsonb(
                        {
                            "generative": {"mode": "GENERATE", "promptEn": "A box."},
                            "operations": [],
                        }
                    ),
                    Jsonb({"maxDimensionMm": 40}),
                    Jsonb(result),
                ),
            )
        return owner, other, source, key

    def edit_of(self, customer, source):
        """source 작업의 결과를 원본으로 고치는 정밀 편집 작업."""
        job, public_id = uuid4(), "mjb_" + uuid4().hex[:16]
        with self.repo.connect() as conn, conn.transaction():
            conn.execute(
                """INSERT INTO model_jobs(id,public_id,customer_id,kind,source_job_id,plan,output,status,job_deadline_at)
                VALUES (%s,%s,%s,'PRECISE_EDIT',%s,%s,%s,'WAITING_CPU',clock_timestamp()+interval '30 minutes')""",
                (job, public_id, customer, source, Jsonb(PLAN), Jsonb({})),
            )
            conn.execute(
                "INSERT INTO outbox_events(id,event_type,aggregate_id,payload) VALUES (%s,'MODEL_JOB_CPU_REQUESTED',%s,%s)",
                (uuid4(), job, Jsonb({"jobPublicId": public_id})),
            )
        return public_id

    def test_source_job_result_is_precise_edit_input(self):
        owner, _other, source, key = self.source_job_fixture()
        claim = self.repo.claim(self.edit_of(owner, source))
        got_key, size, ext, execution, digest = prepare(self.repo, claim)
        self.assertEqual((got_key, size, ext), (key, 5, "stl"))
        self.assertEqual(execution.unit, "MM")
        self.assertEqual(execution.settings["sourceKind"], "UPLOAD")
        self.assertEqual(digest, hashlib.sha256(b"input").hexdigest())

    def test_source_job_unusable_is_source_unreadable(self):
        good = {
            "name": "result.stl",
            "role": "PRINT",
            "sizeBytes": 5,
            "sha256": "a" * 64,
        }
        cases = {
            "다른 작업의 키": {
                "files": [{**good, "key": "model-jobs/mjb_other/x/result.stl"}]
            },
            "출력 파일 없음": {"files": []},
            "해시 없음": {"files": [{**good, "key": None, "sha256": None}]},
        }
        for label, result in cases.items():
            with self.subTest(label):
                owner, _other, source, _key = self.source_job_fixture(result=result)
                claim = self.repo.claim(self.edit_of(owner, source))
                with self.assertRaises(ContractFailure) as raised:
                    prepare(self.repo, claim)
                self.assertEqual(raised.exception.failure["code"], "SOURCE_UNREADABLE")
        with self.subTest("남의 작업"):
            _owner, other, source, _key = self.source_job_fixture()
            claim = self.repo.claim(self.edit_of(other, source))
            with self.assertRaises(ContractFailure):
                prepare(self.repo, claim)

    def test_gpu_generation_and_shape_scale_input(self):
        for kind in ("GENERATE", "SHAPE_EDIT"):
            public_id = self.fixture(kind=kind, output={"maxDimensionMm": 55})
            attempt = uuid4()
            gpu = {
                "attemptId": str(attempt),
                "mmPerUnit": 1.25,
                "files": {
                    "baked.glb": {
                        "key": f"model-jobs/{public_id}/{attempt}/baked.glb",
                        "sizeBytes": 15,
                    }
                },
            }
            with self.repo.connect() as conn:
                conn.execute(
                    "UPDATE model_jobs SET gpu_output=%s WHERE public_id=%s",
                    (Jsonb(gpu), public_id),
                )
            claim = self.repo.claim(public_id)
            _key, _size, ext, execution, _hash = prepare(self.repo, claim)
            self.assertEqual(ext, "glb")
            self.assertEqual(execution.settings["sourceKind"], "GPU_BAKED")
            self.assertEqual(
                execution.settings[
                    "maxDimensionMm" if kind == "GENERATE" else "mmPerUnit"
                ],
                55 if kind == "GENERATE" else 1.25,
            )

    def test_shape_edit_inherits_the_openings_of_its_generation(self):
        """형태 편집은 원본 사슬 맨 앞 생성 작업의 openings로 속을 채운다(11/16, 껍데기 붕괴)."""
        owner, other = uuid4(), uuid4()
        ids = {name: uuid4() for name in ("gen", "edit1", "edit2", "foreign")}

        def insert(conn, job, kind, customer, source, plan):
            conn.execute(
                """INSERT INTO model_jobs(id,public_id,customer_id,kind,source_job_id,plan,output,status,job_deadline_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,'SUCCEEDED',clock_timestamp()+interval '30 minutes')""",
                (
                    job,
                    "mjb_" + uuid4().hex[:16],
                    customer,
                    kind,
                    source,
                    Jsonb(plan),
                    Jsonb({}),
                ),
            )

        gen = {"mode": "GENERATE", "promptEn": "A cup.", "openings": ["TOP"]}
        edit = {"mode": "SHAPE_EDIT", "promptEn": "Add a handle to the cup."}
        with self.repo.connect() as conn, conn.transaction():
            for user in (owner, other):
                conn.execute(
                    "INSERT INTO users(id,public_id,email,role,status) VALUES (%s,%s,%s,'CUSTOMER','ACTIVE')",
                    (user, "usr_" + uuid4().hex[:16], uuid4().hex + "@example.invalid"),
                )
            insert(
                conn,
                ids["gen"],
                "GENERATE",
                owner,
                None,
                {"generative": gen, "operations": []},
            )
            insert(
                conn,
                ids["edit1"],
                "SHAPE_EDIT",
                owner,
                ids["gen"],
                {"generative": edit, "operations": []},
            )
            insert(
                conn,
                ids["edit2"],
                "SHAPE_EDIT",
                owner,
                ids["edit1"],
                {"generative": edit, "operations": []},
            )
        claim = SimpleNamespace(
            row={"source_job_id": ids["edit2"], "customer_id": owner}
        )
        self.assertEqual(self.repo.generated_openings(claim), ["TOP"])
        # 남의 사슬·원본 없음은 모름(None): 기본(아래로 난 구멍만 채움)이 적용된다
        foreign = SimpleNamespace(
            row={"source_job_id": ids["edit2"], "customer_id": other}
        )
        self.assertIsNone(self.repo.generated_openings(foreign))
        upload = SimpleNamespace(row={"source_job_id": None, "customer_id": owner})
        self.assertIsNone(self.repo.generated_openings(upload))

    def test_actual_subprocess_success_and_outside_hole_failure(self):
        import trimesh

        for fail in (False, True):
            plan = (
                PLAN
                if not fail
                else {
                    "generative": None,
                    "operations": [
                        {
                            "op": "HOLE",
                            "face": "TOP",
                            "diameterMm": 3,
                            "through": True,
                            "offsetMm": {"u": 1000},
                        }
                    ],
                }
            )
            public_id = self.fixture(plan=plan)
            data = trimesh.creation.box(extents=(20, 20, 10)).export(file_type="stl")
            self.storage.objects["files/test"] = data
            with self.repo.connect() as conn:
                conn.execute("UPDATE uploaded_files SET size_bytes=%s", (len(data),))
            worker = CpuWorker(self.repo, self.queue, self.storage)
            started = time.monotonic()
            worker.handle(message(public_id))
            elapsed = time.monotonic() - started
            row = self.row(public_id)
            if fail:
                self.assertEqual(row["status"], "FAILED", row["failure"])
                self.assertEqual(row["failure"]["code"], "OPERATION_FAILED")
                self.assertEqual(row["failure"]["details"]["operationIndex"], 0)
            else:
                with self.repo.connect() as conn:
                    event = conn.execute(
                        "SELECT last_error FROM outbox_events WHERE aggregate_id=%s",
                        (row["id"],),
                    ).fetchone()
                self.assertEqual(row["status"], "SUCCEEDED", event)
                self.assertEqual(
                    row["result"]["mesh"]["bboxMm"], {"x": 30.0, "y": 30.0, "z": 15.0}
                )
                self.assertNotIn('"path"', json.dumps(row["result"]["files"]))
                for artifact in row["result"]["files"]:
                    self.assertIn(artifact["key"], self.storage.objects)
                    self.assertEqual(
                        artifact["sha256"],
                        hashlib.sha256(
                            self.storage.objects[artifact["key"]]
                        ).hexdigest(),
                    )
                with tempfile.TemporaryDirectory() as directory:
                    path = Path(directory) / "result.stl"
                    path.write_bytes(
                        self.storage.objects[row["result"]["files"][0]["key"]]
                    )
                    mesh = trimesh.load(path)
                    self.assertTrue(mesh.is_watertight)
            print(
                json.dumps(
                    {
                        "case": "outside_hole" if fail else "resize",
                        "status": row["status"],
                        "seconds": round(elapsed, 3),
                        "peakRssBytes": worker.metrics.get("peakRssBytes", 0),
                    }
                )
            )


class CpuChildDeadlineTests(unittest.TestCase):
    def test_remaining_time_becomes_the_stage_deadline(self):
        # 실행기는 remaining_seconds를 선언한 분석기에만 넘긴다(analysis_worker/child.py).
        # CPU 단계는 이 마감으로 판정마다 정식 분석 기한을 줄인다(nl3d_cpu stage.analysis_seconds)
        from nl3d_worker import child

        settings = {"sourceKind": "GPU_BAKED", "plan": {}, "minWallMm": 0.6}
        with patch.object(child, "run_stage", return_value={}) as run:
            before = time.monotonic()
            child.analyze(
                Path("a.glb"), "MM", settings, Path("."), remaining_seconds=300
            )
            request = run.call_args.args[0]
        self.assertGreaterEqual(request.deadline, before + 300)
        self.assertLess(request.deadline, time.monotonic() + 300.5)
        with patch.object(child, "run_stage", return_value={}) as run:
            child.analyze(Path("a.glb"), "MM", settings, Path("."))
        self.assertIsNone(run.call_args.args[0].deadline)


if __name__ == "__main__":
    unittest.main()
