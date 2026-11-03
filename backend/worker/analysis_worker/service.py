"""One job at a time per process; use more worker processes for concurrency."""

import logging
from pathlib import Path
import tempfile

from .lease import Lease
from .models import LeaseLost, ParseFailure, WorkerError, analysis_key
from .process import ANALYZER_RESERVE_SECONDS, MIN_ANALYZER_SECONDS, run_analyzer
from .results import artifact_path, row_measurements, validate_measurements

logger = logging.getLogger(__name__)


class AnalysisWorker:
    def __init__(
        self,
        repository,
        subscription,
        storage,
        analyzer,
        analyzer_version,
        *,
        execute=run_analyzer,
        lease_factory=Lease,
    ):
        self.repository, self.subscription, self.storage = (
            repository,
            subscription,
            storage,
        )
        self.analyzer, self.analyzer_version = analyzer, analyzer_version
        self.execute, self.lease_factory = execute, lease_factory

    def handle(self, message):
        try:
            request = message.request()
        except WorkerError:
            self.subscription.ack(message)
            logger.warning("INVALID_MESSAGE")
            return "INVALID_MESSAGE"
        # Do not claim/ACK work for a different deployed analyzer. The BE watchdog owns expiry.
        if request.analyzer_version != self.analyzer_version:
            raise WorkerError("ANALYZER_VERSION_MISMATCH")
        claim = self.repository.claim(request)
        self.subscription.ack(
            message
        )  # claim() commits before returning, including no-op delivery.
        if claim is None:
            return "SKIPPED"
        try:
            with self.lease_factory(self.repository, claim) as lease:
                return self._execute(claim, lease)
        except LeaseLost:
            return "LEASE_LOST"
        except ParseFailure:
            return self._fail(claim, "ANALYZER_PARSE_ERROR", parse_error=True)
        except WorkerError as exc:
            # Only internal constant codes are persisted; adapters must not expose arbitrary exception text.
            return self._fail(
                claim,
                exc.code if exc.code in SAFE_ERRORS else "WORKER_EXECUTION_FAILED",
            )
        except Exception:
            return self._fail(claim, "WORKER_EXECUTION_FAILED")

    def _fail(self, claim, code, *, parse_error=False):
        try:
            return self.repository.fail(claim, code, parse_error=parse_error)
        except LeaseLost:
            return "LEASE_LOST"

    def _execute(self, claim, lease):
        with tempfile.TemporaryDirectory(prefix="mesh-worker-") as temporary:
            directory = Path(temporary)
            source = directory / f"source.{claim.file_format.lower()}"
            digest = self.storage.download(
                claim.request.storage_key, source, claim.size_bytes, lease.check
            )
            key = analysis_key(digest, claim.request)
            self.repository.bind_source(claim, digest, key)
            previous = self.repository.reusable(key)
            if previous is not None:
                self._reuse(claim, key, previous, lease)
                return "REUSED"
            # 자식을 띄우기 전에 한 번, 자식이 측정 함수를 부르기 직전에 다시 확인한다 (child.py)
            if lease.remaining() - ANALYZER_RESERVE_SECONDS < MIN_ANALYZER_SECONDS:
                raise WorkerError("ANALYSIS_TIME_EXHAUSTED")
            result = self.execute(
                self.analyzer,
                source,
                claim,
                directory,
                lease,
                lease.deadline - ANALYZER_RESERVE_SECONDS,
            )
            if result.get("analyzerVersion") != self.analyzer_version:
                raise WorkerError("ANALYZER_VERSION_MISMATCH")
            measurements = dict(validate_measurements(result))
            self._artifacts(claim, key, directory, measurements, lease)
            lease.check()
            self.repository.succeed(claim, key, measurements)
            return "SUCCEEDED"

    def _reuse(self, claim, key, previous, lease):
        request = claim.request
        if (
            previous["analyzer_version"],
            previous["settings_hash"],
            previous["unit"],
        ) != (request.analyzer_version, request.settings_digest, request.unit):
            raise WorkerError("ANALYSIS_KEY_CONFLICT")
        measurements = validate_measurements(row_measurements(previous))
        self._require_artifacts(
            claim,
            measurements,
            measurements["outputStorageKey"],
            measurements["previewStorageKey"],
        )
        for field in ("outputStorageKey", "previewStorageKey"):
            if measurements[field]:
                if not measurements[field].startswith(f"analyses/{key}/"):
                    raise WorkerError("INVALID_ARTIFACT")
                self.storage.exists(measurements[field])
        lease.check()
        self.repository.succeed(claim, key, measurements, reused_id=previous["id"])

    @staticmethod
    def _require_artifacts(claim, measurements, output, preview):
        needs_output = (
            claim.request.unit == "INCH" or measurements["measuredTarget"] == "REPAIRED"
        )
        if measurements["repairStatus"] != "FAILED" and needs_output and output is None:
            raise WorkerError("OUTPUT_ARTIFACT_REQUIRED")
        if claim.size_bytes > 10 * 1024 * 1024 and preview is None:
            raise WorkerError("PREVIEW_ARTIFACT_REQUIRED")

    def _artifacts(self, claim, key, directory, measurements, lease):
        output = artifact_path(directory, measurements.get("outputPath"))
        preview = artifact_path(directory, measurements.get("previewPath"))
        self._require_artifacts(claim, measurements, output, preview)
        for field, path, label in (
            ("outputStorageKey", output, "output"),
            ("previewStorageKey", preview, "preview"),
        ):
            measurements[field] = None
            if path is not None:
                if path.suffix.lower() not in {".stl", ".obj"}:
                    raise WorkerError("INVALID_ARTIFACT")
                storage_key = (
                    f"analyses/{key}/{claim.attempt_id}/{label}{path.suffix.lower()}"
                )
                self.storage.upload(storage_key, path, lease.check)
                measurements[field] = storage_key


SAFE_ERRORS = frozenset(
    {
        "ANALYZER_MEMORY_LIMIT",
        "ANALYZER_RESOURCE_CHECK_FAILED",
        "INVALID_SOURCE_SIZE",
        "SOURCE_SIZE_MISMATCH",
        "STORAGE_UNAVAILABLE",
        "INVALID_ARTIFACT_SIZE",
        "INCOMPLETE_MEASUREMENTS",
        "INVALID_MEASUREMENTS",
        "INVALID_MEASUREMENT_STATUS",
        "ANALYSIS_KEY_CONFLICT",
        "INVALID_ORIENTATIONS",
        "INVALID_ARTIFACT",
        "ANALYZER_PROCESS_FAILED",
        "INVALID_ANALYZER_RESULT",
        "ANALYZER_EXECUTION_FAILED",
        "ANALYZER_VERSION_MISMATCH",
        "ANALYSIS_TIME_EXHAUSTED",
        "OUTPUT_ARTIFACT_REQUIRED",
        "PREVIEW_ARTIFACT_REQUIRED",
    }
)
