"""Short, fenced PostgreSQL transactions against the existing Drizzle schema."""

from decimal import Decimal
import time
from uuid import UUID

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .models import AnalysisRequest, Claim, LeaseLost, WorkerError, uuid7
from .results import mesh_errors, pin_split, row_measurements, validate_measurements

ACTIVE = """status = 'RUNNING' AND attempt_id = %s
    AND lease_until > clock_timestamp() AND clock_timestamp() < attempt_deadline_at"""
RETURN_ID = " RETURNING id"


def numeric(value):
    # Float -> PostgreSQL numeric casts can discard significant digits before storage.
    return None if value is None else Decimal(str(value))


def jsonb(value):
    return None if value is None else Jsonb(value)


class JobRepository:
    def __init__(self, database_url: str):
        self.database_url = database_url

    def connect(self):
        return psycopg.connect(
            self.database_url,
            autocommit=True,
            row_factory=dict_row,
            connect_timeout=5,
            options="-c statement_timeout=5000 -c lock_timeout=2000",
        )

    def admission(self, request: AnalysisRequest):
        with self.connect() as conn:
            return conn.execute(
                """SELECT f.size_bytes, j.attempts FROM analysis_jobs j
                JOIN uploaded_files f ON f.id = j.file_id
                WHERE j.id = %s AND f.id = %s AND f.storage_key = %s
                  AND f.unit = %s AND j.analyzer_version = %s""",
                (
                    request.job_id,
                    request.file_id,
                    request.storage_key,
                    request.unit,
                    request.analyzer_version,
                ),
            ).fetchone()

    def claim(
        self, request: AnalysisRequest, *, first_attempt_only=False
    ) -> Claim | None:
        attempt_id = uuid7()
        started = time.monotonic()
        with self.connect() as conn:
            row = conn.execute(
                """
                UPDATE analysis_jobs AS j SET status = 'RUNNING', attempt_id = %s,
                    attempts = attempts + 1, attempt_started_at = clock_timestamp(),
                    attempt_deadline_at = LEAST(clock_timestamp() + interval '15 minutes', job_deadline_at),
                    lease_until = LEAST(clock_timestamp() + interval '3 minutes', job_deadline_at),
                    next_attempt_at = NULL, failure_reason = NULL, finished_at = NULL
                FROM uploaded_files AS f
                WHERE j.id = %s AND j.file_id = f.id AND f.id = %s AND f.kind = 'MODEL'
                  AND f.deleted_at IS NULL AND f.status IN ('UPLOADED', 'INVALID')
                  AND f.storage_key = %s AND f.unit = %s AND j.analyzer_version = %s
                  AND j.attempts < j.max_attempts AND clock_timestamp() < j.job_deadline_at
                  AND (NOT %s OR j.attempts = 0)
                  AND ((j.status = 'QUEUED' AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= clock_timestamp())
                        AND (j.attempts > 0 OR clock_timestamp() < j.queue_deadline_at))
                       OR (j.status = 'RUNNING' AND j.lease_until < clock_timestamp()))
                  AND EXISTS (SELECT 1 FROM outbox_events e WHERE e.aggregate_id = j.id
                    AND e.event_type = 'ANALYSIS_REQUESTED' AND e.payload = %s)
                RETURNING j.attempt_id, EXTRACT(EPOCH FROM j.attempt_deadline_at - clock_timestamp()) AS remaining,
                    f.format, f.size_bytes, j.attempts, j.max_attempts
            """,
                (
                    attempt_id,
                    request.job_id,
                    request.file_id,
                    request.storage_key,
                    request.unit,
                    request.analyzer_version,
                    first_attempt_only,
                    Jsonb(request.payload()),
                ),
            ).fetchone()
        if row is None:
            return None
        return Claim(
            request,
            attempt_id,
            float(row["remaining"]),
            row["format"],
            row["size_bytes"],
            started + float(row["remaining"]),
            row["attempts"],
            row["max_attempts"],
        )

    def heartbeat(self, claim: Claim) -> None:
        with self.connect() as conn:
            row = conn.execute(
                """UPDATE analysis_jobs SET
                lease_until = LEAST(clock_timestamp() + interval '3 minutes', attempt_deadline_at)
                WHERE id = %s AND """
                + ACTIVE
                + RETURN_ID,
                (claim.request.job_id, claim.attempt_id),
            ).fetchone()
        if row is None:
            raise LeaseLost()

    def _lock(self, conn, claim):
        row = conn.execute(
            "SELECT id FROM analysis_jobs WHERE id = %s AND " + ACTIVE + " FOR UPDATE",
            (claim.request.job_id, claim.attempt_id),
        ).fetchone()
        if row is None:
            raise LeaseLost()

    def bind_source(self, claim: Claim, digest: str, key: str):
        with self.connect() as conn, conn.transaction():
            self._lock(conn, claim)
            conn.execute(
                "UPDATE uploaded_files SET sha256 = %s WHERE id = %s",
                (digest, claim.request.file_id),
            )
            changed = conn.execute(
                "UPDATE analysis_jobs SET analysis_key = %s WHERE id = %s AND "
                + ACTIVE
                + RETURN_ID,
                (key, claim.request.job_id, claim.attempt_id),
            ).fetchone()
            if changed is None:
                raise LeaseLost()

    def reusable(self, key: str):
        with self.connect() as conn:
            return conn.execute(
                """SELECT m.* FROM mesh_analyses m WHERE m.analysis_key = %s
                AND EXISTS (SELECT 1 FROM analysis_jobs j WHERE j.mesh_analysis_id = m.id AND j.status = 'SUCCEEDED')""",
                (key,),
            ).fetchone()

    def succeed(
        self,
        claim: Claim,
        key: str,
        measurements: dict,
        *,
        reused_id: UUID | None = None,
    ):
        with self.connect() as conn, conn.transaction():
            self._lock(conn, claim)
            analysis_id = reused_id or self._insert_analysis(
                conn, claim, key, measurements
            )
            # Recheck the actual clock after all writes, including lock/unique-index waits.
            changed = conn.execute(
                """UPDATE analysis_jobs SET status = 'SUCCEEDED', mesh_analysis_id = %s, analysis_key = %s,
                reused = %s, failure_reason = NULL, last_error = NULL, finished_at = clock_timestamp(), lease_until = NULL
                WHERE id = %s AND """
                + ACTIVE
                + RETURN_ID,
                (
                    analysis_id,
                    key,
                    reused_id is not None,
                    claim.request.job_id,
                    claim.attempt_id,
                ),
            ).fetchone()
            if changed is None:
                raise LeaseLost()
            conn.execute(
                "UPDATE uploaded_files SET status = 'UPLOADED' WHERE id = %s AND status = 'INVALID'",
                (claim.request.file_id,),
            )
            self._notify(conn, claim)
        return analysis_id

    def fill_pin_split(self, claim: Claim, analysis_id: UUID, value: dict):
        # 다른 작업이 먼저 채웠으면 그대로 둔다
        with self.connect() as conn, conn.transaction():
            self._lock(conn, claim)
            conn.execute(
                "UPDATE mesh_analyses SET pin_split = %s WHERE id = %s AND pin_split IS NULL",
                (Jsonb(value), analysis_id),
            )

    def fill_mesh_errors(self, claim: Claim, analysis_id: UUID, value: dict):
        # 저장 전 분석의 빈 칸만 채운다. 다른 작업이 먼저 채웠으면 그대로 둔다 (S15P31D110-435)
        with self.connect() as conn, conn.transaction():
            self._lock(conn, claim)
            conn.execute(
                "UPDATE mesh_analyses SET mesh_errors = %s WHERE id = %s AND mesh_errors IS NULL",
                (Jsonb(value), analysis_id),
            )

    @staticmethod
    def _insert_analysis(conn, claim, key, value):
        bbox = value["bboxMm"] or {}
        row = conn.execute(
            """INSERT INTO mesh_analyses (
            id, analysis_key, analyzer_version, settings_hash, unit, measured_target, repair_status,
            output_storage_key, preview_storage_key, bbox_x_mm, bbox_y_mm, bbox_z_mm, orientations,
            volume_mm3, surface_area_mm2, overhang_ratio, is_watertight, is_manifold, has_self_intersection,
            triangle_count, wall_thickness_p01_mm, wall_local_min_mm, min_feature_mm, has_enclosed_cavity,
            measurement_status, features, pin_split, mesh_errors)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (analysis_key) DO NOTHING RETURNING id""",
            (
                uuid7(),
                key,
                claim.request.analyzer_version,
                claim.request.settings_digest,
                claim.request.unit,
                value["measuredTarget"],
                value["repairStatus"],
                value["outputStorageKey"],
                value["previewStorageKey"],
                numeric(bbox.get("x")),
                numeric(bbox.get("y")),
                numeric(bbox.get("z")),
                jsonb(value["orientations"]),
                numeric(value["volumeMm3"]),
                numeric(value["surfaceAreaMm2"]),
                numeric(value["overhangRatio"]),
                value["isWatertight"],
                value["isManifold"],
                value["hasSelfIntersection"],
                value["triangleCount"],
                numeric(value["wallThicknessP01Mm"]),
                numeric(value.get("wallLocalMinMm")),
                numeric(value["minFeatureMm"]),
                value["hasEnclosedCavity"],
                jsonb(value["measurementStatus"]),
                jsonb(value.get("features")),
                jsonb(pin_split(value)),
                jsonb(mesh_errors(value)),
            ),
        ).fetchone()
        if row:
            return row["id"]
        existing = conn.execute(
            "SELECT * FROM mesh_analyses WHERE analysis_key = %s", (key,)
        ).fetchone()
        try:
            validate_measurements(row_measurements(existing))
        except (WorkerError, TypeError, KeyError) as exc:
            raise WorkerError("ANALYSIS_KEY_CONFLICT") from exc
        if (
            existing["analyzer_version"],
            existing["settings_hash"],
            existing["unit"],
        ) != (
            claim.request.analyzer_version,
            claim.request.settings_digest,
            claim.request.unit,
        ):
            raise WorkerError("ANALYSIS_KEY_CONFLICT")
        return existing["id"]

    def fail(self, claim: Claim, code: str, *, parse_error=False, extra_attempt=False):
        """extra_attempt: 남은 시도가 없어도 한 번 더 돌릴 실패(service._extra_attempt).

        분석 작업은 1번만 시도한다(BE ANALYSIS_MAX_ATTEMPTS). 동시 실행(2GiB)에서 메모리를 넘은 작은 파일과
        첫 시도의 일시 오류(저장소 연결 등)만 최대 시도 수를 이번 시도 + 1로 늘려 단독(5GiB) 재시도를 남긴다.
        """
        # 한 UPDATE의 모든 식은 바뀌기 전 행을 본다. 늘린 상한을 같은 식으로 모든 판단에 쓴다
        limit = (
            "GREATEST(max_attempts, attempts + 1)" if extra_attempt else "max_attempts"
        )
        with self.connect() as conn, conn.transaction():
            self._lock(conn, claim)
            row = conn.execute(
                f"""UPDATE analysis_jobs SET
                max_attempts = {limit},
                status = CASE WHEN %s OR attempts >= {limit} THEN 'FAILED'::analysis_job_status
                              ELSE 'QUEUED'::analysis_job_status END,
                failure_reason = CASE WHEN %s THEN 'PARSE_ERROR'::analysis_failure_reason
                    WHEN attempts >= {limit} THEN 'WORKER_ERROR'::analysis_failure_reason ELSE NULL END,
                next_attempt_at = CASE WHEN NOT %s AND attempts < {limit}
                    THEN clock_timestamp() + interval '1 minute' ELSE NULL END,
                last_error = %s, lease_until = NULL,
                finished_at = CASE WHEN %s OR attempts >= {limit} THEN clock_timestamp() ELSE NULL END
                WHERE id = %s AND """
                + ACTIVE
                + " RETURNING status",
                (
                    parse_error,
                    parse_error,
                    parse_error,
                    code,
                    parse_error,
                    claim.request.job_id,
                    claim.attempt_id,
                ),
            ).fetchone()
            if row is None:
                raise LeaseLost()
            if parse_error:
                conn.execute(
                    """UPDATE uploaded_files f SET status = 'INVALID' WHERE f.id = %s AND status = 'UPLOADED'
                    AND NOT EXISTS (SELECT 1 FROM analysis_jobs j WHERE j.file_id = f.id AND j.status = 'SUCCEEDED')""",
                    (claim.request.file_id,),
                )
            if row["status"] == "FAILED":
                self._notify(conn, claim)
        return row["status"]

    @staticmethod
    def _notify(conn, claim):
        conn.execute(
            "SELECT pg_notify('analysis_events', %s)", (str(claim.request.job_id),)
        )
