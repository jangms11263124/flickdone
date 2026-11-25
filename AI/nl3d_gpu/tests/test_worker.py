"""실제 로컬 HTTP와 가짜 GPU 부품으로 Pull·전송·점유·복구 경계를 확인한다."""

from collections import defaultdict, deque
from contextlib import redirect_stdout
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

import _paths  # noqa: F401
from fakes import OutOfMemoryError, box_stl, parts
from nl3d_gpu.api import ApiError
from nl3d_gpu.failures import JobStopped
from nl3d_gpu.heartbeat import Heartbeat
from nl3d_gpu.settings import GpuSettings
from nl3d_gpu.worker import PullWorker, main, valid_claim
from nl3d_gpu.worker_config import ConfigurationError, WorkerConfig
from nl3d_gpu import worker_files
from nl3d_gpu.worker_files import WorkFolders, log_event


def claimed(kind="GENERATE", unit="MM"):
    return {
        "jobId": "mjb_" + uuid4().hex[:16],
        "attemptId": str(uuid4()),
        "leaseSeconds": 90,
        "kind": kind,
        "generative": {"mode": kind, "promptEn": "A small simple toy box."},
        "seed": 42,
        "source": {"format": "STL", "unit": unit} if kind == "SHAPE_EDIT" else None,
    }


class State:
    def __init__(self):
        self.claims = deque()
        self.requests, self.puts = [], []
        self.counts = defaultdict(int)
        self.responses = {}
        self.cancel_stage = None
        self.source = b""
        self.expire_get = self.expire_put = False


def serve(state):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def answer(self, status, value):
            data = json.dumps(value).encode() if value is not None else b""
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            operation = self.path.rsplit("/", 1)[-1]
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            state.requests.append((operation, body))
            state.counts[operation] += 1
            number = state.counts[operation]
            if (operation, number) in state.responses:
                status, value = state.responses[operation, number]
                if status == 0:
                    self.close_connection = True
                    return
                if status == -1:
                    # 완료는 처리됐지만 응답 본문이 전송 도중 끊어진 경우.
                    self.send_response(200)
                    self.send_header("Content-Length", "100")
                    self.end_headers()
                    self.wfile.write(b'{"')
                    self.close_connection = True
                    return
                self.answer(status, value)
                return
            if operation == "claim":
                status, value = state.claims.popleft() if state.claims else (204, None)
                self.answer(status, value)
            elif operation == "heartbeat":
                self.answer(
                    200,
                    {
                        "leaseUntil": "2099-01-01T00:00:00Z",
                        "canceled": state.cancel_stage == body.get("stage")
                        and state.cancel_stage is not None,
                    },
                )
            elif operation == "transfer-urls":
                endpoint = f"http://127.0.0.1:{self.server.server_port}"
                self.answer(
                    200,
                    {
                        "sourceGetUrl": endpoint + "/source?signature=temporary",
                        "uploads": [
                            {
                                "name": entry["name"],
                                "url": endpoint
                                + "/objects/"
                                + entry["name"]
                                + "?signature=temporary",
                                "contentType": "image/png"
                                if entry["name"] == "concept.png"
                                else "model/gltf-binary",
                            }
                            for entry in body.get("upload", [])
                        ],
                        "expiresAt": "2099-01-01T00:00:00Z",
                    },
                )
            else:
                self.answer(
                    200,
                    {
                        "jobId": self.path.rsplit("/", 2)[-2],
                        "status": "WAITING_CPU"
                        if operation == "complete"
                        else "FAILED",
                    },
                )

        def do_GET(self):
            state.counts["get"] += 1
            if state.expire_get and state.counts["get"] == 1:
                self.answer(403, {})
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(state.source)))
            self.end_headers()
            self.wfile.write(state.source)

        def do_PUT(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            state.counts["put"] += 1
            if state.expire_put and state.counts["put"] == 1:
                self.answer(403, {})
                return
            state.puts.append(
                (
                    self.headers["Content-Type"],
                    int(self.headers["Content-Length"]),
                    body,
                    self.headers.get("Authorization"),
                )
            )
            self.answer(200, {})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


class Waits:
    def __init__(self, limit=1):
        self.delays, self.limit = [], limit

    def is_set(self):
        return len(self.delays) >= self.limit

    def wait(self, seconds):
        self.delays.append(seconds)
        return self.is_set()


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.state = State()
        self.server, self.thread = serve(self.state)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.config = WorkerConfig(
            f"http://127.0.0.1:{self.server.server_port}/api/v1",
            "svc_" + uuid4().hex,
            "test",
            self.root / "jobs",
        )
        self.parts = parts(settings=GpuSettings(flux_size=32))
        self.output = io.StringIO()

    def run_one(self, claim=None):
        self.state.claims.append((200, claim or claimed()))
        worker = PullWorker(self.config, self.parts, sleep=lambda _: None)
        with redirect_stdout(self.output):
            return worker.run(once=True)

    def requests(self, operation):
        return [body for op, body in self.state.requests if op == operation]

    def test_generate_uploads_exact_headers_and_completes(self):
        claim = claimed()
        self.assertEqual(self.run_one(claim), 0)
        self.assertIsNone(self.requests("claim")[0]["loaded"])
        self.assertEqual(
            [b["stage"] for b in self.requests("heartbeat") if "stage" in b],
            [
                "GENERATING_IMAGE",
                "REMOVING_BACKGROUND",
                "BUILDING_3D",
                "BAKING",
                "UPLOADING_RESULT",
                "UPLOADING_RESULT",
            ],
        )
        self.assertEqual(len(self.state.puts), 2)
        for content_type, size, body, authorization in self.state.puts:
            self.assertIn(content_type, {"model/gltf-binary", "image/png"})
            self.assertEqual(size, len(body))
            self.assertIsNone(authorization)
        complete = self.requests("complete")[0]
        self.assertEqual(
            (complete["attemptId"], complete["seed"]), (claim["attemptId"], 42)
        )
        self.assertNotIn("mmPerUnit", complete)
        self.assertTrue(
            all(
                type(value) in {int, float}
                for value in complete["timingSeconds"].values()
            )
        )
        # A successful job's folder is kept for diagnosis (pruned to the newest folders.keep).
        kept = list(self.config.directory.glob("mjb_*/*/job.json"))
        self.assertEqual(len(kept), 1)

    def test_shape_edit_propagates_inch_unit_and_original_scale(self):
        path = box_stl(self.root / "input.stl", extents=(1, 0.5, 0.25))
        self.state.source = path.read_bytes()
        self.assertEqual(self.run_one(claimed("SHAPE_EDIT", "INCH")), 0)
        self.assertEqual(self.state.counts["get"], 1)
        self.assertAlmostEqual(
            self.requests("complete")[0]["mmPerUnit"],
            25.4 / GpuSettings().normalised_longest,
            places=5,
        )

    def test_cancel_and_stale_stop_before_next_model_stage(self):
        self.state.cancel_stage = "BUILDING_3D"
        self.assertEqual(self.run_one(), 0)
        self.assertEqual(self.parts.host.models["trellis"].calls, [])
        self.assertEqual(self.requests("complete") + self.requests("fail"), [])
        self.assertEqual(self.state.puts, [])

    def test_heartbeat_stale_does_not_report_failure(self):
        self.state.responses["heartbeat", 1] = (
            409,
            {"error": {"code": "ATTEMPT_STALE"}},
        )
        self.assertEqual(self.run_one(), 0)
        self.assertEqual(self.requests("fail") + self.requests("complete"), [])

    def test_expired_upload_url_refreshes_transfer_urls(self):
        self.state.expire_put = True
        self.assertEqual(self.run_one(), 0)
        self.assertEqual(self.state.counts["transfer-urls"], 2)
        self.assertEqual(len(self.state.puts), 2)

    def test_expired_source_url_is_refreshed(self):
        self.state.source = box_stl(self.root / "source.stl").read_bytes()
        self.state.expire_get = True
        self.assertEqual(self.run_one(claimed("SHAPE_EDIT")), 0)
        self.assertEqual(self.state.counts["get"], 2)

    def test_complete_lost_response_reuses_attempt_without_extra_upload(self):
        self.state.responses["complete", 1] = (0, {})
        self.assertEqual(self.run_one(), 0)
        self.assertEqual(self.requests("complete")[0], self.requests("complete")[1])
        self.assertEqual(len(self.state.puts), 2)

    def test_truncated_complete_response_reuses_attempt(self):
        self.state.responses["complete", 1] = (-1, None)
        self.assertEqual(self.run_one(), 0)
        self.assertEqual(self.state.counts["complete"], 2)
        self.assertEqual(self.state.counts["put"], 2)
        self.assertEqual(self.requests("complete")[0], self.requests("complete")[1])

    def test_missing_output_reuploads_once_and_transient_failure_if_still_missing(self):
        for number in (1, 2):
            self.state.responses["complete", number] = (
                409,
                {"error": {"code": "GPU_OUTPUT_MISSING"}},
            )
        self.assertEqual(self.run_one(), 0)
        self.assertEqual(len(self.state.puts), 4)
        self.assertTrue(self.requests("fail")[0]["transient"])

    def test_cuda_error_reports_then_requests_restart(self):
        self.parts.host.models["trellis"].error = RuntimeError("CUDA error: test")
        self.assertEqual(self.run_one(), 75)
        self.assertEqual(self.requests("fail")[0]["code"], "CUDA_ERROR")
        self.assertEqual(self.requests("complete"), [])

    def test_oom_is_transient_and_fail_stale_replay_is_normal(self):
        self.parts.host.models["trellis"].error = OutOfMemoryError("test")
        self.state.responses["fail", 1] = (0, {})
        self.state.responses["fail", 2] = (409, {"error": {"code": "ATTEMPT_STALE"}})
        self.assertEqual(self.run_one(), 0)
        self.assertEqual(self.requests("fail")[0], self.requests("fail")[1])
        self.assertEqual(self.requests("fail")[0]["code"], "OUT_OF_MEMORY")
        self.assertTrue(self.requests("fail")[0]["transient"])

    def test_source_deleted_is_nontransient(self):
        self.state.responses["transfer-urls", 1] = (
            410,
            {"error": {"code": "FILE_DELETED"}},
        )
        self.assertEqual(self.run_one(claimed("SHAPE_EDIT")), 0)
        self.assertEqual(self.requests("fail")[0]["code"], "SOURCE_UNREADABLE")
        self.assertFalse(self.requests("fail")[0]["transient"])

    def test_model_failure_message_and_local_record_do_not_leak(self):
        self.parts.host.models["trellis"].error = RuntimeError(
            self.config.token
            + " "
            + self.config.base_url
            + "/private?signature=private "
            + str(self.root)
            + "/private "
            + "x" * 700
        )
        log_file = self.root / "logs" / "worker.jsonl"
        worker_files.open_log_file(log_file)
        self.addCleanup(worker_files.close_log_file)
        self.assertEqual(self.run_one(), 0)
        worker_files.close_log_file()
        failure = self.requests("fail")[0]
        self.assertLessEqual(len(failure["message"]), 500)
        record = next(self.config.directory.glob("mjb_*/*/job.json")).read_text(
            encoding="utf-8"
        )
        collected = log_file.read_text(encoding="utf-8")
        self.assertIn('"code": "GENERATION_FAILED"', collected)
        for text in (self.output.getvalue(), collected):
            self.assertNotIn("toy box", text, "PROMPT_IN_LOG")
            self.assertNotIn(str(self.root), text, "PATH_IN_LOG")
        for text in (failure["message"], record, self.output.getvalue(), collected):
            self.assertNotIn(self.config.token, text, "TOKEN_REDACTION_FAILED")
            self.assertNotIn(self.config.base_url, text, "ENDPOINT_REDACTION_FAILED")
            self.assertNotIn("signature=", text, "SIGNED_URL_REDACTION_FAILED")

    def events(self):
        return [
            json.loads(line)
            for line in self.output.getvalue().splitlines()
            if line.startswith("{")
        ]

    def test_log_lines_mark_claim_each_stage_and_success(self):
        claim = claimed()
        self.assertEqual(self.run_one(claim), 0)
        lines = [e for e in self.events() if e["jobId"] == claim["jobId"]]
        self.assertEqual(
            [(e["result"], e["stage"]) for e in lines],
            [
                ("CLAIMED", None),
                ("RUNNING", "GENERATING_IMAGE"),
                ("RUNNING", "REMOVING_BACKGROUND"),
                ("RUNNING", "BUILDING_3D"),
                ("RUNNING", "BAKING"),
                ("RUNNING", "UPLOADING_RESULT"),
                ("SUCCEEDED", "UPLOADING_RESULT"),
            ],
        )
        self.assertEqual({e["level"] for e in lines}, {"INFO"})
        self.assertEqual({e["attempt"] for e in lines}, {claim["attemptId"][:8]})
        seconds = [e["seconds"] for e in lines]
        self.assertEqual(seconds, sorted(seconds), "SECONDS_IS_CUMULATIVE")
        done = lines[-1]
        self.assertEqual(done["kind"], "GENERATE")
        self.assertEqual(
            set(done["timing"]),
            {"GENERATING_IMAGE", "REMOVING_BACKGROUND", "BUILDING_3D", "BAKING"},
        )

    def test_shape_edit_logs_source_download_start(self):
        self.state.source = box_stl(self.root / "source.stl").read_bytes()
        self.assertEqual(self.run_one(claimed("SHAPE_EDIT")), 0)
        stages = [e["stage"] for e in self.events() if e["result"] == "RUNNING"]
        self.assertEqual(stages[:2], ["DOWNLOADING_SOURCE", "RENDERING_SOURCE"])

    def test_model_failure_line_has_allowlisted_code_before_report(self):
        self.parts.host.models["trellis"].error = OutOfMemoryError("test")
        self.assertEqual(self.run_one(), 0)
        failed = [e for e in self.events() if e["result"] == "FAILED"]
        self.assertEqual(len(failed), 1)
        self.assertEqual(
            (failed[0]["level"], failed[0]["stage"], failed[0]["code"]),
            ("ERROR", "BUILDING_3D", "OUT_OF_MEMORY"),
        )
        self.assertTrue(failed[0]["transient"])
        self.assertIn("GENERATING_IMAGE", failed[0]["timing"])
        self.assertRegex(
            failed[0]["say"],
            r"^말로 만들기 GPU 작업 실패 · 3D 만들기 단계 · GPU 메모리 부족 · "
            r"(\d+\.\d초 · )?시도가 남았으면 서버가 다시 맡김$",
        )

    def test_each_line_starts_with_korean_say_and_keeps_fields(self):
        """줄 맨 앞 `say`는 사람이 읽는 한국어, 나머지 필드는 예전과 같다."""
        claim = claimed()
        self.assertEqual(self.run_one(claim), 0)
        raw = [
            line
            for line in self.output.getvalue().splitlines()
            if line.startswith("{") and claim["jobId"] in line
        ]
        self.assertTrue(all(line.startswith('{"say": "') for line in raw))
        lines = [e for e in self.events() if e["jobId"] == claim["jobId"]]
        says = [e["say"] for e in lines]
        self.assertEqual(says[0], "말로 만들기 GPU 작업 받음 · 새로 만들기")
        self.assertRegex(says[1], r"^그림 만들기 시작( · \d+\.\d초째)?$")
        self.assertRegex(says[3], r"^3D 만들기 시작( · \d+\.\d초째)?$")
        self.assertRegex(says[-1], r"^말로 만들기 GPU 작업 성공 · 새로 만들기")
        for line in lines:
            self.assertEqual(
                list(line)[:8],
                [
                    "say",
                    "time",
                    "level",
                    "jobId",
                    "attempt",
                    "stage",
                    "result",
                    "seconds",
                ],
            )

    def test_transfer_failure_logs_status_not_response_code(self):
        self.state.responses["transfer-urls", 1] = (
            400,
            {"error": {"code": "SERVER_SIDE_DETAIL"}},
        )
        self.assertEqual(self.run_one(), 0)
        failed = [e for e in self.events() if e["result"] == "FAILED"]
        self.assertEqual(len(failed), 1)
        self.assertEqual(
            {k: failed[0][k] for k in ("stage", "code", "httpStatus", "error")},
            {
                "stage": "UPLOADING_RESULT",
                "code": "GENERATION_FAILED",
                "httpStatus": 400,
                "error": "ApiError",
            },
        )
        self.assertNotIn("SERVER_SIDE_DETAIL", self.output.getvalue())
        self.assertEqual(self.requests("fail")[0]["code"], "GENERATION_FAILED")

    def test_auth_rejection_during_job_is_logged(self):
        self.state.responses["transfer-urls", 1] = (401, {})
        self.assertEqual(self.run_one(), 2)
        self.assertEqual(self.events()[-1]["result"], "AUTH_REJECTED")
        self.assertEqual(self.events()[-1]["level"], "ERROR")

    def test_cancel_logs_stop_reason(self):
        self.state.cancel_stage = "BUILDING_3D"
        self.assertEqual(self.run_one(), 0)
        stopped = [e for e in self.events() if e["result"] == "STOPPED"]
        self.assertEqual(
            (stopped[0]["stage"], stopped[0]["reason"], stopped[0]["level"]),
            ("BUILDING_3D", "CANCELED", "WARN"),
        )

    def test_malformed_claim_fails_known_attempt_and_does_not_load_models(self):
        claim = claimed("SHAPE_EDIT")
        del claim["source"]["unit"]
        self.assertEqual(self.run_one(claim), 0)
        self.assertFalse(self.requests("fail")[0]["transient"])
        self.assertEqual(self.parts.host.flux.calls, [])

    def test_malformed_response_collections_are_not_executed(self):
        for key, value in (
            ("kind", []),
            ("source", []),
            ("seed", True),
            ("leaseSeconds", 0),
            ("generative", None),
        ):
            claim = claimed("SHAPE_EDIT")
            claim[key] = value
            self.assertFalse(valid_claim(claim))
        for key in ("format", "unit"):
            claim = claimed("SHAPE_EDIT")
            claim["source"][key] = []
            self.assertFalse(valid_claim(claim))

    def test_same_work_directory_has_only_one_owner(self):
        folders = WorkFolders(self.root / "locked")
        self.addCleanup(folders.close)
        with self.assertRaises(ValueError):
            WorkFolders(self.root / "locked")

    def test_expired_claim_is_skipped_before_any_work(self):
        claim = claimed()
        moments = iter([0, 100])
        worker = PullWorker(self.config, self.parts, clock=lambda: next(moments, 100))
        self.state.claims.append((200, claim))
        with redirect_stdout(self.output):
            self.assertEqual(worker.run(once=True), 0)
        self.assertEqual(
            self.requests("heartbeat")
            + self.requests("fail")
            + self.requests("complete"),
            [],
        )
        self.assertEqual(
            [(e["result"], e.get("reason")) for e in self.events()],
            [("CLAIMED", None), ("STOPPED", "LEASE_EXPIRED")],
        )

    def test_lease_expiring_during_job_logs_reason(self):
        now = [0.0]
        trellis = self.parts.host.models["trellis"]
        original = trellis.run

        def slow(*args, **kwargs):
            now[0] += 1000  # 3D 생성 중 점유 기한(90초)이 지난다.
            return original(*args, **kwargs)

        trellis.run = slow
        self.state.claims.append((200, claimed()))
        worker = PullWorker(
            self.config, self.parts, clock=lambda: now[0], sleep=lambda _: None
        )
        with redirect_stdout(self.output):
            self.assertEqual(worker.run(once=True), 0)
        stopped = [e for e in self.events() if e["result"] == "STOPPED"]
        self.assertEqual(
            [(e["stage"], e.get("reason")) for e in stopped],
            [("BUILDING_3D", "LEASE_EXPIRED")],
        )
        self.assertEqual(self.requests("fail") + self.requests("complete"), [])

    def test_claim_auth_errors_are_configuration_exit(self):
        for status in (401, 403):
            self.state.claims.append((status, {}))
            with redirect_stdout(self.output):
                self.assertEqual(PullWorker(self.config, self.parts).run(once=True), 2)

    def test_claim_rejection_keeps_resident_worker_running(self):
        # 배포 중 404 같은 거절이 와도 상주 워커는 물러났다가 다시 claim한다.
        stop = Waits(4)
        self.state.claims.extend([(404, {}), (400, {}), (404, {})])
        worker = PullWorker(self.config, self.parts, stop=stop, jitter=lambda: 0)
        with redirect_stdout(self.output):
            self.assertEqual(worker.run(), 0)
        self.assertEqual(stop.delays, [2, 4, 8, 5])
        rejected = [e for e in self.events() if e["result"] == "CLAIM_REJECTED"]
        self.assertEqual(
            [(e["level"], e["httpStatus"], e["retry"]) for e in rejected],
            [("ERROR", 404, 1), ("ERROR", 400, 2), ("ERROR", 404, 3)],
        )
        self.assertEqual(
            rejected[0]["say"],
            "작업 가져오기 거절됨 · HTTP 404 · 잠시 뒤 다시 시도(1번째)",
        )

    def test_claim_rejection_ends_one_shot_run(self):
        self.state.claims.append((404, {}))
        with redirect_stdout(self.output):
            self.assertEqual(PullWorker(self.config, self.parts).run(once=True), 2)

    def test_idle_wait_and_backoff_are_bounded(self):
        stop = Waits()
        worker = PullWorker(self.config, self.parts, stop=stop)
        self.assertEqual(worker.run(), 0)
        self.assertEqual(stop.delays, [5])
        stop = Waits(8)
        self.state.claims.extend([(503, {})] * 8)
        worker = PullWorker(self.config, self.parts, stop=stop, jitter=lambda: 0)
        self.assertEqual(worker.run(), 0)
        self.assertEqual(stop.delays, [2, 4, 8, 16, 32, 60, 60, 60])

    def test_logical_deadline_uses_request_send_time(self):
        clock = [10.0]
        api = Mock()

        def reply(*_args, **_kwargs):
            clock[0] += 5
            return {"canceled": False, "leaseUntil": "2099-01-01T00:00:00Z"}

        api.post.side_effect = reply
        monitor = Heartbeat(api, claimed(), 0, clock=lambda: clock[0])
        monitor.renew()
        self.assertEqual(monitor.deadline, 100)
        self.assertIsNone(monitor.reason)
        clock[0] = 101
        with self.assertRaises(JobStopped):
            monitor.check()
        self.assertEqual(monitor.reason, "LEASE_EXPIRED")

    def test_failed_heartbeats_never_extend_logical_deadline(self):
        clock = [0.0]
        api = Mock(post=Mock(side_effect=ApiError()))
        monitor = Heartbeat(api, claimed(), 0, clock=lambda: clock[0])

        class Wait:
            def is_set(self):
                return False

            def wait(self, seconds):
                clock[0] += seconds
                return False

        monitor.stop = Wait()
        monitor.renew()
        self.assertEqual(monitor.deadline, 90)
        self.assertEqual(clock[0], 14)
        clock[0] = 91
        with self.assertRaises(JobStopped):
            monitor.renew()

    def test_background_heartbeat_and_stage_stop_propagate(self):
        monitor = Heartbeat(
            Mock(
                post=Mock(
                    return_value={
                        "canceled": False,
                        "leaseUntil": "2099-01-01T00:00:00Z",
                    }
                )
            ),
            claimed(),
            time.monotonic(),
            interval=0.01,
        )
        with monitor:
            time.sleep(0.04)
        self.assertGreater(monitor.api.post.call_count, 0)
        from nl3d_gpu.pipeline import GpuJob, run_job

        with self.assertRaises(JobStopped):
            run_job(
                GpuJob("job", "GENERATE", "A small simple toy box.", 1),
                self.root / "stopped",
                self.parts,
                lambda _: (_ for _ in ()).throw(JobStopped()),
            )

    def test_old_failure_folders_are_limited_and_unowned_files_preserved(self):
        folders = WorkFolders(self.root / "owned", keep=2)
        self.addCleanup(folders.close)
        untouched = folders.root / "unrelated"
        untouched.mkdir()
        for _ in range(4):
            folders.create(claimed())
        folders.prune()
        self.assertEqual(len(list(folders.root.glob("mjb_*/*/" + folders.marker))), 2)
        self.assertTrue(untouched.is_dir())

    def test_configuration_checks_and_check_config_are_offline(self):
        env = {
            "NL3D_GPU_" + field: "unused"
            for field in (
                "FLUX_DIR",
                "TRELLIS_DIR",
                "TRELLIS_SOURCE",
                "ALCHEMY_DIR",
                "ALCHEMY_SOURCE",
                "BIREFNET_DIR",
                "CUTOUT_PYTHON",
                "BLENDER",
            )
        }
        env.update(
            NL3D_GPU_API_BASE_URL=self.config.base_url,
            NL3D_GPU_WORKER_TOKEN=self.config.token,
            NL3D_GPU_WORK_DIR=str(self.root),
            CUDA_VISIBLE_DEVICES="1",
        )
        with (
            patch.dict(os.environ, env, clear=True),
            patch("nl3d_gpu.worker.PullWorker") as worker,
            patch("nl3d_gpu.__main__.start_parts") as startup,
            redirect_stdout(self.output),
        ):
            self.assertEqual(main(["--check-config"]), 0)
            worker.assert_not_called()
            startup.assert_not_called()
            for key, value in (
                ("NL3D_GPU_API_BASE_URL", "http://remote.invalid/api/v1"),
                ("NL3D_GPU_WORKER_TOKEN", "invalid"),
                ("CUDA_VISIBLE_DEVICES", ""),
            ):
                with (
                    patch.dict(os.environ, {key: value}),
                    self.assertRaises(ConfigurationError),
                ):
                    WorkerConfig.from_env()

    def test_cli_once_closes_sidecar(self):
        self.parts.cutout.close = Mock()
        config = replace(self.config)
        with (
            patch("nl3d_gpu.worker.WorkerConfig.from_env", return_value=config),
            patch("nl3d_gpu.__main__.start_parts", return_value=(self.parts, {})),
            patch("nl3d_gpu.worker.PullWorker") as worker,
        ):
            worker.return_value.run.return_value = 75
            self.assertEqual(main(["--once"]), 75)
            self.parts.cutout.close.assert_called_once()

    def test_log_file_setting_must_be_absolute(self):
        env = {
            "NL3D_GPU_" + key: "/models/x"
            for key in (
                "FLUX_DIR",
                "TRELLIS_DIR",
                "TRELLIS_SOURCE",
                "ALCHEMY_DIR",
                "ALCHEMY_SOURCE",
                "BIREFNET_DIR",
                "CUTOUT_PYTHON",
                "BLENDER",
            )
        }
        env.update(
            NL3D_GPU_API_BASE_URL=self.config.base_url,
            NL3D_GPU_WORKER_TOKEN=self.config.token,
            NL3D_GPU_WORK_DIR=str(self.root),
            CUDA_VISIBLE_DEVICES="1",
        )
        self.assertIsNone(WorkerConfig.from_env(env).log_file)
        target = self.root / "logs" / "worker.jsonl"
        self.assertEqual(
            WorkerConfig.from_env({**env, "NL3D_GPU_LOG_FILE": str(target)}).log_file,
            target.resolve(),
        )
        with self.assertRaises(ConfigurationError):
            WorkerConfig.from_env({**env, "NL3D_GPU_LOG_FILE": "logs/worker.jsonl"})

    def test_cli_writes_start_and_stop_to_log_file(self):
        target = self.root / "logs" / "worker.jsonl"
        config = replace(self.config, log_file=target)
        self.parts.cutout.close = Mock()
        with (
            patch("nl3d_gpu.worker.WorkerConfig.from_env", return_value=config),
            patch(
                "nl3d_gpu.__main__.start_parts",
                return_value=(self.parts, {"seconds": 151.2}),
            ),
            patch("nl3d_gpu.worker.PullWorker") as worker,
            redirect_stdout(self.output),
        ):
            worker.return_value.run.return_value = 75
            self.assertEqual(main(["--once"]), 75)
        lines = [json.loads(line) for line in target.read_text("utf-8").splitlines()]
        self.assertEqual(
            [(e["result"], e.get("loadSeconds"), e.get("exitCode")) for e in lines],
            [("WORKER_STARTED", 151.2, None), ("WORKER_STOPPED", None, 75)],
        )
        self.assertEqual(self.output.getvalue().count("WORKER_"), 2)

    def test_first_signal_drains_and_second_signal_closes_sidecar(self):
        for second in (False, True):
            handlers = {}
            self.parts.cutout.close = Mock()

            def register(number, handler):
                handlers[number] = handler
                return lambda *_: None

            with (
                patch(
                    "nl3d_gpu.worker.WorkerConfig.from_env", return_value=self.config
                ),
                patch("nl3d_gpu.__main__.start_parts", return_value=(self.parts, {})),
                patch("nl3d_gpu.worker.signal.signal", side_effect=register),
                patch("nl3d_gpu.worker.PullWorker") as worker,
            ):

                def execute(**_kwargs):
                    handlers[signal.SIGTERM](None, None)
                    self.assertTrue(worker.call_args.kwargs["stop"].is_set())
                    if second:
                        handlers[signal.SIGTERM](None, None)
                    return 0

                worker.return_value.run.side_effect = execute
                if second:
                    with self.assertRaises(SystemExit) as error:
                        main(["--once"])
                    self.assertEqual(error.exception.code, 0)
                else:
                    self.assertEqual(main(["--once"]), 0)
                self.parts.cutout.close.assert_called_once()


class LogFileTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(worker_files.close_log_file)
        self.target = Path(self.tmp.name) / "logs" / "worker.jsonl"

    def test_file_holds_only_structured_lines_and_rotates(self):
        with (
            patch.object(worker_files, "LOG_FILE_BYTES", 600),
            redirect_stdout(io.StringIO()),
        ):
            worker_files.open_log_file(self.target)
            for number in range(60):
                print("library progress 50%|#####", flush=True)
                log_event(
                    {"jobId": "mjb_test", "attemptId": "0" * 36},
                    "BAKING",
                    "RUNNING",
                    number,
                )
        files = sorted(self.target.parent.iterdir())
        self.assertEqual(len(files), 1 + worker_files.LOG_FILE_BACKUPS)
        for path in files:
            self.assertLessEqual(path.stat().st_size, 600)
            for line in path.read_text("utf-8").splitlines():
                self.assertEqual(json.loads(line)["result"], "RUNNING")

    def test_close_removes_and_closes_every_handler(self):
        # 핸들러가 둘 이상이어도 하나도 남기지 않는다(순회 중 삭제로 건너뛰지 않음).
        handlers = [Mock(), Mock(), Mock()]
        for handler in handlers:
            worker_files._log_file.addHandler(handler)
        worker_files.close_log_file()
        self.assertEqual(worker_files._log_file.handlers, [])
        for handler in handlers:
            handler.close.assert_called_once_with()

    def test_unsafe_values_are_dropped(self):
        output = io.StringIO()
        with redirect_stdout(output):
            log_event(
                {},
                None,
                "SOMETHING_NEW",
                error="https://storage.invalid/a?signature=secret",
                note="free text with spaces",
                httpStatus=503,
                ratio=float("nan"),
                timing={"BAKING": 1.5, "https://x": 2, "BUILDING_3D": "slow"},
            )
        line = json.loads(output.getvalue())
        self.assertEqual((line["result"], line["level"]), ("UNKNOWN", "WARN"))
        self.assertEqual(line["httpStatus"], 503)
        self.assertEqual(line["timing"], {"BAKING": 1.5})
        for key in ("error", "note", "ratio", "say"):
            self.assertNotIn(key, line)  # 모르는 결과에는 한국어 설명을 붙이지 않는다
        self.assertNotIn("signature", output.getvalue())

    def test_korean_say_uses_only_filtered_values(self):
        output = io.StringIO()
        claim = {"jobId": "mjb_test", "attemptId": "0" * 36}
        with redirect_stdout(output):
            log_event(
                claim,
                "BAKING",
                "STOPPED",
                12.34,
                reason="https://storage.invalid/a?signature=secret",
            )
            log_event(claim, None, "CLAIM_RETRY", httpStatus=503, retry=2)
            log_event(claim, "https://x", "RUNNING", 0, say="내 강아지 이름")
            log_event({}, None, "WORKER_FAILED", error="free text with spaces")
        says = [json.loads(line)["say"] for line in output.getvalue().splitlines()]
        self.assertEqual(
            says,
            [
                "작업 중단 · 굽기 단계 · 12.3초째",
                "작업 가져오기 실패 · HTTP 503 · 잠시 뒤 다시 시도(2번째)",
                "다음 단계 시작",
                "GPU 워커 실행 실패",
            ],
        )
        self.assertNotIn("signature", output.getvalue())
        self.assertNotIn("강아지", output.getvalue())

    def test_failure_code_outside_allowlist_is_generic(self):
        self.assertEqual(
            worker_files.failure_fields({"code": "RAW_SERVER_CODE", "transient": 1}),
            {"code": "GENERATION_FAILED", "transient": False},
        )


class WorkerScriptTests(unittest.TestCase):
    def test_shell_only_restarts_cuda_exit_code(self):
        bash = shutil.which("bash")
        if os.name == "nt" and shutil.which("git"):
            candidate = (
                Path(shutil.which("git")).resolve().parents[1] / "bin" / "bash.exe"
            )
            if candidate.is_file():
                bash = str(candidate)
        if not bash:
            self.skipTest("Bash 실행 환경 없음: 서버 확인 항목")
        script = Path(__file__).resolve().parents[1] / "run_worker.sh"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fake = root / "python"
            fake.write_text(
                '#!/usr/bin/env bash\ncount=0\nif [[ -f "$TEST_COUNTER" ]]; then read -r count < "$TEST_COUNTER"; fi\ncount=$((count+1))\nprintf "%s\\n" "$count" > "$TEST_COUNTER"\nif [[ "$count" -eq 1 ]]; then exit "$TEST_FIRST_EXIT"; fi\nexit 0\n',
                encoding="utf-8",
                newline="\n",
            )
            fake.chmod(0o700)
            for first, expected, count in ((75, 0, 2), (2, 2, 1)):
                counter = root / ("count" + str(first))
                result = subprocess.run(
                    [bash, "--noprofile", "--norc", str(script)],
                    env={
                        **os.environ,
                        "PATH": str(root) + os.pathsep + os.environ["PATH"],
                        "TEST_COUNTER": counter.as_posix(),
                        "TEST_FIRST_EXIT": str(first),
                    },
                    capture_output=True,
                    timeout=15,
                )
                self.assertEqual(
                    result.returncode, expected, "RESTART_SCRIPT_EXIT_FAILED"
                )
                self.assertEqual(int(counter.read_text()), count)
                if first == 75:
                    restart = json.loads(result.stdout.decode().strip())
                    self.assertEqual(restart["result"], "PROCESS_RESTARTING")


if __name__ == "__main__":
    unittest.main()
