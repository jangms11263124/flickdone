"""ACK rotation and renewal failures without a database or cloud credentials."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
import threading
import unittest
from unittest.mock import ANY, Mock, patch

import httpx

from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.pubsub import KakaoSubscription, Message
from nl3d_worker.local import LocalSubscription
from nl3d_worker.models import Claim as CpuClaim
from nl3d_worker.service import CpuLease, CpuWorker
from tests.fixtures import FakeQueue, claim
from tests import test_contracts


class RenewalTests(unittest.TestCase):
    def queue(self, respond):
        queue = KakaoSubscription(
            test_contracts.TransportTests().settings(),
            transport=httpx.MockTransport(respond),
        )
        self.addCleanup(queue.close)
        return queue

    def test_renewal_is_throttled_and_final_ack_uses_rotated_id(self):
        requests = []

        def respond(request):
            requests.append((request.url.path, json.loads(request.content)))
            return httpx.Response(
                200,
                json={
                    "success": [{"ackId": "old", "reissuedAckId": "new"}],
                    "failure": [],
                }
                if request.url.path.endswith("modifyAckDeadline")
                else {},
            )

        with patch("analysis_worker.pubsub.time.monotonic", return_value=0) as clock:
            queue = self.queue(respond)
            message = Message("old", "")
            clock.return_value = 299
            queue.renew(message)
            self.assertEqual(requests, [])
            clock.return_value = 300
            queue.renew(message)
            queue.renew(message)
            queue.ack(message)
        self.assertEqual(requests[0][1], {"ackIds": ["old"], "ackAction": "extend"})
        self.assertEqual(len(requests), 2)
        self.assertEqual(requests[1][1], {"ackIds": ["new"]})

    def test_transient_failure_retries_at_next_heartbeat_and_rotates_id(self):
        responses = iter([503, 200])

        def respond(request):
            return httpx.Response(
                next(responses),
                json={"success": [{"ackId": "old", "reissuedAckId": "new"}]},
            )

        with patch("analysis_worker.pubsub.time.monotonic", return_value=0) as clock:
            queue = self.queue(respond)
            message = Message("old", "")
            clock.return_value = 300
            with self.assertLogs(level="WARNING") as logs:
                queue.renew(message)
            self.assertIn("PUBSUB_ACK_RENEW_RETRY", logs.output[0])
            self.assertEqual(queue._ack_ids, {})
            clock.return_value = 320
            queue.renew(message)
            self.assertEqual(queue._ack_ids["old"], "new")
            self.assertEqual(queue._renew_deadline, 860)

    def test_transient_failure_keeps_db_heartbeat_running(self):
        attempts = []
        renewed = threading.Event()

        def respond(request):
            attempts.append(request)
            if len(attempts) == 1:
                return httpx.Response(503)
            renewed.set()
            return httpx.Response(
                200, json={"success": [{"ackId": "old", "reissuedAckId": "new"}]}
            )

        repository = Mock()
        with patch("analysis_worker.pubsub.time.monotonic", return_value=0) as clock:
            queue = self.queue(respond)
            clock.return_value = 300
            with self.assertLogs(level="WARNING"):
                with CpuLease(
                    repository,
                    claim(),
                    interval=0.01,
                    renew_message=lambda: queue.renew(Message("old", "")),
                ) as lease:
                    self.assertTrue(renewed.wait(1))
                    self.assertFalse(lease.lost.is_set())
            self.assertGreaterEqual(repository.heartbeat.call_count, 2)

    def test_transport_failure_expires_at_safety_boundary(self):
        def respond(request):
            raise httpx.ReadTimeout("private transport detail", request=request)

        with patch("analysis_worker.pubsub.time.monotonic", return_value=0) as clock:
            queue = self.queue(respond)
            clock.return_value = 520
            with self.assertLogs(level="WARNING"):
                queue.renew(Message("old", ""))
            clock.return_value = 540
            with self.assertLogs(level="WARNING") as logs:
                with self.assertRaisesRegex(WorkerError, "PUBSUB_ACK_RENEW_EXPIRED"):
                    queue.renew(Message("old", ""))
            self.assertIn("PUBSUB_ACK_RENEW_EXPIRED", logs.output[0])
            self.assertNotIn("private transport detail", str(logs.output))

    def test_permanent_http_failure_does_not_retry(self):
        queue = self.queue(lambda _: httpx.Response(403))
        queue._renew_at = 0
        with self.assertLogs(level="WARNING"):
            with self.assertRaisesRegex(WorkerError, "PUBSUB_UNAVAILABLE"):
                queue.renew(Message("old", ""))

    def test_pull_resets_budget_after_queue_is_idle(self):
        with patch("analysis_worker.pubsub.time.monotonic", return_value=0) as clock:
            queue = self.queue(
                lambda _: httpx.Response(200, json={"receivedMessages": []})
            )
            clock.return_value = 10000
            queue.pull()
            self.assertEqual(queue._renew_at, 10300)
            self.assertEqual(queue._renew_deadline, 10540)

    def test_fake_queue_handles_cpu_heartbeat(self):
        queue = FakeQueue()
        message = Message("test", "")
        renewed = threading.Event()

        def renew():
            queue.renew(message)
            renewed.set()

        with CpuLease(Mock(), claim(), interval=0.01, renew_message=renew) as lease:
            self.assertTrue(renewed.wait(1))
            self.assertFalse(lease.lost.is_set())
        self.assertIn("test", queue.renewals)

    def test_failed_or_malformed_renewal_keeps_old_id(self):
        for body in (
            {},
            {"failure": [{}]},
            {"success": []},
            {"success": [{"ackId": "other", "reissuedAckId": "new"}]},
            {"success": [{"ackId": "old", "reissuedAckId": ""}]},
        ):
            with self.subTest(body=body):
                queue = self.queue(lambda _: httpx.Response(200, json=body))
                queue._renew_at = 0
                message = Message("old", "")
                with self.assertRaisesRegex(WorkerError, "PUBSUB_ACK_RENEW_FAILED"):
                    queue.renew(message)
                self.assertEqual(message.ack_id, "old")

    def test_ack_waits_for_inflight_rotation(self):
        entered, release = threading.Event(), threading.Event()
        acknowledgments = []

        def respond(request):
            if request.url.path.endswith("modifyAckDeadline"):
                entered.set()
                if not release.wait(2):
                    raise RuntimeError("test synchronization timeout")
                return httpx.Response(
                    200, json={"success": [{"ackId": "old", "reissuedAckId": "new"}]}
                )
            acknowledgments.append(json.loads(request.content))
            return httpx.Response(200, json={})

        queue = self.queue(respond)
        queue._renew_at = 0
        message = Message("old", "")
        with ThreadPoolExecutor(max_workers=2) as pool:
            renew = pool.submit(queue.renew, message)
            try:
                self.assertTrue(entered.wait(1))
                ack = pool.submit(queue.ack, message)
            finally:
                release.set()
            renew.result(timeout=2)
            ack.result(timeout=2)
        self.assertEqual(acknowledgments, [{"ackIds": ["new"]}])

    def test_renewal_failure_fences_cpu_lease(self):
        renew = Mock(side_effect=WorkerError("PUBSUB_ACK_RENEW_FAILED"))
        with CpuLease(Mock(), claim(), interval=0.01, renew_message=renew) as lease:
            self.assertTrue(lease.lost.wait(1))
            with self.assertRaises(LeaseLost):
                lease.check()
        self.assertFalse(lease.thread.is_alive())

    def test_cpu_processing_wires_renewal_and_preserves_completion_before_ack(self):
        repository, queue = Mock(), Mock()
        repository.claim.return_value = CpuClaim({"attempts": 1}, "attempt", 600, 1000)
        worker = CpuWorker(repository, queue, Mock())
        message = Message("old", "")
        with (
            patch("nl3d_worker.service.job_public_id", return_value="mjb_test"),
            patch.object(worker, "execute", return_value={"warnings": []}) as execute,
        ):
            self.assertEqual(worker.handle(message), "COMPLETED")
        execute.assert_called_once_with(repository.claim.return_value, message, ANY)
        queue.ack.assert_called_once_with(message)

    def test_cpu_execution_supplies_queue_renewal_to_lease(self):
        repository, queue, storage = Mock(), Mock(), Mock()
        worker = CpuWorker(
            repository,
            queue,
            storage,
            runner=Mock(return_value={"stage": {"result": {}}}),
        )
        message = Message("old", "")
        with (
            patch("nl3d_worker.service.CpuLease") as lease,
            patch(
                "nl3d_worker.service.prepare",
                return_value=("key", 1, "stl", Mock(), None),
            ),
            patch("nl3d_worker.service.upload_result", return_value={}),
        ):
            worker.execute(replace(claim(), deadline=1000), message)
            lease.call_args.kwargs["renew_message"]()
        queue.renew.assert_called_once_with(message)

    def test_active_job_does_not_ack_after_renewal_loss(self):
        repository, queue = Mock(), Mock()
        repository.fenced_out.return_value = False
        worker = CpuWorker(repository, queue, Mock())
        with (
            patch("nl3d_worker.service.job_public_id", return_value="mjb_test"),
            patch.object(worker, "execute", side_effect=LeaseLost()),
            self.assertRaises(LeaseLost),
        ):
            worker.handle(Message("old", ""))
        queue.ack.assert_not_called()

    def test_local_mode_renewal_has_no_effect(self):
        repository = Mock()
        message = Message("local", "")
        LocalSubscription(repository).renew(message)
        self.assertEqual(message.ack_id, "local")
        self.assertEqual(repository.mock_calls, [])


if __name__ == "__main__":
    unittest.main()
