"""Bounded S3-compatible transfers; source keys are verified against the DB."""

import hashlib
from pathlib import Path

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from .config import Settings
from .models import WorkerError

MAX_FILE_BYTES = 100 * 1024 * 1024


class ObjectStorage:
    def __init__(self, settings: Settings):
        self.bucket = settings.storage_bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=settings.storage_endpoint,
            aws_access_key_id=settings.storage_access_key,
            aws_secret_access_key=settings.storage_secret_key,
            region_name=settings.storage_region,
            config=Config(
                connect_timeout=5,
                read_timeout=30,
                retries={"total_max_attempts": 1},
                s3={"addressing_style": "path"},
                signature_version="s3v4",
            ),
        )

    def download(self, key: str, path: Path, expected_size: int, checkpoint):
        if type(expected_size) is not int or not 0 < expected_size <= MAX_FILE_BYTES:
            raise WorkerError("INVALID_SOURCE_SIZE")
        try:
            response = self.client.get_object(Bucket=self.bucket, Key=key)
            body = response["Body"]
            try:
                if response["ContentLength"] != expected_size:
                    raise WorkerError("SOURCE_SIZE_MISMATCH")
                digest, size = hashlib.sha256(), 0
                with path.open("xb") as target:
                    for chunk in body.iter_chunks(chunk_size=1024 * 1024):
                        checkpoint()
                        size += len(chunk)
                        if size > expected_size:
                            raise WorkerError("SOURCE_SIZE_MISMATCH")
                        target.write(chunk)
                        digest.update(chunk)
                if size != expected_size:
                    raise WorkerError("SOURCE_SIZE_MISMATCH")
                return digest.hexdigest()
            finally:
                body.close()
        except (BotoCoreError, ClientError, OSError) as exc:
            raise WorkerError("STORAGE_UNAVAILABLE") from exc

    def upload(
        self,
        key: str,
        path: Path,
        checkpoint,
        *,
        content_type="application/octet-stream",
    ):
        checkpoint()
        size = path.stat().st_size
        if not 0 < size <= MAX_FILE_BYTES:
            raise WorkerError("INVALID_ARTIFACT_SIZE")
        try:
            with path.open("rb") as source:
                self.client.put_object(
                    Bucket=self.bucket,
                    Key=key,
                    Body=source,
                    ContentLength=size,
                    ContentType=content_type,
                )
            checkpoint()
        except (BotoCoreError, ClientError, OSError) as exc:
            raise WorkerError("STORAGE_UNAVAILABLE") from exc

    def exists(self, key):
        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
        except (BotoCoreError, ClientError) as exc:
            raise WorkerError("STORAGE_UNAVAILABLE") from exc

    def close(self):
        self.client.close()
