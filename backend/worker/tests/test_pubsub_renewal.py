"""ACK rotation and renewal failures without a database or cloud credentials."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
import threading
import unittest
from unittest.mock import Mock, patch

import httpx

from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.pubsub import KakaoSubscription, Message
from nl3d_worker.local import LocalSubscription
from nl3d_worker.service import CpuLease, CpuWorker
from tests.fixtures import claim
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
        repository.claim.return_value = claim()
        worker = CpuWorker(repository, queue, Mock())
        message = Message("old", "")
        with (
            patch("nl3d_worker.service.job_public_id", return_value="mjb_test"),
            patch.object(worker, "execute", return_value=True) as execute,
        ):
            self.assertEqual(worker.handle(message), "COMPLETED")
        execute.assert_called_once_with(repository.claim.return_value, message)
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
