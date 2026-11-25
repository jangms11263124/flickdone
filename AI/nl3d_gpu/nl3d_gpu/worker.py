"""NAT 뒤의 GPU에서 먼저 NestJS에 연결하는 순차 Pull 워커. HTTP 서버를 열지 않는다."""

import argparse
from dataclasses import dataclass
import math
from pathlib import Path
import random
import re
import signal
import threading
import time
from typing import Optional
from uuid import UUID

from .api import ApiError, NestApi, SignedTransfers
from .failures import GpuFailure, JobStopped, classify, failure_record
from .heartbeat import Heartbeat
from .pipeline import GpuJob, OUTPUT_FILES, run_job
from .settings import EDIT_ROUTES, EDIT_SIDES
from .worker_config import ConfigurationError, WorkerConfig
from .worker_files import (
    WorkFolders,
    close_log_file,
    diagnosis_fields,
    failure_fields,
    log_event,
    open_log_file,
    safe_failure,
    stage_timing,
)

MIME = {"baked.glb": "model/gltf-binary", "concept.png": "image/png"}
SOURCE_UNREADABLE_MESSAGE = "원본 파일을 읽을 수 없습니다."
# complete·fail 응답이 가질 수 있는 작업 상태
FINAL_STATUSES = {
    "complete": {"WAITING_CPU", "CPU_RUNNING", "SUCCEEDED", "FAILED", "CANCELED"},
    "fail": {"WAITING_GPU", "FAILED", "CANCELED"},
}


def _check_final_status(claim, operation, value):
    if operation in {"complete", "fail"}:
        allowed = FINAL_STATUSES[operation]
        if (
            not isinstance(value, dict)
            or value.get("jobId") != claim["jobId"]
            or not isinstance(value.get("status"), str)
            or value["status"] not in allowed
        ):
            raise ApiError(502, "INVALID_RESPONSE")


def _raise_if_stopped(error):
    """인증 거절은 설정 오류로, 없는 작업·지난 시도는 작업 중단으로 바꾼다."""
    if error.status in {401, 403}:
        raise ConfigurationError() from None
    if error.status == 404 or (error.status == 409 and error.code == "ATTEMPT_STALE"):
        raise JobStopped() from None


def _upload_entries(folder):
    entries = []
    for name in OUTPUT_FILES:
        path = folder / name
        maximum = (100 if name == "baked.glb" else 20) * 1024**2
        if (
            path.is_symlink()
            or not path.is_file()
            or not 0 < path.stat().st_size <= maximum
        ):
            raise GpuFailure("GENERATION_FAILED", "결과 파일을 확인할 수 없습니다.")
        entries.append({"name": name, "sizeBytes": path.stat().st_size})
    return entries


def _upload_targets(value):
    uploads = value.get("uploads") if isinstance(value, dict) else None
    if (
        not isinstance(uploads, list)
        or len(uploads) != 2
        or any(not isinstance(item, dict) for item in uploads)
    ):
        raise ApiError(502, "INVALID_RESPONSE")
    if {item.get("name") for item in uploads} != set(OUTPUT_FILES):
        raise ApiError(502, "INVALID_RESPONSE")
    return uploads


def _claim_error_code(error, errors, once):
    """claim 요청 오류를 기록한다. 워커를 끝낼 종료 코드, 잠시 뒤 다시 가져오면 None."""
    if error.status in {401, 403}:
        log_event({}, None, "AUTH_REJECTED", httpStatus=error.status)
        return 2
    if not error.retryable:
        # 배포 중 백엔드가 잠깐 404 등을 돌려줘도 상주 워커는 끄지 않는다.
        # 끄면 모델(약 2분 30초)을 다시 올려야 하고 run_worker.sh도 재시작하지 않는다.
        # 인증 오류(401·403)만 설정 문제로 보고 위에서 끝낸다.
        log_event(
            {},
            None,
            "CLAIM_REJECTED",
            httpStatus=error.status,
            code=error.code,
            retry=errors,
        )
        if once:
            return 2
        return None
    log_event(
        {},
        None,
        "CLAIM_RETRY",
        httpStatus=error.status,
        code=error.code,
        retry=errors,
    )
    if once and errors >= 3:
        return 1
    return None


def _exception_failure(error):
    """handle()의 예외를 보고할 실패로 바꾼다."""
    if isinstance(error, ApiError) and error.status == 410:
        return GpuFailure("SOURCE_UNREADABLE", SOURCE_UNREADABLE_MESSAGE)
    if isinstance(error, ApiError):
        return GpuFailure("GENERATION_FAILED", "전송에 실패했습니다.", transient=True)
    return classify(error)


@dataclass
class _Attempt:
    """handle() 한 번의 진행 상태. 예외 처리는 예외가 난 순간의 값을 읽는다."""

    folder: Optional[Path] = None
    record: Optional[dict] = None
    restart: bool = False


def _complete_body(claim, record):
    """complete 요청 본문. 형태 편집의 배율이 양의 유한수가 아니면 실패로 바꾼다."""
    output = record["gpuOutput"]
    body = {
        "attemptId": claim["attemptId"],
        "seed": claim["seed"],
        "timingSeconds": {
            r["stage"]: r["seconds"]
            for r in record["stages"]
            if type(r.get("seconds")) in {int, float}
            and math.isfinite(r["seconds"])
            and r["seconds"] >= 0
        },
    }
    if claim["kind"] == "SHAPE_EDIT":
        scale = output.get("mmPerUnit")
        if type(scale) not in {int, float} or not math.isfinite(scale) or scale <= 0:
            raise GpuFailure(
                "GENERATION_FAILED", "형태 편집 배율을 확인할 수 없습니다."
            )
        body["mmPerUnit"] = scale
    return body


def identity(value):
    if (
        not isinstance(value, dict)
        or not isinstance(value.get("jobId"), str)
        or not re.fullmatch(r"mjb_[A-Za-z0-9_-]{1,20}", value["jobId"])
    ):
        return False
    try:
        return str(UUID(value["attemptId"])) == value["attemptId"]
    except (ValueError, TypeError, KeyError, AttributeError):
        return False


def valid_claim(value):
    if not identity(value):
        return False
    kind, source, gen = value.get("kind"), value.get("source"), value.get("generative")
    return (
        isinstance(kind, str)
        and kind in {"GENERATE", "SHAPE_EDIT"}
        and isinstance(gen, dict)
        and gen.get("mode") == kind
        and isinstance(gen.get("promptEn"), str)
        and 4 <= len(gen["promptEn"].split()) <= 80
        and gen.get("editSide") in (None, *EDIT_SIDES)
        and (kind == "SHAPE_EDIT" or gen.get("editSide") is None)
        and gen.get("editRoute") in (None, *EDIT_ROUTES)
        and (kind == "SHAPE_EDIT" or gen.get("editRoute") in (None, "ALCHEMY"))
        and type(value.get("seed")) is int
        and 0 <= value["seed"] < 2**31
        and type(value.get("leaseSeconds")) is int
        and 1 <= value["leaseSeconds"] <= 3600
        and (
            (kind == "GENERATE" and source is None)
            or (
                kind == "SHAPE_EDIT"
                and isinstance(source, dict)
                and isinstance(source.get("format"), str)
                and source["format"] in {"STL", "OBJ"}
                and isinstance(source.get("unit"), str)
                and source["unit"] in {"MM", "INCH"}
            )
        )
    )


class PullWorker:
    def __init__(
        self,
        config,
        parts,
        *,
        api=None,
        transfers=None,
        stop=None,
        clock=time.monotonic,
        sleep=time.sleep,
        jitter=random.random,
        heartbeat_factory=Heartbeat,
    ):
        self.config, self.parts = config, parts
        self.api = NestApi(config) if api is None else api
        self.transfers = SignedTransfers() if transfers is None else transfers
        self.stop = threading.Event() if stop is None else stop
        self.clock, self.sleep, self.jitter = clock, sleep, jitter
        self.heartbeat_factory = heartbeat_factory
        self.folders = WorkFolders(config.directory)
        self.began = 0.0

    def enter(self, claim, monitor, name):
        """단계 시작: 하트비트로 서버에 알리고 같은 이름으로 로그 한 줄을 남긴다."""
        monitor.on_stage(name)
        log_event(claim, name, "RUNNING", self.clock() - self.began)

    def call(self, claim, operation, body, monitor=None):
        for attempt in range(3):
            if monitor:
                monitor.check()
            try:
                timeout = self._call_timeout(monitor)
                value = self.api.post(
                    claim["jobId"] + "/" + operation, body, timeout=timeout
                )
                _check_final_status(claim, operation, value)
                return value
            except ApiError as error:
                _raise_if_stopped(error)
                if not error.retryable or attempt == 2:
                    raise
                self.sleep(
                    min(
                        2 ** (attempt + 1),
                        max(0, monitor.deadline - self.clock()) if monitor else 15,
                    )
                )

    def _call_timeout(self, monitor):
        return min(5, max(0.01, monitor.deadline - self.clock())) if monitor else 5

    def download(self, claim, folder, monitor):
        self.enter(claim, monitor, "DOWNLOADING_SOURCE")
        source = folder / ("source." + claim["source"]["format"].lower())
        for attempt in range(3):
            try:
                value = self.call(
                    claim, "transfer-urls", {"attemptId": claim["attemptId"]}, monitor
                )
                if not isinstance(value, dict) or not isinstance(
                    value.get("sourceGetUrl"), str
                ):
                    raise GpuFailure("SOURCE_UNREADABLE", SOURCE_UNREADABLE_MESSAGE)
                self.transfers.download(value["sourceGetUrl"], source, monitor.check)
                return source
            except ApiError as error:
                if error.status == 410 or error.status in {400, 404}:
                    raise GpuFailure(
                        "SOURCE_UNREADABLE", SOURCE_UNREADABLE_MESSAGE
                    ) from None
                if (error.status != 403 and not error.retryable) or attempt == 2:
                    raise
                self.sleep(2**attempt)

    def upload(self, claim, folder, monitor):
        self.enter(claim, monitor, "UPLOADING_RESULT")
        entries = _upload_entries(folder)
        for attempt in range(3):
            monitor.check()
            value = self.call(
                claim,
                "transfer-urls",
                {"attemptId": claim["attemptId"], "upload": entries},
                monitor,
            )
            # 응답 모양 오류는 다시 시도하지 않는다(try 밖).
            uploads = _upload_targets(value)
            try:
                self._send_uploads(uploads, folder, monitor)
                return
            except ApiError as error:
                if (error.status != 403 and not error.retryable) or attempt == 2:
                    raise
                self.sleep(2**attempt)

    def _send_uploads(self, uploads, folder, monitor):
        for item in uploads:
            name = item["name"]
            if item.get("contentType") != MIME[name] or not isinstance(
                item.get("url"), str
            ):
                raise ApiError(502, "INVALID_RESPONSE")
            monitor.check()
            self.transfers.upload(
                item["url"], folder / name, item["contentType"], monitor.check
            )

    def report_failure(self, claim, value, monitor=None):
        if monitor:
            monitor.renew()
            monitor.stop_reporting()  # 보고 응답 유실 뒤 heartbeat 409가 재전송을 가로막지 않게 한다.
        self.call(
            claim,
            "fail",
            {"attemptId": claim["attemptId"], **safe_failure(value)},
            monitor,
        )

    def write_record(self, claim, folder, record):
        try:
            self.folders.write(folder, record)
        except OSError:
            log_event(claim, None, "RECORD_WRITE_FAILED")

    def handle(self, claim, sent):
        if not valid_claim(claim):
            self._reject_claim(claim)
            return 0
        began = self.began = self.clock()
        log_event(claim, None, "CLAIMED", kind=claim["kind"])
        heartbeat = self.heartbeat_factory(self.api, claim, sent, clock=self.clock)
        self._check_lease(claim, heartbeat, began)
        attempt = _Attempt()
        with heartbeat as monitor:
            try:
                code = self._process(claim, monitor, began, attempt)
            except JobStopped:
                log_event(
                    claim,
                    monitor.stage,
                    "STOPPED",
                    self.clock() - began,
                    reason=monitor.reason,
                )
                if attempt.restart:
                    return 75
                return 2 if monitor.fatal else 0
            except ConfigurationError:
                log_event(claim, monitor.stage, "AUTH_REJECTED", self.clock() - began)
                return 75 if attempt.restart else 2
            except Exception as error:
                return self._report_exception(claim, monitor, began, attempt, error)
            finally:
                self._prune_folders(claim)
        return code

    def _reject_claim(self, claim):
        """모양이 틀린 claim: 시도를 알 수 있으면 비일시 실패로 보고하고 로그를 남긴다."""
        if identity(claim):
            try:
                self.report_failure(
                    claim, {"code": "GENERATION_FAILED", "transient": False}
                )
            except JobStopped:
                pass
        log_event(claim if identity(claim) else {}, None, "INVALID_CLAIM")

    def _check_lease(self, claim, heartbeat, began):
        try:
            heartbeat.check()
        except JobStopped:
            # 받은 시점에 이미 점유 기한이 지났다. 아무 일도 하지 않고 서버 감시기에 맡긴다.
            log_event(
                claim, None, "STOPPED", self.clock() - began, reason=heartbeat.reason
            )
            raise

    def _process(self, claim, monitor, began, attempt):
        """작업 하나를 실행하고 보고한다. 모델 단계 실패를 보고했으면 그 종료 코드, 완료면 0.

        예외 처리가 예외 순간의 폴더·기록·재시작 여부를 읽도록 attempt에 바로 적는다."""
        attempt.folder = self.folders.create(claim)
        attempt.record = record = self._run_model(claim, attempt.folder, monitor)
        attempt.restart = record["restartWorker"]
        self.write_record(claim, attempt.folder, record)
        monitor.check()
        if attempt.restart or record["status"] != "SUCCEEDED":
            return self._report_record_failure(
                claim, monitor, began, record, attempt.restart
            )
        self.upload(claim, attempt.folder, monitor)
        monitor.renew()
        monitor.stop_reporting()
        body = _complete_body(claim, record)
        self._complete(claim, attempt.folder, monitor, body)
        # 성공한 폴더도 남긴다(최근 folders.keep개, prune). 편집용 렌더·FLUX 그림·배경 제거
        # 그림·baked.glb·job.json으로 실패가 어느 단계에서 생겼는지 나중에 본다(11/16).
        log_event(
            claim,
            "UPLOADING_RESULT",
            "SUCCEEDED",
            self.clock() - began,
            kind=claim["kind"],
            timing=stage_timing(record["stages"]),
            **diagnosis_fields(record),
        )
        return 0

    def _run_model(self, claim, folder, monitor):
        """형태 편집이면 원본을 받고, GpuJob을 만들어 모델 단계를 돌린 기록을 돌려준다."""
        source = (
            self.download(claim, folder, monitor)
            if claim["kind"] == "SHAPE_EDIT"
            else None
        )
        job = GpuJob(
            claim["jobId"],
            claim["kind"],
            claim["generative"]["promptEn"],
            claim["seed"],
            source_path=source,
            source_unit=claim["source"]["unit"] if source else "MM",
            edit_side=claim["generative"].get("editSide"),
            edit_route=claim["generative"].get("editRoute") or "ALCHEMY",
        )
        return run_job(
            job,
            folder,
            self.parts,
            lambda name: self.enter(claim, monitor, name),
        )

    def _report_record_failure(self, claim, monitor, began, record, restart):
        """모델 단계 기록의 실패(또는 재시작 요청)를 보고한다. 재시작이면 75, 아니면 0."""
        failure = (
            record.get("failure")
            or record.get("cleanupFailure")
            or {"code": "CUDA_ERROR", "transient": True}
        )
        # 보고 전에 남긴다: 보고가 실패해도 모델 단계의 실제 코드가 로그에 있다.
        log_event(
            claim,
            monitor.stage,
            "RESTART" if restart else "FAILED",
            self.clock() - began,
            **failure_fields(failure),
            timing=stage_timing(record.get("stages")),
        )
        self.report_failure(claim, failure, monitor)
        return 75 if restart else 0

    def _complete(self, claim, folder, monitor, body):
        """complete를 보낸다. 서버가 결과 파일이 없다고 하면 한 번만 다시 올린다."""
        for attempt in range(2):
            try:
                self.call(claim, "complete", body, monitor)
                break
            except ApiError as error:
                if error.code != "GPU_OUTPUT_MISSING":
                    raise
                if attempt == 1:
                    raise GpuFailure(
                        "GENERATION_FAILED",
                        "결과 전송을 확인할 수 없습니다.",
                        transient=True,
                    ) from None
                self.upload(claim, folder, monitor)

    def _report_exception(self, claim, monitor, began, attempt, error):
        """handle() 안의 예외를 기록·보고한다. 재시작이면 75, 인증 거절이면 2, 아니면 0."""
        failure = _exception_failure(error)
        restart = attempt.restart or failure.restart_worker
        record = attempt.record or {
            "jobId": claim["jobId"],
            "status": "FAILED",
            "failure": failure_record(failure, error),
            "restartWorker": restart,
        }
        if attempt.folder:
            record["workerFailure"] = safe_failure(failure_record(failure))
            self.write_record(claim, attempt.folder, record)
        # 전송·보고 오류는 종류 이름과 HTTP 상태 숫자만 남긴다(응답 본문·주소 없음).
        log_event(
            claim,
            monitor.stage,
            "RESTART" if restart else "FAILED",
            self.clock() - began,
            **failure_fields(failure_record(failure)),
            error=type(error).__name__,
            httpStatus=error.status if isinstance(error, ApiError) else None,
            timing=stage_timing(record.get("stages")),
        )
        try:
            self.report_failure(claim, failure_record(failure), monitor)
        except JobStopped:
            pass
        except ConfigurationError:
            log_event(claim, monitor.stage, "AUTH_REJECTED", self.clock() - began)
            return 75 if restart else 2
        except ApiError:
            log_event(claim, monitor.stage, "REPORT_UNCERTAIN")
        return 75 if restart else 0

    def _prune_folders(self, claim):
        try:
            self.folders.prune()
        except (OSError, ValueError):
            log_event(claim, None, "CLEANUP_FAILED")

    def run(self, *, once=False):
        try:
            self.folders.prune()
            return self._run(once=once)
        finally:
            self.folders.close()

    def _run(self, *, once=False):
        delay, errors = 2, 0
        while not self.stop.is_set():
            try:
                sent = self.clock()
                claim = self.api.post(
                    "claim",
                    {
                        "workerId": self.config.worker_id,
                        "loaded": self.parts.host.loaded,
                    },
                )
                delay, errors = 2, 0
                code = self._take(claim, sent, once)
                if code is not None:
                    return code
            except ConfigurationError:
                log_event({}, None, "AUTH_REJECTED")
                return 2
            except JobStopped:
                if once:
                    return 0
            except ApiError as error:
                # 인증 거절이면 곧 끝나므로 먼저 세어도 기록은 같다.
                errors += 1
                code = _claim_error_code(error, errors, once)
                if code is not None:
                    return code
                self.stop.wait(min(60, delay * (1 + 0.1 * self.jitter())))
                delay = min(60, delay * 2)
        return 0

    def _take(self, claim, sent, once):
        """받은 작업 하나를 처리한다. 반복을 끝낼 종료 코드, 계속하면 None."""
        if claim is None:
            if once:
                return 0
            self.stop.wait(5)
            return None
        code = self.handle(claim, sent)
        if code or once:
            return code
        return None


def _kill_cutout(parts):
    try:
        if parts and getattr(parts.cutout, "process", None):
            parts.cutout.process.kill()
    except OSError:
        pass


def _close_cutout(parts):
    if parts:
        try:
            parts.cutout.close()
        except Exception:
            log_event({}, None, "CUTOUT_CLOSE_FAILED")
            try:
                if getattr(parts.cutout, "process", None):
                    parts.cutout.process.kill()
            except OSError:
                pass


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--check-config", action="store_true")
    args = parser.parse_args(argv)
    try:
        config = WorkerConfig.from_env()
    except ConfigurationError:
        print("GPU_WORKER_CONFIG_INVALID", flush=True)
        return 2
    if args.check_config:
        print("GPU_WORKER_CONFIG_VALID", flush=True)
        return 0
    stop, signals, parts = threading.Event(), [0], None
    previous = {}

    def shutdown(_signum, _frame):
        signals[0] += 1
        if signals[0] > 1:
            _kill_cutout(parts)
            raise SystemExit(0)
        stop.set()

    for signum in (signal.SIGINT, signal.SIGTERM):
        previous[signum] = signal.signal(signum, shutdown)
    code = 2
    try:
        if config.log_file:
            open_log_file(config.log_file)
        from .__main__ import start_parts

        parts, startup = start_parts(config.directory)
        log_event({}, None, "WORKER_STARTED", loadSeconds=startup.get("seconds"))
        code = PullWorker(config, parts, stop=stop).run(once=args.once)
        return code
    except Exception as error:
        # 예외 원문에는 경로·주소가 섞일 수 있어 종류 이름만 남긴다.
        log_event({}, None, "WORKER_FAILED", error=type(error).__name__)
        return 2
    finally:
        _close_cutout(parts)
        for signum, handler in previous.items():
            signal.signal(signum, handler)
        # 두 번째 신호는 SystemExit(0)으로 바로 끝난다.
        log_event({}, None, "WORKER_STOPPED", exitCode=0 if signals[0] > 1 else code)
        close_log_file()


if __name__ == "__main__":
    raise SystemExit(main())
