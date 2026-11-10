"""KakaoCloud Pub/Sub v2 REST Pull/ACK, not Google's SDK protocol."""

import base64
from dataclasses import dataclass
import json
import threading
import time

import httpx

from .config import Settings
from .models import AnalysisRequest, WorkerError


@dataclass(frozen=True)
class Message:
    ack_id: str
    data: str

    def request(self):
        try:
            if not isinstance(self.data, str) or len(self.data) > 16000:
                raise ValueError
            content = base64.b64decode(self.data, validate=True)
            value = json.loads(content)
        except (ValueError, TypeError, RecursionError) as exc:
            raise WorkerError("INVALID_MESSAGE") from exc
        return AnalysisRequest.parse(value)


class KakaoSubscription:
    def __init__(self, settings: Settings, *, transport=None):
        self._ack_lock = threading.Lock()
        self._ack_ids = {}
        # Dev/QA subscriptions have a 600-second ACK deadline.
        self._renew_at = time.monotonic() + 300
        self.url = (
            f"{settings.pubsub_endpoint}/v2/subscriptions/{settings.subscription_id}"
        )
        self.client = httpx.Client(
            timeout=httpx.Timeout(35, connect=5),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
            headers={
                "Credential-ID": settings.credential_id,
                "Credential-Secret": settings.credential_secret,
            },
        )

    def _post(self, operation, body):
        try:
            with self.client.stream(
                "POST", f"{self.url}/{operation}", json=body
            ) as response:
                response.raise_for_status()
                chunks = bytearray()
                for chunk in response.iter_bytes():
                    chunks.extend(chunk)
                    if len(chunks) > 1024 * 1024:
                        raise WorkerError("PUBSUB_RESPONSE_TOO_LARGE")
                return json.loads(chunks)
        except (httpx.HTTPError, ValueError) as exc:
            raise WorkerError("PUBSUB_UNAVAILABLE") from exc

    def pull(self):
        # Each worker handles one message at a time; discard a previous failed ACK mapping.
        with self._ack_lock:
            self._ack_ids.clear()
        result = self._post("pull", {"maxMessages": 1, "waitTime": "20s"})
        if not isinstance(result, dict) or not isinstance(
            result.get("receivedMessages", []), list
        ):
            raise WorkerError("INVALID_PUBSUB_RESPONSE")
        messages = []
        for row in result.get("receivedMessages", []):
            if (
                not isinstance(row, dict)
                or not isinstance(row.get("ackId"), str)
                or not row["ackId"]
            ):
                raise WorkerError("INVALID_PUBSUB_RESPONSE")
            value = row.get("message")
            messages.append(
                Message(
                    row["ackId"], value.get("data") if isinstance(value, dict) else None
                )
            )
        return messages

    def ack(self, message: Message):
        with self._ack_lock:
            ack_id = self._ack_ids.get(message.ack_id, message.ack_id)
            result = self._post("acknowledge", {"ackIds": [ack_id]})
            if not isinstance(result, dict) or result.get("failure"):
                raise WorkerError("PUBSUB_ACK_FAILED")
            self._ack_ids.pop(message.ack_id, None)

    def renew(self, message: Message):
        with self._ack_lock:
            if time.monotonic() < self._renew_at:
                return
            ack_id = self._ack_ids.get(message.ack_id, message.ack_id)
            result = self._post(
                "modifyAckDeadline",
                {
                    "ackIds": [ack_id],
                    "ackAction": "extend",
                },
            )
            if not isinstance(result, dict) or result.get("failure"):
                raise WorkerError("PUBSUB_ACK_RENEW_FAILED")
            success = result.get("success")
            if (
                not isinstance(success, list)
                or len(success) != 1
                or not isinstance(success[0], dict)
                or success[0].get("ackId") != ack_id
                or not isinstance(success[0].get("reissuedAckId"), str)
                or not success[0]["reissuedAckId"]
            ):
                raise WorkerError("PUBSUB_ACK_RENEW_FAILED")
            self._ack_ids[message.ack_id] = success[0]["reissuedAckId"]
            self._renew_at = time.monotonic() + 300

    def close(self):
        self.client.close()
