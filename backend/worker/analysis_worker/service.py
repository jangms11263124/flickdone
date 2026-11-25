"""One job at a time per process; use more worker processes for concurrency."""

import logging
from contextlib import nullcontext
from pathlib import Path
import tempfile
import time

from .joblog import JobLog, error_fields, since
from .lease import Lease
from .models import LeaseLost, ParseFailure, WorkerError, analysis_key, job_only_key
from .process import (
    ANALYZER_HARD_SECONDS,
    ANALYZER_KILL_GRACE_SECONDS,
    ANALYZER_RESERVE_SECONDS,
    MIN_ANALYZER_SECONDS,
    MODEL_TOO_COMPLEX,
    run_analyzer,
)
from .results import (
    PIN_DEPENDENT_FIELDS,
    artifact_path,
    mesh_errors,
    pin_split,
    reusable_result,
    row_measurements,
    validate_measurements,
)

logger = logging.getLogger(__name__)

# 같은 파일이어도 다시 하면 될 수 있는 실패. 첫 시도에서만 한 번 더 돌린다 (MR !442 리뷰)
TRANSIENT_ERRORS = ("STORAGE_UNAVAILABLE", "ANALYZER_RESOURCE_CHECK_FAILED")


class AnalysisWorker:
    name = "analysis"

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
        capacity=None,
    ):
        self.repository, self.subscription, self.storage = (
            repository,
            subscription,
            storage,
        )
        self.analyzer, self.analyzer_version = analyzer, analyzer_version
        self.execute, self.lease_factory = execute, lease_factory
        self.capacity = capacity

    def handle(self, message):
        log = JobLog(worker=self.name)
        try:
            request = message.request()
        except WorkerError:
            self.subscription.ack(message)
            log.warning("JOB_MESSAGE_INVALID")
            return "INVALID_MESSAGE"
        log = log.bind(job=request.job_id)
        log.info("JOB_RECEIVED")
        try:
            # The BE watchdog owns expiry for a different deployed analyzer.
            if request.analyzer_version != self.analyzer_version:
                raise WorkerError("ANALYZER_VERSION_MISMATCH")
            admission = (
                self.capacity.admit(
                    request, self.repository, lambda: self.subscription.renew(message)
                )
                if self.capacity is not None
                else nullcontext(self.repository.claim(request))
            )
            with admission as claim:
                return self._handle(message, claim, log)
        except Exception as exc:
            # ACK 전 중단: 메시지가 다시 배달된다. 루프의 WORKER_CYCLE_FAILED와 짝을 이룬다.
            log.error("JOB_ABORTED", **error_fields(exc))
            raise

    def _handle(self, message, claim, log):
        self.subscription.ack(
            message
        )  # claim() commits before returning, including no-op delivery.
        if claim is None:
            log.info("JOB_SKIPPED", reason="NOT_CLAIMABLE")
            return "SKIPPED"
        log = log.bind(attempt=claim.attempt)
        log.info(
            "JOB_CLAIMED",
            max_attempts=claim.max_attempts,
            format=claim.file_format,
            size_bytes=claim.size_bytes,
        )
        started = time.monotonic()
        try:
            with self.lease_factory(self.repository, claim) as lease:
                outcome, measurements = self._execute(claim, lease, log)
        except LeaseLost as exc:
            log.warning(
                "JOB_FENCED",
                reason="LEASE_LOST",
                seconds=since(started),
                **{k: v for k, v in failure_fields(exc).items() if k == "step"},
            )
            return "LEASE_LOST"
        except ParseFailure as exc:
            return self._fail(
                claim, "ANALYZER_PARSE_ERROR", log, started, exc, parse_error=True
            )
        except WorkerError as exc:
            # Only internal constant codes are persisted; adapters must not expose arbitrary exception text.
            code = exc.code if exc.code in SAFE_ERRORS else "WORKER_EXECUTION_FAILED"
            return self._fail(claim, code, log, started, exc)
        except Exception as exc:
            return self._fail(claim, "WORKER_EXECUTION_FAILED", log, started, exc)
        log.info(
            "JOB_COMPLETED",
            outcome=outcome,
            seconds=since(started),
            target=measurements["measuredTarget"],
            repair=measurements["repairStatus"],
        )
        review = review_items(measurements)
        if review:
            # 실패가 아니다: 저장했고 가격도 나간다. 빠진 제작 검사는 BE가 운영자 확인으로 보낸다
            log.info(
                "JOB_NEEDS_REVIEW",
                # 한 줄의 값은 64자로 잘리므로 단계마다 따로 남긴다(missing_p01=사유)
                **{f"missing_{stage}": reason for stage, reason in review},
                context={"review": review},
            )
        return outcome

    def _memory_fallback(self, claim, code):
        """동시 실행(2GiB 상한)에서 메모리를 넘은 시도인지. 단독(5GiB)으로 한 번 더 돌릴 수 있다."""
        return (
            code == "ANALYZER_MEMORY_LIMIT"
            and self.capacity is not None
            and not self.capacity.needs_exclusive(
                claim.size_bytes, (claim.attempt or 1) - 1
            )
        )

    def _extra_attempt(self, claim, code):
        """시도가 1번이어도 한 번 더 돌릴 실패인지 (MR !442 리뷰).

        - 동시 실행 메모리 초과: 단독 실행으로 한 번 더(단독 실행은 다시 넘어도 끝난다)
        - 다시 하면 될 일시 오류(저장소 연결·메모리 확인 실패): 첫 시도에서만 한 번 더(장애가 이어져도 끝없이 돌지 않는다)
        """
        if self._memory_fallback(claim, code):
            return True
        return code in TRANSIENT_ERRORS and (claim.attempt or 1) == 1

    def _fail(self, claim, code, log, started, exc, *, parse_error=False):
        extra = self._extra_attempt(claim, code)
        try:
            status = self.repository.fail(
                claim, code, parse_error=parse_error, extra_attempt=extra
            )
        except LeaseLost:
            log.warning("JOB_FENCED", reason="LEASE_LOST", seconds=since(started))
            return "LEASE_LOST"
        cause = error_fields(exc)
        del cause["code"]  # 저장한 코드만 남긴다(분석기 예외 문자열은 코드가 아니다)
        fields = {
            "code": code,
            "max_attempts": claim.max_attempts,
            "seconds": since(started),
            **cause,
            **failure_fields(exc),
        }
        if status == "FAILED":
            log.error("JOB_FAILED", **fields)
        else:
            # 재시도는 단독 실행이다(capacity.needs_exclusive: 이전 시도가 있으면 단독)
            if extra and claim.attempt is not None:
                fields["max_attempts"] = claim.attempt + 1
            context = {"exclusive_next": self.capacity is not None}
            log.warning("JOB_RETRY", context=context, **fields)
        return status

    def _execute(self, claim, lease, log):
        with tempfile.TemporaryDirectory(prefix="mesh-worker-") as temporary:
            directory = Path(temporary)
            source = directory / f"source.{claim.file_format.lower()}"
            with log.stage("download"):
                digest = self.storage.download(
                    claim.request.storage_key, source, claim.size_bytes, lease.check
                )
            key = analysis_key(digest, claim.request)
            self.repository.bind_source(claim, digest, key)
            previous = self.repository.reusable(key)
            if previous is not None:
                with log.stage("reuse"):
                    if previous["pin_split"] is None or previous["mesh_errors"] is None:
                        self._fill_diagnostics(
                            claim, previous, source, directory, lease
                        )
                    measurements = self._reuse(claim, key, previous, lease)
                return "REUSED", measurements
            # 자식을 띄우기 전에 한 번, 자식이 측정 함수를 부르기 직전에 다시 확인한다 (child.py)
            if lease.remaining() - ANALYZER_RESERVE_SECONDS < MIN_ANALYZER_SECONDS:
                raise WorkerError("ANALYSIS_TIME_EXHAUSTED")
            with log.stage("analyze"):
                result = self._analyze(claim, source, directory, lease)
            if result.get("analyzerVersion") != self.analyzer_version:
                raise WorkerError("ANALYZER_VERSION_MISMATCH")
            measurements = dict(validate_measurements(result))
            if not reusable_result(measurements):
                # 시간 상한 등으로 빠진 측정은 다시 분석하면 채워질 수 있어 이 작업만의 키로 저장한다.
                # 출력 파일 경로·작업의 analysis_key도 이 키를 쓴다(BE는 작업과 결과의 키가 같아야 가격을 낸다)
                key = job_only_key(key, claim.request)
            with log.stage("upload"):
                self._artifacts(claim, key, directory, measurements, lease)
            lease.check()
            self.repository.succeed(claim, key, measurements)
            return "SUCCEEDED", measurements

    def _analyze(self, claim, source, directory, lease):
        """분석기 한 번. 기한은 시도 기한(업로드 여유 제외)과 하드 상한(240초) 중 이른 쪽이다.

        하드 상한을 다 받은 분석만 '측정을 끝까지 못 함'을 MODEL_TOO_COMPLEX로 낸다(운영자 검토).
        대기로 시도 시간이 줄어 못 끝낸 분석은 모델 탓이 아니라 지금처럼 실패로 둔다.
        """
        attempt = lease.deadline - ANALYZER_RESERVE_SECONDS
        hard = time.monotonic() + ANALYZER_HARD_SECONDS
        deadline = min(attempt, hard)
        return self.execute(
            self.analyzer,
            source,
            claim,
            directory,
            lease,
            deadline,
            kill_after=deadline + ANALYZER_KILL_GRACE_SECONDS,
            complex_failures=hard <= attempt,
        )

    def _fill_diagnostics(self, claim, previous, source, directory, lease):
        """저장 전 분석의 빈 진단값(pin_split · mesh_errors)만 한 번 다시 분석해 채운다 (S15P31D110-331 · 435).

        같은 분석기·설정이라도 핀 분리는 기한 때문에 결과가 달라질 수 있다. pin_split은 저장된 벽·미세 피처 값과
        같을 때만 채운다(다르면 null로 두어 BE가 지금처럼 동의받음). mesh_errors는 판정에 쓰지 않는 개수라
        같은 분석기 결과면 채운다. 실패해도 재사용은 그대로 한다.
        """
        if lease.remaining() - ANALYZER_RESERVE_SECONDS < MIN_ANALYZER_SECONDS:
            return
        try:
            result = self._analyze(claim, source, directory, lease)
            if result.get("analyzerVersion") != self.analyzer_version:
                return
            measurements = validate_measurements(result)
        except LeaseLost:
            raise
        except Exception:
            logger.warning("PIN_SPLIT_FILL_SKIPPED")
            return
        errors = mesh_errors(measurements)
        if previous["mesh_errors"] is None and errors is not None:
            self.repository.fill_mesh_errors(claim, previous["id"], errors)
        if previous["pin_split"] is not None:
            return
        value = pin_split(measurements)
        if value is None:
            return
        stored = row_measurements(previous)
        if any(measurements.get(k) != stored[k] for k in PIN_DEPENDENT_FIELDS):
            logger.warning("PIN_SPLIT_FILL_MISMATCH")
            return
        self.repository.fill_pin_split(claim, previous["id"], value)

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
        return measurements

    @staticmethod
    def _require_artifacts(claim, measurements, output, preview):
        needs_output = (
            claim.request.unit == "INCH" or measurements["measuredTarget"] == "REPAIRED"
        )
        if measurements["repairStatus"] != "FAILED" and needs_output and output is None:
            raise WorkerError("OUTPUT_ARTIFACT_REQUIRED")
        # 10MiB 초과 원본, 그리고 BE가 화면용 미리보기를 요구한 파일(말로 만든 결과 · 작품 복사본, S15P31D110-452)
        display = claim.request.settings.get("displayPreview") is True
        if (claim.size_bytes > 10 * 1024 * 1024 or display) and preview is None:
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


def review_items(measurements):
    """저장했지만 운영자 확인이 필요한 제작 검사 (단계, 사유 코드). BE ANALYSIS_FAILED 검토와 같은 기준이다."""
    diagnostics = measurements.get("analysisDiagnostics") or {}
    status = measurements.get("measurementStatus") or {}
    items = []
    if measurements.get("wallThicknessP01Mm") is None:
        items.append(("p01", diagnostics.get("p01Reason")))
    local = status.get("wallLocalMinMm")
    if isinstance(local, dict) and local.get("state") in {"NOT_RUN", "FAILED"}:
        items.append(("localWall", local.get("reasonCode")))
    feature = status.get("minFeatureMm")
    if isinstance(feature, dict) and feature.get("state") == "FAILED":
        items.append(("feature", feature.get("reasonCode")))
    if measurements.get("hasEnclosedCavity") is None:
        items.append(("cavity", diagnostics.get("cavityReason")))
    if measurements.get("hasSelfIntersection") is None:
        items.append(("inspection", "SELF_INTERSECTION_UNVERIFIED"))
    return [
        (stage, reason if isinstance(reason, str) else None) for stage, reason in items
    ]


def failure_fields(exc):
    """process.py가 붙인 분석기 실패 세부(단계·코드·예외 종류·위치). 로그에만 남기고 DB에는 저장하지 않는다."""
    detail = getattr(exc, "detail", None) or {}
    names = {
        "stage": "step",
        "code": "reason",
        "exception": "exception",
        "at": "where",
        "library": "library",
    }
    return {
        names[key]: value
        for key, value in detail.items()
        if key in names and value is not None
    }


SAFE_ERRORS = frozenset(
    {
        # 측정을 끝까지 못 한 복잡한 모델. BE가 실패 대신 운영자 검토(COMPLEX_MODEL)로 보낸다
        MODEL_TOO_COMPLEX,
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
