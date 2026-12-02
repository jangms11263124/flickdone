"""Environment-only credentials; no deployment addresses are embedded in code."""

from dataclasses import dataclass, field
import os
import re
from urllib.parse import urlsplit

from psycopg.conninfo import conninfo_to_dict

from .models import WorkerError


def endpoint(value: str) -> str:
    parsed = urlsplit(value)
    local = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path not in {"", "/"}
    ):
        raise WorkerError("INVALID_ENDPOINT")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and local):
        raise WorkerError("HTTPS_REQUIRED")
    return value.rstrip("/")


def require_local_database(database_url: str, *, allow_empty_environment=False):
    """Development polling must never discover work on a remote deployment."""
    try:
        params = conninfo_to_dict(database_url)
    except Exception as exc:
        raise WorkerError("INVALID_LOCAL_DATABASE") from exc
    local = {"localhost", "127.0.0.1", "::1"}
    node_env = os.environ.get("NODE_ENV", "development")
    if (
        (node_env != "development" and not (allow_empty_environment and node_env == ""))
        or params.get("host") not in local
        or (
            (params.get("hostaddr") or os.environ.get("PGHOSTADDR"))
            and (params.get("hostaddr") or os.environ.get("PGHOSTADDR")) not in local
        )
        or params.get("service")
        or os.environ.get("PGSERVICE")
    ):
        raise WorkerError("LOCAL_MODE_REQUIRES_DEVELOPMENT_DATABASE")


@dataclass(frozen=True)
class Settings:
    database_url: str = field(repr=False)
    pubsub_endpoint: str
    subscription_id: str
    credential_id: str = field(repr=False)
    credential_secret: str = field(repr=False)
    storage_endpoint: str
    storage_bucket: str
    storage_access_key: str = field(repr=False)
    storage_secret_key: str = field(repr=False)
    storage_region: str
    analyzer: str
    analyzer_version: str

    @classmethod
    def from_env(cls, *, mode="pubsub"):
        if mode not in {"pubsub", "local"}:
            raise WorkerError("INVALID_WORKER_MODE")
        keys = (
            "DATABASE_URL",
            "PUBSUB_ENDPOINT",
            "PUBSUB_SUBSCRIPTION_ID",
            "PUBSUB_ACCESS_KEY",
            "PUBSUB_SECRET_KEY",
            "STORAGE_ENDPOINT",
            "STORAGE_BUCKET",
            "STORAGE_ACCESS_KEY",
            "STORAGE_SECRET_KEY",
            "WORKER_ANALYZER",
            "WORKER_ANALYZER_VERSION",
        )
        values = {key: os.environ.get(key, "").strip() for key in keys}
        queue_keys = {key for key in keys if key.startswith("PUBSUB_")}
        required = keys if mode == "pubsub" else set(keys) - queue_keys
        if not all(values[key] for key in required):
            raise WorkerError("MISSING_WORKER_CONFIG")
        if mode == "local":
            require_local_database(values["DATABASE_URL"])
        if mode == "pubsub" and not re.fullmatch(
            r"[A-Za-z0-9_-]{1,128}", values["PUBSUB_SUBSCRIPTION_ID"]
        ):
            raise WorkerError("INVALID_SUBSCRIPTION")
        if not re.fullmatch(
            r"[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*:[A-Za-z_]\w*", values["WORKER_ANALYZER"]
        ):
            raise WorkerError("INVALID_ANALYZER")
        if not 1 <= len(values["WORKER_ANALYZER_VERSION"]) <= 32:
            raise WorkerError("INVALID_ANALYZER_VERSION")
        return cls(
            values["DATABASE_URL"],
            endpoint(values["PUBSUB_ENDPOINT"]) if mode == "pubsub" else "",
            values["PUBSUB_SUBSCRIPTION_ID"],
            values["PUBSUB_ACCESS_KEY"],
            values["PUBSUB_SECRET_KEY"],
            endpoint(values["STORAGE_ENDPOINT"]),
            values["STORAGE_BUCKET"],
            values["STORAGE_ACCESS_KEY"],
            values["STORAGE_SECRET_KEY"],
            os.environ.get("STORAGE_REGION") or "us-east-1",
            values["WORKER_ANALYZER"],
            values["WORKER_ANALYZER_VERSION"],
        )
