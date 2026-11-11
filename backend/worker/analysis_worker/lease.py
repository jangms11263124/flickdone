"""A monotonic deadline and DB lease apply to download, execution and upload."""

import threading
import time

from .joblog import JobLog, error_fields
from .models import LeaseLost


class Lease:
    def __init__(
        self,
        repository,
        claim,
        *,
        interval=60,
        clock=time.monotonic,
        renew_message=None,
    ):
        self.repository, self.claim = repository, claim
        self.interval, self.clock = interval, clock
        self.renew_message = renew_message
        self.deadline = (
            claim.deadline if claim.deadline is not None else clock() + claim.remaining
        )
        self.stopped = threading.Event()
        self.lost = threading.Event()
        self.thread = threading.Thread(target=self._renew, daemon=True)

    def __enter__(self):
        self.check()
        self.thread.start()
        return self

    def _renew(self):
        while not self.stopped.wait(
            min(self.interval, max(0, self.deadline - self.clock()))
        ):
            try:
                self.check()
                self.repository.heartbeat(self.claim)
                if self.renew_message is not None and not self.stopped.is_set():
                    self.renew_message()
            except Exception as exc:
                # Losing either DB or queue ownership fences the computation.
                self.lost.set()
                JobLog().warning("LEASE_RENEW_FAILED", **error_fields(exc))
                return

    def check(self):
        if self.lost.is_set() or self.clock() >= self.deadline:
            raise LeaseLost()

    def remaining(self):
        """Seconds until this attempt's deadline (never negative)."""
        return max(0.0, self.deadline - self.clock())

    def __exit__(self, *_):
        self.stopped.set()
        self.thread.join(timeout=8)
