"""One monotonic deadline; stage targets never extend the enclosing attempt."""

from collections.abc import Callable
from dataclasses import dataclass
import math
import time


class AnalysisDeadlineExceeded(TimeoutError):
    pass


@dataclass(frozen=True)
class AnalysisBudget:
    deadline: float
    clock: Callable[[], float] = time.monotonic

    def __post_init__(self):
        if type(self.deadline) not in (int, float) or not math.isfinite(self.deadline):
            raise ValueError("A finite monotonic deadline is required")

    def remaining(self):
        value = self.deadline - self.clock()
        if value <= 0:
            raise AnalysisDeadlineExceeded("ANALYSIS_DEADLINE_EXCEEDED")
        return value

    def stage_seconds(self, maximum):
        return min(maximum, self.remaining())
