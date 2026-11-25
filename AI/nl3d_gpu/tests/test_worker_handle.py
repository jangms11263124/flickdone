"""PullWorker.handle()의 종료 코드·로그·요청·정리 순서를 갈래마다 고정한다.

실제 HTTP 대신 가짜 API·하트비트·전송과 가짜 run_job을 써서, handle()을 여러 함수로
나눠도 반환값·로그 줄·부작용 순서가 그대로인지 본다(11/25 Sonar 복잡도 정리).
"""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import _paths  # noqa: F401
from fakes import parts
from nl3d_gpu.api import ApiError
from nl3d_gpu.failures import GpuFailure, JobStopped
from nl3d_gpu.settings import GpuSettings
from nl3d_gpu.worker import PullWorker
from nl3d_gpu.worker_config import WorkerConfig

JOB_ID = "mjb_handlepin01"
ATTEMPT_ID = "0b6f3a52-6f0e-4c51-9d61-2f6f2d1c8a10"
STAGES = [{"stage": "BUILDING_3D", "seconds": 1.5}, {"stage": "BAKING", "seconds": 2}]


def claimed(kind="GENERATE"):
    return {
        "jobId": JOB_ID,
        "attemptId": ATTEMPT_ID,
        "leaseSeconds": 90,
        "kind": kind,
        "generative": {"mode": kind, "promptEn": "A small simple toy box."},
        "seed": 42,
        "source": {"format": "STL", "unit": "MM"} if kind == "SHAPE_EDIT" else None,
    }


def succeeded(**extra):
    return {
        "jobId": JOB_ID,
        "status": "SUCCEEDED",
        "restartWorker": False,
        "gpuOutput": {"seed": 42, **extra},
        "stages": STAGES,
    }


class FakeMonitor:
    """하트비트 대신: 정해 둔 번째 check()에서 작업 중단(JobStopped)을 낸다."""

    def __init__(self, trace, stop_at=None, fatal=False):
        self.trace, self.stop_at, self.stop_fatal = trace, stop_at, fatal
        self.stage, self.reason, self.fatal = None, None, False
        self.deadline, self.checks = 1e9, 0

    def __enter__(self):
        self.trace.append(("enter",))
        return self

    def __exit__(self, *_):
        self.trace.append(("exit",))

    def check(self):
        self.checks += 1
        self.trace.append(("check", self.checks))
        if self.stop_at is not None and self.checks >= self.stop_at:
            self.reason, self.fatal = "CANCELED", self.stop_fatal
            raise JobStopped()

    def on_stage(self, name):
        self.stage = name

    def renew(self):
        self.trace.append(("renew",))

    def stop_reporting(self):
        self.trace.append(("stop_reporting",))


class FakeApi:
    """operation별로 차례대로 돌려줄 값(예외면 던짐)을 정해 둔다. 없으면 정상 응답."""

    def __init__(self, trace, responses=None):
        self.trace, self.responses = trace, responses or {}

    def post(self, path, body, timeout=None):
        operation = path.rsplit("/", 1)[-1]
        self.trace.append(("post", operation, body))
        queue = self.responses.get(operation)
        if queue:
            value = queue.pop(0)
            if isinstance(value, BaseException):
                raise value
            return value
        if operation == "transfer-urls":
            return {
                "sourceGetUrl": "http://127.0.0.1/source",
                "uploads": [
                    {
                        "name": "baked.glb",
                        "url": "http://127.0.0.1/baked",
                        "contentType": "model/gltf-binary",
                    },
                    {
                        "name": "concept.png",
                        "url": "http://127.0.0.1/concept",
                        "contentType": "image/png",
                    },
                ],
            }
        status = "WAITING_CPU" if operation == "complete" else "FAILED"
        return {"jobId": JOB_ID, "status": status}


class FakeTransfers:
    def __init__(self, trace):
        self.trace = trace

    def download(self, url, path, check):
        self.trace.append(("get", Path(path).name))
        Path(path).write_bytes(b"solid x\nendsolid x\n")

    def upload(self, url, path, content_type, check):
        self.trace.append(("put", Path(path).name))


class HandleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.config = WorkerConfig(
            "http://127.0.0.1:9/api/v1", "svc_test", "test", self.root / "jobs"
        )
        self.parts = parts(settings=GpuSettings(flux_size=32))
        self.trace = []

    def handle(self, record=None, *, claim=None, error=None, responses=None, **monitor):
        """가짜 부품으로 handle()을 한 번 돌리고 (종료 코드 또는 예외, 순서 기록)을 돌려준다."""
        trace = self.trace

        def run_job(job, folder, _parts, enter):
            trace.append(("run_job", job.kind, job.source_unit, job.edit_route))
            for name in ("baked.glb", "concept.png"):
                (folder / name).write_bytes(b"x")
            if error is not None:
                raise error
            return record

        def log(_claim, stage, result, seconds=0, **fields):
            trace.append(("log", result, stage, seconds, fields))

        worker = PullWorker(
            self.config,
            self.parts,
            api=FakeApi(trace, responses),
            transfers=FakeTransfers(trace),
            clock=lambda: 0.0,
            sleep=lambda _: trace.append(("sleep",)),
            heartbeat_factory=lambda *_a, **_k: FakeMonitor(trace, **monitor),
        )
        self.addCleanup(worker.folders.close)
        real_prune, real_write = worker.folders.prune, worker.folders.write

        def prune():
            trace.append(("prune",))
            real_prune()

        def write(folder, value):
            trace.append(("write", value.get("status"), "workerFailure" in value))
            real_write(folder, value)

        worker.folders.prune, worker.folders.write = prune, write
        with (
            patch("nl3d_gpu.worker.run_job", run_job),
            patch("nl3d_gpu.worker.log_event", log),
        ):
            try:
                return worker.handle(claim or claimed(), 0.0), trace
            except Exception as raised:  # 던진 예외도 결과로 비교한다
                return type(raised).__name__, trace

    def results(self):
        return [(entry[1], entry[2]) for entry in self.trace if entry[0] == "log"]

    def operations(self):
        return [entry[0] if entry[0] != "post" else entry[1] for entry in self.trace]

    def log_fields(self, result):
        return [entry[4] for entry in self.trace if entry[:2] == ("log", result)]

    # --- 받은 작업이 잘못됐거나 이미 기한이 지난 경우 ---

    def test_malformed_claim_with_identity_reports_failure_and_returns_zero(self):
        claim = claimed()
        claim["seed"] = -1
        code, _ = self.handle(claim=claim)
        self.assertEqual(code, 0)
        self.assertEqual(self.operations(), ["fail", "log"])
        self.assertEqual(self.results(), [("INVALID_CLAIM", None)])
        self.assertEqual(
            self.trace[0][2],
            {
                "attemptId": ATTEMPT_ID,
                "code": "GENERATION_FAILED",
                "message": self.trace[0][2]["message"],
                "transient": False,
            },
        )

    def test_malformed_claim_report_stopped_still_returns_zero(self):
        claim = claimed()
        claim["seed"] = -1
        stale = ApiError(409, "ATTEMPT_STALE")
        code, _ = self.handle(claim=claim, responses={"fail": [stale]})
        self.assertEqual(code, 0)
        self.assertEqual(self.results(), [("INVALID_CLAIM", None)])

    def test_claim_without_identity_reports_nothing(self):
        code, _ = self.handle(claim={"jobId": "bad"})
        self.assertEqual(code, 0)
        self.assertEqual(self.operations(), ["log"])

    def test_expired_claim_logs_stop_and_raises(self):
        code, _ = self.handle(stop_at=1)
        self.assertEqual(code, "JobStopped")
        self.assertEqual(self.operations(), ["log", "check", "log"])
        self.assertEqual(self.results(), [("CLAIMED", None), ("STOPPED", None)])
        self.assertEqual(self.log_fields("STOPPED"), [{"reason": "CANCELED"}])

    # --- 정상 완료 ---

    def test_generate_success_order(self):
        code, _ = self.handle(succeeded())
        self.assertEqual(code, 0)
        self.assertEqual(
            self.operations(),
            [
                "log",
                "check",
                "enter",
                "run_job",
                "write",
                "check",
                "log",  # RUNNING UPLOADING_RESULT
                "check",
                "check",
                "transfer-urls",
                "check",
                "put",
                "check",
                "put",
                "renew",
                "stop_reporting",
                "check",
                "complete",
                "log",
                "prune",
                "exit",
            ],
        )
        complete = [e[2] for e in self.trace if e[:2] == ("post", "complete")][0]
        self.assertEqual(
            complete,
            {
                "attemptId": ATTEMPT_ID,
                "seed": 42,
                "timingSeconds": {"BUILDING_3D": 1.5, "BAKING": 2},
            },
        )
        self.assertEqual(
            self.results(),
            [
                ("CLAIMED", None),
                ("RUNNING", "UPLOADING_RESULT"),
                ("SUCCEEDED", "UPLOADING_RESULT"),
            ],
        )
        self.assertEqual(
            self.log_fields("SUCCEEDED"),
            [{"kind": "GENERATE", "timing": {"BUILDING_3D": 1.5, "BAKING": 2}}],
        )

    def test_shape_edit_downloads_and_sends_scale(self):
        code, _ = self.handle(succeeded(mmPerUnit=2.5), claim=claimed("SHAPE_EDIT"))
        self.assertEqual(code, 0)
        self.assertEqual(
            [e for e in self.trace if e[0] in {"get", "run_job"}],
            [("get", "source.stl"), ("run_job", "SHAPE_EDIT", "MM", "ALCHEMY")],
        )
        complete = [e[2] for e in self.trace if e[:2] == ("post", "complete")][0]
        self.assertEqual(complete["mmPerUnit"], 2.5)

    def test_shape_edit_bad_scale_fails_without_complete(self):
        code, _ = self.handle(succeeded(mmPerUnit=0), claim=claimed("SHAPE_EDIT"))
        self.assertEqual(code, 0)
        self.assertNotIn("complete", self.operations())
        self.assertEqual(self.results()[-1], ("FAILED", "UPLOADING_RESULT"))
        fail = [e[2] for e in self.trace if e[:2] == ("post", "fail")][0]
        self.assertEqual(
            (fail["code"], fail["transient"]), ("GENERATION_FAILED", False)
        )

    def test_output_missing_twice_becomes_transient_failure(self):
        missing = [ApiError(409, "GPU_OUTPUT_MISSING") for _ in range(2)]
        code, _ = self.handle(succeeded(), responses={"complete": missing})
        self.assertEqual(code, 0)
        self.assertEqual(self.operations().count("put"), 4)
        self.assertEqual(self.operations().count("complete"), 2)
        fail = [e[2] for e in self.trace if e[:2] == ("post", "fail")][0]
        self.assertEqual((fail["code"], fail["transient"]), ("GENERATION_FAILED", True))
        self.assertEqual(self.trace[-2:], [("prune",), ("exit",)])

    def test_complete_other_api_error_is_reported(self):
        code, _ = self.handle(
            succeeded(), responses={"complete": [ApiError(400, "BAD")]}
        )
        self.assertEqual(code, 0)
        failed = self.log_fields("FAILED")
        self.assertEqual(
            (failed[0]["error"], failed[0]["httpStatus"]), ("ApiError", 400)
        )

    # --- 모델 단계 기록이 실패인 경우 ---

    def test_failed_record_with_restart_returns_75(self):
        record = {
            "jobId": JOB_ID,
            "status": "FAILED",
            "restartWorker": True,
            "failure": {"code": "CUDA_ERROR", "transient": True},
            "stages": STAGES,
        }
        code, _ = self.handle(record)
        self.assertEqual(code, 75)
        self.assertEqual(
            self.operations(),
            [
                "log",
                "check",
                "enter",
                "run_job",
                "write",
                "check",
                "log",
                "renew",
                "stop_reporting",
                "check",
                "fail",
                "prune",
                "exit",
            ],
        )
        self.assertEqual(self.results()[-1], ("RESTART", None))
        self.assertEqual(
            self.log_fields("RESTART"),
            [
                {
                    "code": "CUDA_ERROR",
                    "transient": True,
                    "timing": {"BUILDING_3D": 1.5, "BAKING": 2},
                }
            ],
        )

    def test_failed_record_uses_cleanup_failure_and_returns_zero(self):
        record = {
            "jobId": JOB_ID,
            "status": "FAILED",
            "restartWorker": False,
            "cleanupFailure": {"code": "OUT_OF_MEMORY", "transient": True},
        }
        code, _ = self.handle(record)
        self.assertEqual(code, 0)
        fail = [e[2] for e in self.trace if e[:2] == ("post", "fail")][0]
        self.assertEqual(fail["code"], "OUT_OF_MEMORY")
        self.assertEqual(self.log_fields("FAILED")[0]["timing"], {})

    def test_restart_without_failure_reports_cuda_error(self):
        record = succeeded()
        record["restartWorker"] = True
        code, _ = self.handle(record)
        self.assertEqual(code, 75)
        fail = [e[2] for e in self.trace if e[:2] == ("post", "fail")][0]
        self.assertEqual((fail["code"], fail["transient"]), ("CUDA_ERROR", True))

    def test_failed_record_report_auth_rejected_returns_75_with_restart(self):
        record = {"jobId": JOB_ID, "status": "FAILED", "restartWorker": True}
        code, _ = self.handle(record, responses={"fail": [ApiError(401, "AUTH")]})
        self.assertEqual(code, 75)
        self.assertEqual(self.results()[-1], ("AUTH_REJECTED", None))

    def test_failed_record_report_api_error_goes_to_generic_handler(self):
        record = {"jobId": JOB_ID, "status": "FAILED", "restartWorker": True}
        bad = [ApiError(400, "BAD"), ApiError(400, "BAD")]
        code, _ = self.handle(record, responses={"fail": bad})
        self.assertEqual(code, 75)
        # 첫 보고가 실패하면 일반 예외 처리에서 한 번 더 보고하고, 그것도 실패하면 불확실로 남긴다.
        self.assertEqual(
            [r for r, _ in self.results()],
            ["CLAIMED", "RESTART", "RESTART", "REPORT_UNCERTAIN"],
        )
        self.assertEqual(self.operations().count("fail"), 2)
        self.assertEqual(
            [e[:3] for e in self.trace if e[0] == "write"],
            [("write", "FAILED", False), ("write", "FAILED", True)],
        )

    # --- 작업 중단(JobStopped) ---

    def test_stop_after_restart_record_returns_75(self):
        record = {"jobId": JOB_ID, "status": "FAILED", "restartWorker": True}
        code, _ = self.handle(record, stop_at=2, fatal=True)
        self.assertEqual(code, 75)
        self.assertEqual(self.results()[-1], ("STOPPED", None))
        self.assertNotIn("fail", self.operations())
        self.assertEqual(self.trace[-2:], [("prune",), ("exit",)])

    def test_fatal_stop_returns_2(self):
        code, _ = self.handle(succeeded(), stop_at=2, fatal=True)
        self.assertEqual(code, 2)
        self.assertEqual(self.log_fields("STOPPED"), [{"reason": "CANCELED"}])

    def test_plain_stop_returns_0(self):
        code, _ = self.handle(succeeded(), stop_at=2)
        self.assertEqual(code, 0)

    # --- 설정 오류(인증 거절) ---

    def test_auth_rejected_in_upload_returns_2(self):
        code, _ = self.handle(
            succeeded(), responses={"transfer-urls": [ApiError(403, "AUTH")]}
        )
        self.assertEqual(code, 2)
        self.assertEqual(self.results()[-1], ("AUTH_REJECTED", "UPLOADING_RESULT"))
        self.assertEqual(self.trace[-2:], [("prune",), ("exit",)])

    # --- 그 밖의 예외 ---

    def test_cuda_exception_restarts_and_report_auth_rejected_returns_75(self):
        code, _ = self.handle(
            error=RuntimeError("CUDA error: test"),
            responses={"fail": [ApiError(401, "AUTH")]},
        )
        self.assertEqual(code, 75)
        self.assertEqual(
            [r for r, _ in self.results()], ["CLAIMED", "RESTART", "AUTH_REJECTED"]
        )
        restart = self.log_fields("RESTART")[0]
        self.assertEqual(
            restart,
            {
                "code": "CUDA_ERROR",
                "transient": True,
                "error": "RuntimeError",
                "httpStatus": None,
                "timing": {},
            },
        )
        self.assertEqual(
            [e[:3] for e in self.trace if e[0] == "write"], [("write", "FAILED", True)]
        )

    def test_exception_report_auth_rejected_without_restart_returns_2(self):
        code, _ = self.handle(
            error=ValueError("boom"), responses={"fail": [ApiError(403, "AUTH")]}
        )
        self.assertEqual(code, 2)

    def test_exception_report_uncertain_returns_0(self):
        code, _ = self.handle(
            error=ValueError("boom"), responses={"fail": [ApiError(400, "BAD")]}
        )
        self.assertEqual(code, 0)
        self.assertEqual(self.results()[-1], ("REPORT_UNCERTAIN", None))

    def test_exception_report_stopped_returns_0(self):
        code, _ = self.handle(
            error=GpuFailure("OUT_OF_MEMORY", "oom", transient=True),
            responses={"fail": [ApiError(404, "GONE")]},
        )
        self.assertEqual(code, 0)
        self.assertEqual(self.results()[-1], ("FAILED", None))

    def test_source_gone_is_unreadable(self):
        code, _ = self.handle(
            claim=claimed("SHAPE_EDIT"),
            responses={"transfer-urls": [ApiError(410, "FILE_DELETED")]},
        )
        self.assertEqual(code, 0)
        fail = [e[2] for e in self.trace if e[:2] == ("post", "fail")][0]
        self.assertEqual(fail["code"], "SOURCE_UNREADABLE")

    def test_folder_failure_writes_no_record(self):
        self.config.directory.mkdir(parents=True, exist_ok=True)
        with patch(
            "nl3d_gpu.worker_files.WorkFolders.create", side_effect=OSError("disk")
        ):
            code, _ = self.handle(succeeded())
        self.assertEqual(code, 0)
        self.assertNotIn("write", self.operations())
        self.assertNotIn("run_job", self.operations())
        self.assertEqual(self.results()[-1], ("FAILED", None))

    def test_prune_failure_is_logged_after_the_job(self):
        def broken_prune(_folders):
            raise OSError("busy")

        with patch("nl3d_gpu.worker_files.WorkFolders.prune", broken_prune):
            code, _ = self.handle(succeeded())
        self.assertEqual(code, 0)
        self.assertEqual(self.results()[-1], ("CLEANUP_FAILED", None))
        self.assertEqual(self.trace[-1], ("exit",))


if __name__ == "__main__":
    unittest.main()
