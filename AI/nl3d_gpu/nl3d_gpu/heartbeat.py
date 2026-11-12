"""별도 하트비트 스레드와 요청 송신 시각 기준의 보수적인 자기 기한."""

import threading
import time
from datetime import datetime

from .api import ApiError
from .failures import JobStopped


class Heartbeat:
    def __init__(self, api, claim, sent_at, *, clock=time.monotonic, interval=20):
        self.api, self.claim, self.clock = api, claim, clock
        self.deadline = sent_at + claim["leaseSeconds"]
        self.interval, self.stage = interval, None
        self.reason, self.fatal = None, False
        self.stop = threading.Event()
        self.lock = threading.Lock()
        self.thread = threading.Thread(target=self._loop, daemon=True)

    def __enter__(self):
        self.check()
        self.thread.start()
        return self

    def check(self):
        # 자기 기한이 지나면 이유를 남긴다(받자마자·실행 중 모두). 기한은 다시 늘어나지 않는다.
        if not self.reason and self.clock() >= self.deadline:
            self.reason = "LEASE_EXPIRED"
        if self.reason:
            raise JobStopped()

    def _loop(self):
        while not self.stop.wait(
            min(self.interval, max(0, self.deadline - self.clock()))
        ):
            try:
                self.renew()
            except JobStopped:
                return

    def renew(self):
        with self.lock:
            self.check()
            until = min(self.deadline, self.clock() + 15)
            delay = 2
            while not self.stop.is_set() and self.clock() < until:
                sent = self.clock()
                body = {"attemptId": self.claim["attemptId"]}
                if self.stage:
                    body["stage"] = self.stage
                try:
                    value = self.api.post(
                        self.claim["jobId"] + "/heartbeat",
                        body,
                        timeout=min(5, until - sent),
                    )
                    if (
                        not isinstance(value, dict)
                        or type(value.get("canceled")) is not bool
                        or (
                            not value["canceled"]
                            and not isinstance(value.get("leaseUntil"), str)
                        )
                    ):
                        raise ApiError(502, "INVALID_RESPONSE")
                    if value["canceled"]:
                        self.reason = "CANCELED"
                        raise JobStopped()
                    try:
                        stamp = datetime.fromisoformat(
                            value["leaseUntil"].replace("Z", "+00:00")
                        )
                        if stamp.tzinfo is None:
                            raise ValueError()
                    except (ValueError, OverflowError):
                        raise ApiError(502, "INVALID_RESPONSE") from None
                    # 응답을 받은 시각이 아니라 요청을 보낸 시각을 기준으로 한다.
                    self.deadline = sent + self.claim["leaseSeconds"]
                    self.check()
                    return
                except ApiError as error:
                    if error.status in {401, 403}:
                        self.reason, self.fatal = "CONFIGURATION", True
                        raise JobStopped() from None
                    if error.status in {404, 409} or not error.retryable:
                        self.reason = "ATTEMPT_STALE"
                        raise JobStopped() from None
                    remaining = until - self.clock()
                    if delay > remaining:
                        break
                    if self.stop.wait(min(delay, remaining)):
                        return
                    delay *= 2
            self.check()

    def on_stage(self, stage):
        self.check()
        self.stage = stage
        self.renew()  # 단계 전환은 주기 20초를 기다리지 않고 바로 보고한다.
        self.check()

    def stop_reporting(self):
        self.stop.set()
        self.thread.join(timeout=16)
        if self.thread.is_alive():
            self.reason = "HEARTBEAT_UNCERTAIN"
            raise JobStopped()

    def __exit__(self, *_):
        self.stop_reporting()
