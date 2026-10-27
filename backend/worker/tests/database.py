"""Disposable localhost database using the repository's actual migrations."""

import os
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.types.json import Jsonb

from analysis_worker.repository import JobRepository
from tests.fixtures import payload


class TestDatabase:
    def __init__(self):
        url = os.environ.get("DATABASE_URL", "")
        if urlsplit(url).hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise RuntimeError("WORKER_TEST_REQUIRES_LOCAL_DATABASE")
        self.name = "worker_test_" + uuid4().hex
        self.admin = psycopg.connect(url, autocommit=True)
        self.admin.execute(
            sql.SQL("CREATE DATABASE {}").format(sql.Identifier(self.name))
        )
        try:
            params = conninfo_to_dict(url)
            params["dbname"] = self.name
            self.url = make_conninfo(**params)
            self.repository = JobRepository(self.url)
            with self.repository.connect() as conn:
                conn.execute("CREATE EXTENSION IF NOT EXISTS vector")
                for path in sorted(
                    (Path(__file__).resolve().parents[2] / "drizzle").glob("*.sql")
                ):
                    if path.name[0].isdigit():
                        conn.execute(path.read_text(encoding="utf-8-sig"))
        except Exception:
            self.close()
            raise

    def close(self):
        try:
            self.admin.execute(
                sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    sql.Identifier(self.name)
                )
            )
        finally:
            self.admin.close()

    def reset(self):
        with self.repository.connect() as conn:
            conn.execute(
                "TRUNCATE guest_sessions, mesh_analyses, outbox_events CASCADE"
            )

    def fixture(self, **changes):
        value, session_id = payload(**changes), uuid4()
        with self.repository.connect() as conn, conn.transaction():
            conn.execute(
                "INSERT INTO guest_sessions(id, token_hash, expires_at) VALUES (%s,%s,clock_timestamp()+interval '1 day')",
                (session_id, uuid4().hex * 2),
            )
            conn.execute(
                """INSERT INTO uploaded_files(id,public_id,guest_session_id,kind,format,upload_key,storage_key,size_bytes,unit,status)
                VALUES (%s,%s,%s,'MODEL','STL',%s,%s,5,%s,'UPLOADED')""",
                (
                    value["fileId"],
                    "fil_" + uuid4().hex[:16],
                    session_id,
                    "uploads/test",
                    value["storageKey"],
                    value["unit"],
                ),
            )
            conn.execute(
                """INSERT INTO analysis_jobs(id,file_id,trigger,analyzer_version,queue_deadline_at,job_deadline_at)
                VALUES (%s,%s,'UPLOAD',%s,clock_timestamp()+interval '30 minutes',clock_timestamp()+interval '90 minutes')""",
                (value["jobId"], value["fileId"], value["analyzerVersion"]),
            )
            conn.execute(
                "UPDATE uploaded_files SET current_analysis_job_id=%s WHERE id=%s",
                (value["jobId"], value["fileId"]),
            )
            conn.execute(
                """INSERT INTO outbox_events(id,event_type,aggregate_id,payload)
                VALUES (%s,'ANALYSIS_REQUESTED',%s,%s)""",
                (uuid4(), value["jobId"], Jsonb(value)),
            )
        return value

    def row(self, job_id):
        with self.repository.connect() as conn:
            return conn.execute(
                "SELECT * FROM analysis_jobs WHERE id=%s", (job_id,)
            ).fetchone()

    def count(self):
        with self.repository.connect() as conn:
            return conn.execute("SELECT count(*) AS n FROM mesh_analyses").fetchone()[
                "n"
            ]
