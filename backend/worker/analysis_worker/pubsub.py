"""KakaoCloud Pub/Sub v2 REST Pull/ACK, not Google's SDK protocol."""

import base64
from dataclasses import dataclass
import json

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
        result = self._post("acknowledge", {"ackIds": [message.ack_id]})
        if not isinstance(result, dict) or result.get("failure"):
            raise WorkerError("PUBSUB_ACK_FAILED")

    def close(self):
        self.client.close()
