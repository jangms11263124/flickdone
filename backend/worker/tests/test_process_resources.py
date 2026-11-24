"""RSS watchdog must stop the child and must not impersonate a cgroup cap."""

from pathlib import Path
import json
import os
import tempfile
import time
from unittest.mock import Mock, patch
import unittest

from analysis_worker.lease import Lease
from analysis_worker.models import ParseFailure, WorkerError
from analysis_worker.process import (
    MAX_RESULT_BYTES,
    MESH_ANALYZER,
    MODEL_TOO_COMPLEX,
    ProgressReader,
    run_analyzer,
)
from analysis_worker.process_memory import oom_kill_count, resident_bytes
from tests.fixtures import claim, measurement


class ProcessResourceTests(unittest.TestCase):
    def test_mesh_analyzer_is_never_started_without_a_deadline(self):
        # 112 splits its stage deadlines inside the parent budget (S15P31D110-221)
        c = claim(remaining=5)
        with Lease(Mock(), c) as lease, self.assertRaises(ValueError):
            run_analyzer(MESH_ANALYZER, Path("unused.stl"), c, Path("."), lease)

    def invoke(self, measurement):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            source.write_bytes(b"input")
            c = claim(remaining=5)
            with (
                Lease(Mock(), c) as lease,
                patch(
                    "analysis_worker.process.resident_bytes", side_effect=measurement
                ),
            ):
                return run_analyzer(
                    "tests.fixtures:slow_analyze",
                    source,
                    c,
                    directory,
                    lease,
                    memory_limit_bytes=1024,
                )

    def test_memory_excess_kills_child_before_slow_work_completes(self):
        started = time.monotonic()
        with self.assertRaises(WorkerError) as error:
            self.invoke(lambda _: 2048)
        self.assertEqual(error.exception.code, "ANALYZER_MEMORY_LIMIT")
        self.assertLess(time.monotonic() - started, 4)

    def test_missing_memory_counter_fails_closed(self):
        def unavailable(_):
            raise OSError("private text must not leak")

        with self.assertRaises(WorkerError) as error:
            self.invoke(unavailable)
        self.assertEqual(error.exception.code, "ANALYZER_RESOURCE_CHECK_FAILED")

    def test_counter_disappearing_during_exit_does_not_reject_valid_result(self):
        class ExitingProcess:
            pid = 123
            returncode = None

            def __init__(self, command, **kwargs):
                Path(command[-1]).write_text(
                    json.dumps(measurement()), encoding="utf-8"
                )

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def poll(self):
                return self.returncode

            def wait(self, timeout):
                self.returncode = 0
                return 0

            def kill(self):
                raise AssertionError("The exited child must not be killed")

        with patch("analysis_worker.process.subprocess.Popen", ExitingProcess):
            result = self.invoke(OSError("VmRSS removed during exit"))
        self.assertEqual(result["triangleCount"], 12)

    def run_with_result(self, text, *, returncode=0, **options):
        """자식이 result.json에 text를 쓰고 끝난 것처럼 부모 판정만 실행한다."""

        class FinishedProcess:
            pid = 123

            def __init__(self, command, **kwargs):
                self.returncode = returncode
                if text is not None:
                    Path(command[-1]).write_text(text, encoding="utf-8")

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def poll(self):
                return self.returncode

            def wait(self, timeout):
                return self.returncode

            def kill(self):
                raise AssertionError("The exited child must not be killed")

        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            c = claim(remaining=5)
            with (
                Lease(Mock(), c) as lease,
                patch("analysis_worker.process.subprocess.Popen", FinishedProcess),
            ):
                return run_analyzer(
                    "tests.fixtures:analyze",
                    directory / "source.stl",
                    c,
                    directory,
                    lease,
                    **options,
                )

    def test_result_file_decides_outcome(self):
        complex_error = json.dumps(
            {
                "error": "EXECUTION_FAILED",
                "detail": {"code": "ANALYSIS_DIAGNOSTICS_INCOMPLETE"},
            }
        )
        other_error = json.dumps(
            {"error": "EXECUTION_FAILED", "detail": {"exception": "KeyError"}}
        )
        for text, options, expected in (
            (None, {}, "ANALYZER_PROCESS_FAILED"),
            ("{}", {"returncode": 1}, "ANALYZER_PROCESS_FAILED"),
            ("x" * (MAX_RESULT_BYTES + 1), {}, "ANALYZER_PROCESS_FAILED"),
            ("{not json", {}, "INVALID_ANALYZER_RESULT"),
            ("[1]", {}, "INVALID_ANALYZER_RESULT"),
            ('{"error": "PARSE_ERROR"}', {}, "ANALYZER_PARSE_ERROR"),
            ('{"error": "TIME_EXHAUSTED"}', {}, "ANALYSIS_TIME_EXHAUSTED"),
            (complex_error, {"complex_failures": True}, MODEL_TOO_COMPLEX),
            (complex_error, {}, "ANALYZER_EXECUTION_FAILED"),
            (other_error, {"complex_failures": True}, "ANALYZER_EXECUTION_FAILED"),
            ('{"analyzerVersion": "other"}', {}, "ANALYZER_VERSION_MISMATCH"),
            ("{}", {"kill_after": 0}, "ANALYSIS_TIME_EXHAUSTED"),
            ("{}", {"kill_after": 0, "complex_failures": True}, MODEL_TOO_COMPLEX),
        ):
            with self.subTest(text=text[:40] if text else text, options=options):
                with self.assertRaises(WorkerError) as error:
                    self.run_with_result(text, **options)
                self.assertEqual(error.exception.code, expected)
                if expected == "ANALYZER_PARSE_ERROR":
                    self.assertIsInstance(error.exception, ParseFailure)
        with self.assertRaises(WorkerError) as error:
            self.run_with_result(complex_error, complex_failures=True)
        self.assertEqual(
            error.exception.detail,
            {"stage": None, "code": "ANALYSIS_DIAGNOSTICS_INCOMPLETE"},
        )
        result = self.run_with_result(json.dumps(measurement()))
        self.assertEqual(result["triangleCount"], 12)

    def test_progress_names_accept_ascii_only(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "progress.jsonl"
            events = [
                {"stage": "p01", "state": "STARTED"},
                {"stage": "p01é", "state": "MEASURED"},
                {"stage": "p01", "state": "MEASURED한"},
                {"stage": "단계", "state": "MEASURED"},
                {"stage": "p٣", "state": "MEASURED"},  # 아랍 숫자 3
                {"stage": "p01", "state": "NOT_RUN", "reason": "TIME_LIMIT"},
                {"stage": "p01", "state": "NOT_RUN", "reason": "TIME_LIMITé"},
                {"stage": "p" + "1" * 31, "state": "OK"},
                {"stage": "p" + "1" * 32, "state": "OK"},
            ]
            path.write_text(
                "".join(json.dumps(e, ensure_ascii=False) + "\n" for e in events),
                encoding="utf-8",
            )
            log = Mock()
            reader = ProgressReader(path, log)
            reader.poll()
        self.assertEqual(
            [c.kwargs for c in log.info.call_args_list],
            [
                {"stage": "p01", "state": "STARTED"},
                {"stage": "p01", "state": "NOT_RUN", "reason": "TIME_LIMIT"},
                {"stage": "p01", "state": "NOT_RUN"},
                {"stage": "p" + "1" * 31, "state": "OK"},
            ],
        )

    def test_real_current_process_memory_counter(self):
        self.assertGreater(resident_bytes(os.getpid()), 0)

    def test_only_sigkill_with_cgroup_oom_evidence_is_memory_failure(self):
        for code, counts, expected in (
            (-9, [2, 3], "ANALYZER_MEMORY_LIMIT"),
            (-9, [2, 2], "ANALYZER_PROCESS_FAILED"),
            (-9, [None], "ANALYZER_PROCESS_FAILED"),
            (-9, [2, None], "ANALYZER_PROCESS_FAILED"),
            (-15, [2], "ANALYZER_PROCESS_FAILED"),
        ):
            with self.subTest(code=code, counts=counts):
                process = Mock(returncode=code)
                process.poll.return_value = code
                process.__enter__ = Mock(return_value=process)
                process.__exit__ = Mock(return_value=False)
                with (
                    patch(
                        "analysis_worker.process.subprocess.Popen", return_value=process
                    ),
                    patch("analysis_worker.process.oom_kill_count", side_effect=counts),
                    self.assertRaises(WorkerError) as error,
                ):
                    self.invoke(lambda _: 0)
                self.assertEqual(error.exception.code, expected)

    def test_cgroup_oom_counter_handles_unavailable_or_malformed_data(self):
        for value, expected in (
            ("low 0\nhigh 0\noom 2\noom_kill 1\n", 1),
            ("oom_kill invalid\n", None),
            ("oom 2\n", None),
        ):
            with (
                self.subTest(value=value),
                patch(
                    "analysis_worker.process_memory.Path.read_text", return_value=value
                ),
            ):
                self.assertEqual(oom_kill_count(), expected)
        with patch(
            "analysis_worker.process_memory.Path.read_text", side_effect=OSError
        ):
            self.assertIsNone(oom_kill_count())


if __name__ == "__main__":
    unittest.main()
