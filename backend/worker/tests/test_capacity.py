"""Parallel admission, exclusive memory fallback and deadline preservation."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier, Event
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from analysis_worker.capacity import (
    AnalysisCapacity,
    PARALLEL_RSS_BYTES,
    SMALL_FILE_BYTES,
)
from analysis_worker.models import WorkerError
from analysis_worker.process import MESH_ANALYZER, MESH_MAX_RSS_BYTES


def claim(size=1):
    return SimpleNamespace(
        size_bytes=size, attempt=1, request=SimpleNamespace(job_id="job")
    )


class CapacityTests(unittest.TestCase):
    def invoke(self, capacity, item=None, lease=None, deadline=None):
        return capacity(
            MESH_ANALYZER,
            Path("source"),
            item or claim(),
            Path("out"),
            lease or Mock(),
            deadline or time.monotonic() + 10,
        )

    def test_small_jobs_run_together_under_two_gib_limits(self):
        barrier = Barrier(2)

        def execute(*args, memory_limit_bytes):
            self.assertEqual(memory_limit_bytes, PARALLEL_RSS_BYTES)
            barrier.wait(timeout=3)
            return "done"

        capacity = AnalysisCapacity(execute)
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(self.invoke, capacity) for _ in range(2)]
            self.assertEqual([job.result(timeout=5) for job in jobs], ["done", "done"])
        self.assertEqual(capacity.active, 0)

    def test_memory_fallback_waits_for_other_job_then_runs_alone(self):
        barrier = Barrier(2)
        other_started = Event()
        release_other = Event()
        fallback_started = Event()
        capacity = None

        def execute(
            _analyzer,
            _source,
            item,
            _directory,
            _lease,
            _deadline,
            *,
            memory_limit_bytes,
        ):
            if memory_limit_bytes == MESH_MAX_RSS_BYTES:
                self.assertEqual(capacity.active, 1)
                fallback_started.set()
                return "fallback"
            barrier.wait(timeout=3)
            if item.request.job_id == "retry":
                raise WorkerError("ANALYZER_MEMORY_LIMIT")
            other_started.set()
            self.assertTrue(release_other.wait(timeout=3))
            return "other"

        capacity = AnalysisCapacity(execute)
        retry = claim()
        retry.request.job_id = "retry"
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(self.invoke, capacity, retry)
            second = pool.submit(self.invoke, capacity)
            self.assertTrue(other_started.wait(timeout=3))
            self.assertFalse(fallback_started.is_set())
            release_other.set()
            self.assertEqual(first.result(timeout=5), "fallback")
            self.assertEqual(second.result(timeout=5), "other")

    def test_large_job_runs_with_existing_limit(self):
        execute = Mock(return_value="large")
        capacity = AnalysisCapacity(execute)
        self.assertEqual(self.invoke(capacity, claim(SMALL_FILE_BYTES + 1)), "large")
        self.assertEqual(
            execute.call_args.kwargs["memory_limit_bytes"], MESH_MAX_RSS_BYTES
        )

    def test_non_memory_failure_is_not_retried(self):
        execute = Mock(side_effect=WorkerError("STORAGE_UNAVAILABLE"))
        with self.assertRaises(WorkerError):
            self.invoke(AnalysisCapacity(execute))
        self.assertEqual(execute.call_count, 1)

    def test_expired_deadline_never_starts_child(self):
        execute = Mock()
        with self.assertRaises(WorkerError):
            self.invoke(AnalysisCapacity(execute), deadline=time.monotonic() - 1)
        execute.assert_not_called()

    def test_lease_loss_releases_exclusive_waiter(self):
        capacity = AnalysisCapacity()
        lease = Mock()
        lease.check.side_effect = WorkerError("LEASE_LOST")
        with self.assertRaises(WorkerError):
            with capacity.slot(True, lease, time.monotonic() + 1):
                self.fail("lost lease admitted")
        self.assertEqual(capacity.waiting_exclusive, 0)
        self.assertEqual(capacity.active, 0)
