"""작업 점유·결과 저장은 짧은 트랜잭션으로, 파일 처리는 트랜잭션 밖에서 한다."""

import time
from uuid import uuid4

from psycopg.types.json import Jsonb

from analysis_worker.models import LeaseLost
from analysis_worker.repository import JobRepository
from .models import Claim

EVENT = "MODEL_JOB_CPU_REQUESTED"
ACTIVE = """id = %s AND status = 'CPU_RUNNING' AND attempt_id = %s
 AND lease_until > clock_timestamp() AND job_deadline_at > clock_timestamp()"""
READY = """status = 'WAITING_CPU' AND attempts < 3 AND job_deadline_at > clock_timestamp()
 AND NOT EXISTS (SELECT 1 FROM outbox_events e WHERE e.aggregate_id = model_jobs.id
 AND e.event_type = 'MODEL_JOB_CPU_REQUESTED' AND e.last_error LIKE 'CPU_RETRY:%%'
 AND model_jobs.updated_at > clock_timestamp() - interval '1 minute')"""


class CpuRepository(JobRepository):
    def __init__(self, database_url, *, local=False, attempt_seconds=600):
        super().__init__(database_url)
        self.local, self.attempt_seconds = local, attempt_seconds

    @staticmethod
    def notify(conn, public_id):
        conn.execute("SELECT pg_notify('model_job_events', %s)", (public_id,))

    def claim(self, public_id, *, first_attempt_only=False):
        # 부모(형상 분석)와 같은 인자를 받는다. CPU 워커는 한 작업씩만 처리해 첫 시도만 고르는
        # 점유(동시 실행 자리용)를 쓰지 않는다. 요청되면 조용히 무시하지 않고 거절한다
        if first_attempt_only:
            raise NotImplementedError(
                "first_attempt_only is not supported for CPU jobs"
            )
        attempt_id, started = uuid4(), time.monotonic()
        with self.connect() as conn, conn.transaction():
            row = conn.execute(
                f"""UPDATE model_jobs SET status = 'CPU_RUNNING', attempt_id = %s,
                 attempts = attempts + 1, stage = 'MAKING_PRINTABLE',
                 lease_until = LEAST(clock_timestamp() + interval '90 seconds', job_deadline_at),
                 started_at = COALESCE(started_at, clock_timestamp()), updated_at = clock_timestamp(),
                 failure = NULL WHERE public_id = %s AND {READY}
                 RETURNING *, EXTRACT(EPOCH FROM job_deadline_at-clock_timestamp()) AS remaining""",
                (attempt_id, public_id),
            ).fetchone()
            if row is None:
                return None
            self.notify(conn, public_id)
        remaining = min(float(row["remaining"]), self.attempt_seconds)
        return Claim(row, attempt_id, remaining, started + remaining)

    def next_public_id(self):
        with self.connect() as conn:
            row = conn.execute(
                f"SELECT public_id FROM model_jobs WHERE {READY} ORDER BY created_at LIMIT 1",
                (),
            ).fetchone()
            return row["public_id"] if row else None

    def heartbeat(self, claim):
        with self.connect() as conn:
            row = conn.execute(
                f"""UPDATE model_jobs SET lease_until = LEAST(clock_timestamp() + interval '90 seconds', job_deadline_at)
                WHERE {ACTIVE} RETURNING id""",
                (claim.row["id"], claim.attempt_id),
            ).fetchone()
            if row is None:
                raise LeaseLost()

    def fenced_out(self, claim):
        with self.connect() as conn:
            return (
                conn.execute(
                    f"SELECT id FROM model_jobs WHERE {ACTIVE}",
                    (claim.row["id"], claim.attempt_id),
                ).fetchone()
                is None
            )

    def source(self, claim):
        with self.connect() as conn:
            return conn.execute(
                """SELECT storage_key, size_bytes, unit, format, sha256 FROM uploaded_files
                WHERE id = %s AND owner_id = %s AND kind = 'MODEL' AND status = 'UPLOADED' AND deleted_at IS NULL""",
                (claim.row["source_file_id"], claim.row["customer_id"]),
            ).fetchone()

    def source_job(self, claim):
        """다 만든 내 작업을 원본으로 고칠 때(178): 그 작업의 저장된 결과. 남의 작업·끝나지 않은 작업은 None."""
        with self.connect() as conn:
            return conn.execute(
                """SELECT public_id, result FROM model_jobs
                WHERE id = %s AND customer_id = %s AND status = 'SUCCEEDED'""",
                (claim.row["source_job_id"], claim.row["customer_id"]),
            ).fetchone()

    def generated_openings(self, claim):
        """형태 편집의 열린 면: 원본 작업을 거슬러 올라가 처음 생성(GENERATE) 계획의 openings.

        올린 파일에서 시작했거나(생성 작업 없음) openings가 없던 때의 생성이면 None. 계획을
        검증한 값만 돌려준다(모르는 면 이름이 섞이면 None).
        """
        if not claim.row.get("source_job_id"):
            return None
        with self.connect() as conn:
            row = conn.execute(
                """WITH RECURSIVE chain AS (
                    SELECT id, kind, plan, source_job_id, 0 AS depth FROM model_jobs
                    WHERE id = %s AND customer_id = %s
                  UNION ALL
                    SELECT m.id, m.kind, m.plan, m.source_job_id, c.depth + 1
                    FROM model_jobs m JOIN chain c ON m.id = c.source_job_id
                    WHERE c.kind <> 'GENERATE' AND m.customer_id = %s AND c.depth < 64
                )
                SELECT plan -> 'generative' -> 'openings' AS openings FROM chain
                WHERE kind = 'GENERATE' ORDER BY depth LIMIT 1""",
                (
                    claim.row["source_job_id"],
                    claim.row["customer_id"],
                    claim.row["customer_id"],
                ),
            ).fetchone()
        openings = row["openings"] if row else None
        if not isinstance(openings, list) or not all(
            face in ("TOP", "BOTTOM", "SIDE") for face in openings
        ):
            return None
        return openings

    def policy(self):
        with self.connect() as conn:
            row = conn.execute(
                "SELECT snapshot FROM pricing_policies WHERE status = 'ACTIVE'"
            ).fetchone()
            return row["snapshot"] if row else None

    def uploading(self, claim):
        with self.connect() as conn, conn.transaction():
            row = conn.execute(
                f"UPDATE model_jobs SET stage = 'UPLOADING_RESULT', updated_at = clock_timestamp() WHERE {ACTIVE} RETURNING public_id",
                (claim.row["id"], claim.attempt_id),
            ).fetchone()
            if row is None:
                raise LeaseLost()
            self.notify(conn, row["public_id"])

    def finish(self, claim, *, result=None, failure=None):
        with self.connect() as conn, conn.transaction():
            row = conn.execute(
                f"""UPDATE model_jobs SET status = %s, result = %s, failure = %s,
                 stage = NULL, attempt_id = NULL, lease_until = NULL,
                 updated_at = clock_timestamp(), finished_at = clock_timestamp()
                 WHERE {ACTIVE} RETURNING public_id""",
                (
                    "FAILED" if failure else "SUCCEEDED",
                    Jsonb(result) if result else None,
                    Jsonb(failure) if failure else None,
                    claim.row["id"],
                    claim.attempt_id,
                ),
            ).fetchone()
            if row:
                self.notify(conn, row["public_id"])
            return row is not None

    def retry(self, claim, code):
        failure = {
            "code": "WORKER_LOST",
            "message": "CPU 처리에 실패했어요. 잠시 뒤 다시 시도해 주세요.",
            "retryable": True,
            "details": {},
        }
        # 작업 → outbox 순서. 재대기와 재발행을 하나의 SQL 문장으로 확정한다.
        with self.connect() as conn, conn.transaction():
            row = conn.execute(
                f"""WITH changed AS (
                UPDATE model_jobs SET status = (CASE WHEN attempts < 3 THEN 'WAITING_CPU' ELSE 'FAILED' END)::model_job_status,
                 failure = CASE WHEN attempts < 3 THEN NULL ELSE %s::jsonb END,
                 finished_at = CASE WHEN attempts < 3 THEN NULL ELSE clock_timestamp() END,
                 stage = NULL, attempt_id = NULL, lease_until = NULL, updated_at = clock_timestamp()
                 WHERE {ACTIVE} RETURNING id, public_id, status),
              republished AS (
                UPDATE outbox_events SET status = CASE WHEN %s THEN status ELSE 'PENDING'::outbox_status END,
                 available_at = clock_timestamp() + interval '1 minute', last_error = %s
                 WHERE event_type = 'MODEL_JOB_CPU_REQUESTED'
                  AND aggregate_id IN (SELECT id FROM changed WHERE status = 'WAITING_CPU') RETURNING id)
              SELECT public_id, status FROM changed""",
                (
                    Jsonb(failure),
                    claim.row["id"],
                    claim.attempt_id,
                    self.local,
                    "CPU_RETRY:" + code,
                ),
            ).fetchone()
            if row:
                self.notify(conn, row["public_id"])
            # 'WAITING_CPU'(다시 대기) 또는 'FAILED'(시도 소진). 점유를 잃었으면 None.
            return row["status"] if row else None
