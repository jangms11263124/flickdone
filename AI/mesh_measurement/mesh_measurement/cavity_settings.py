"""Versioned topology/containment settings, not drainage manufacturing rules."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

from .inspection_settings import INSPECTOR_VERSION
from .measurement import MAX_BINARY_TRIANGLES, Limits

CAVITY_VERSION = "cavity-0.1.3"
CAVITY_METHOD = "closed-shell-winding-nesting-v1-provisional"
CAVITY_BUDGET_POLICY = "fixed-stage-soft-limit-v2-provisional"
MAX_CAVITY_TIMEOUT_SECONDS = 300.0


@dataclass(frozen=True)
class CavitySettings:
    # No cavity-only face cap: the common parser limit (100 MiB binary STL) applies,
    # bounded by the soft deadline and the batch/shell working-set caps below
    # (S15P31D110-214). Smaller values remain available for tests.
    max_triangles: int = MAX_BINARY_TRIANGLES
    max_shells: int = 64
    # Resource protection only; the end-to-end 30-second target is not a cutoff.
    # 기본값은 60초(2026-11-17 Thingi10K 91개 실측: 최대 3.5초). 허용 최대는 300초 그대로이고,
    # 넘으면 미측정(CAVITY_TIMEOUT)으로 가격은 내고 운영자 확인으로 간다 (S15P31D110-436)
    timeout_seconds: float = 60.0
    clearance_mm: float = 0.00001
    winding_tolerance: float = 0.00001
    triangle_batch_size: int = 4096

    def __post_init__(self):
        for name in ("max_triangles", "max_shells", "triangle_batch_size"):
            if type(getattr(self, name)) is not int or getattr(self, name) <= 0:
                raise ValueError("Cavity count limits must be positive integers")
        if (
            self.max_triangles > MAX_BINARY_TRIANGLES
            or self.max_shells > 64
            or self.triangle_batch_size > 4096
        ):
            raise ValueError("Cavity working-set limits exceeded")
        for name in (
            "timeout_seconds",
            "clearance_mm",
            "winding_tolerance",
        ):
            value = getattr(self, name)
            if (
                type(value) not in (int, float)
                or not math.isfinite(value)
                or value <= 0
            ):
                raise ValueError("Cavity tolerances must be positive finite numbers")
        if self.timeout_seconds > MAX_CAVITY_TIMEOUT_SECONDS:
            raise ValueError(
                "Cavity time budgets must fit within the bounded stage budget"
            )
        if self.winding_tolerance >= 0.01:
            raise ValueError("Winding tolerance is too broad")


def cavity_settings_hash(settings, limits=Limits()):
    payload = {
        "version": CAVITY_VERSION,
        "method": CAVITY_METHOD,
        "inspectionVersion": INSPECTOR_VERSION,
        "settings": asdict(settings),
        "limits": asdict(limits),
        "probeSelection": "unique-six-axis-extremes",
        "budgetPolicy": CAVITY_BUDGET_POLICY,
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
