"""RSS watchdog must stop the child and must not impersonate a cgroup cap."""

from pathlib import Path
import json
import os
import tempfile
import time
from unittest.mock import Mock, patch
import unittest

from analysis_worker.lease import Lease
from analysis_worker.models import WorkerError
from analysis_worker.process import MESH_ANALYZER, run_analyzer
from analysis_worker.process_memory import resident_bytes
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

    def test_real_current_process_memory_counter(self):
        self.assertGreater(resident_bytes(os.getpid()), 0)


if __name__ == "__main__":
    unittest.main()
