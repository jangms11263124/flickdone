"""Explicit development transport; never marks an outbox event as published."""

import base64
import logging

from .config import require_local_database
from .models import AnalysisRequest, WorkerError, compact_json
from .pubsub import Message

logger = logging.getLogger(__name__)


class LocalSubscription:
    def __init__(self, repository, analyzer_version):
        require_local_database(repository.database_url)
        self.repository = repository
        self.analyzer_version = analyzer_version
        self.after = None

    def pull(self):
        with self.repository.connect() as conn, conn.transaction():
            self._expire(conn)
            row = self._next(conn)
            if row is None and self.after is not None:
                self.after = None
                row = self._next(conn)
        if row is None:
            return []
        # Keyset rotation prevents one malformed event from starving later jobs.
        self.after = (row["queued_at"], row["id"])
        try:
            request = AnalysisRequest.parse(row["payload"])
            if request.analyzer_version != self.analyzer_version:
                raise WorkerError("INVALID_MESSAGE")
        except WorkerError:
            logger.warning("INVALID_LOCAL_ANALYSIS_REQUEST")
            return []
        data = base64.b64encode(compact_json(request.payload()).encode()).decode()
        return [Message(str(row["id"]), data)]

    def _next(self, conn):
        stamp, identity = self.after or (None, None)
        return conn.execute(
            """SELECT j.id, j.queued_at, e.payload
            FROM analysis_jobs j JOIN uploaded_files f ON f.id = j.file_id
            JOIN LATERAL (
                SELECT payload FROM outbox_events
                WHERE aggregate_id = j.id AND event_type = 'ANALYSIS_REQUESTED'
                ORDER BY created_at, id LIMIT 1
            ) e ON true
            WHERE j.analyzer_version = %s AND f.kind = 'MODEL'
              AND f.deleted_at IS NULL AND f.status IN ('UPLOADED', 'INVALID')
              AND j.attempts < j.max_attempts
              AND clock_timestamp() < j.job_deadline_at
              AND ((j.status = 'QUEUED'
                    AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= clock_timestamp())
                    AND (j.attempts > 0 OR clock_timestamp() < j.queue_deadline_at))
                   OR (j.status = 'RUNNING' AND j.lease_until < clock_timestamp()))
              AND (%s::timestamptz IS NULL OR (j.queued_at,j.id) > (%s::timestamptz,%s::uuid))
            ORDER BY j.queued_at, j.id LIMIT 1""",
            (self.analyzer_version, stamp, stamp, identity),
        ).fetchone()

    def _expire(self, conn):
        # Local development has no BE155 process. Apply only its terminal deadlines,
        # for this analyzer version, without changing a live attempt or outbox state.
        ended = conn.execute(
            """UPDATE analysis_jobs SET status = 'FAILED',
                failure_reason = CASE WHEN attempts = 0 THEN 'QUEUE_TIMEOUT'::analysis_failure_reason
                                      ELSE 'WORKER_ERROR'::analysis_failure_reason END,
                finished_at = clock_timestamp(), lease_until = NULL, next_attempt_at = NULL
            WHERE analyzer_version = %s
              AND (status = 'QUEUED' OR (status = 'RUNNING' AND lease_until < clock_timestamp()))
              AND (job_deadline_at <= clock_timestamp() OR attempts >= max_attempts
                   OR (attempts = 0 AND queue_deadline_at <= clock_timestamp()))
            RETURNING id""",
            (self.analyzer_version,),
        ).fetchall()
        for row in ended:
            conn.execute("SELECT pg_notify('analysis_events', %s)", (str(row["id"]),))

    def ack(self, _message):
        # DB claim + job status are the acknowledgement. No synthetic cloud ACK.
        return None

    def renew(self, _message):
        return None

    def close(self):
        return None
