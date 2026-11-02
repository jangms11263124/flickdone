"""RSS watchdog must stop the child and must not impersonate a cgroup cap."""

from pathlib import Path
import os
import tempfile
import time
from unittest.mock import Mock, patch
import unittest

from analysis_worker.lease import Lease
from analysis_worker.models import WorkerError
from analysis_worker.process import run_analyzer
from analysis_worker.process_memory import resident_bytes
from tests.fixtures import claim


class ProcessResourceTests(unittest.TestCase):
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

    def test_real_current_process_memory_counter(self):
        self.assertGreater(resident_bytes(os.getpid()), 0)


if __name__ == "__main__":
    unittest.main()
