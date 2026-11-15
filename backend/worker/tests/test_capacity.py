"""Admission precedes DB ownership; every retry receives the solo memory limit."""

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


def claim(size=1, attempt=1):
    return SimpleNamespace(
        size_bytes=size, attempt=attempt, request=SimpleNamespace(job_id="job")
    )


def repository_for(item):
    repository = Mock()
    repository.admission.return_value = {
        "size_bytes": item.size_bytes,
        "attempts": item.attempt - 1,
    }
    repository.claim.return_value = item
    return repository


class CapacityTests(unittest.TestCase):
    def invoke(self, capacity, item=None):
        item = item or claim()
        repository = repository_for(item)
        with capacity.admit(item.request, repository, Mock()) as admitted:
            return capacity(
                MESH_ANALYZER,
                Path("source"),
                admitted,
                Path("out"),
                Mock(),
                time.monotonic() + 10,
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

    def test_waiting_does_not_claim_and_renews_queue_visibility(self):
        capacity = AnalysisCapacity()
        item = claim()
        repository = repository_for(item)
        waiting = Event()

        def admit():
            with capacity.admit(item.request, repository, waiting.set) as result:
                self.assertIs(result, item)
                return time.monotonic()

        with ThreadPoolExecutor(max_workers=1) as pool:
            with capacity.slot(True, Mock()):
                future = pool.submit(admit)
                self.assertTrue(waiting.wait(timeout=3))
                repository.claim.assert_not_called()
                self.assertFalse(future.done())
            self.assertGreaterEqual(future.result(timeout=3), 0)
        repository.claim.assert_called_once_with(item.request, first_attempt_only=True)
        self.assertEqual(capacity.active, 0)

    def test_memory_excess_ends_attempt_and_next_attempt_runs_alone(self):
        execute = Mock(side_effect=[WorkerError("ANALYZER_MEMORY_LIMIT"), "retried"])
        capacity = AnalysisCapacity(execute)
        with self.assertRaises(WorkerError) as error:
            self.invoke(capacity)
        self.assertEqual(error.exception.code, "ANALYZER_MEMORY_LIMIT")
        self.assertEqual(execute.call_count, 1)
        self.assertEqual(capacity.active, 0)
        self.assertEqual(self.invoke(capacity, claim(attempt=2)), "retried")
        self.assertEqual(
            [call.kwargs["memory_limit_bytes"] for call in execute.call_args_list],
            [PARALLEL_RSS_BYTES, MESH_MAX_RSS_BYTES],
        )

    def test_large_jobs_and_all_retries_keep_five_gib_limit(self):
        for item in (claim(SMALL_FILE_BYTES + 1), claim(attempt=2), claim(attempt=3)):
            with self.subTest(item=item):
                execute = Mock(return_value="solo")
                capacity = AnalysisCapacity(execute)
                self.assertEqual(self.invoke(capacity, item), "solo")
                self.assertEqual(
                    execute.call_args.kwargs["memory_limit_bytes"], MESH_MAX_RSS_BYTES
                )
                self.assertEqual(capacity.active, 0)

    def test_changed_attempt_rechecks_capacity_before_claim(self):
        item = claim(attempt=2)
        repository = repository_for(item)
        repository.admission.side_effect = [
            {"size_bytes": 1, "attempts": 0},
            {"size_bytes": 1, "attempts": 1},
            {"size_bytes": 1, "attempts": 1},
            {"size_bytes": 1, "attempts": 1},
        ]
        capacity = AnalysisCapacity()
        with capacity.admit(item.request, repository, Mock()) as result:
            self.assertIs(result, item)
            self.assertTrue(capacity.exclusive)
        repository.claim.assert_called_once_with(item.request, first_attempt_only=False)

    def test_atomic_claim_race_reacquires_solo_slot_without_losing_message(self):
        item = claim(attempt=2)
        repository = repository_for(item)
        repository.admission.side_effect = [
            {"size_bytes": 1, "attempts": 0},
            {"size_bytes": 1, "attempts": 0},
            {"size_bytes": 1, "attempts": 1},
            {"size_bytes": 1, "attempts": 1},
            {"size_bytes": 1, "attempts": 1},
        ]
        repository.claim.side_effect = [None, item]
        capacity = AnalysisCapacity()
        with capacity.admit(item.request, repository, Mock()) as result:
            self.assertIs(result, item)
            self.assertTrue(capacity.exclusive)
        self.assertEqual(
            [
                call.kwargs["first_attempt_only"]
                for call in repository.claim.call_args_list
            ],
            [True, False],
        )

    def test_missing_or_unclaimable_job_is_returned_without_execution(self):
        repository = Mock()
        repository.admission.return_value = None
        repository.claim.return_value = None
        capacity = AnalysisCapacity()
        with capacity.admit(Mock(), repository, Mock()) as result:
            self.assertIsNone(result)
        self.assertEqual(capacity.active, 0)

    def test_renew_failure_releases_waiter_without_claiming(self):
        capacity = AnalysisCapacity()
        repository = repository_for(claim(SMALL_FILE_BYTES + 1))
        with self.assertRaises(WorkerError):
            with capacity.admit(
                Mock(), repository, Mock(side_effect=WorkerError("PUBSUB_UNAVAILABLE"))
            ):
                self.fail("admitted with lost queue visibility")
        repository.claim.assert_not_called()
        self.assertEqual(capacity.waiting_exclusive, 0)
        self.assertEqual(capacity.active, 0)

    def test_stop_cancels_wait_without_claiming(self):
        stop = Event()
        stop.set()
        capacity = AnalysisCapacity(stop=stop)
        repository = repository_for(claim())
        with self.assertRaises(WorkerError) as error:
            with capacity.admit(Mock(), repository, Mock()):
                self.fail("admitted while stopping")
        self.assertEqual(error.exception.code, "WORKER_STOPPING")
        repository.claim.assert_not_called()
        self.assertEqual(capacity.active, 0)

    def test_non_mesh_analyzer_is_always_exclusive(self):
        capacity = AnalysisCapacity(analyzer="trusted.module:analyze")
        repository = repository_for(claim())
        with capacity.admit(Mock(), repository, Mock()):
            self.assertTrue(capacity.exclusive)
        repository.claim.assert_called_once()
