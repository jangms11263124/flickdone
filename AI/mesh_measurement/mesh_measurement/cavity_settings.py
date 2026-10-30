"""Versioned topology/containment settings, not drainage manufacturing rules."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

from .inspection_settings import INSPECTOR_VERSION
from .measurement import Limits

CAVITY_VERSION = "cavity-0.1.0"
CAVITY_METHOD = "closed-shell-winding-nesting-v1-provisional"


@dataclass(frozen=True)
class CavitySettings:
    max_triangles: int = 20_000
    max_shells: int = 64
    timeout_seconds: float = 30.0
    clearance_mm: float = 0.00001
    winding_tolerance: float = 0.00001
    triangle_batch_size: int = 4096

    def __post_init__(self):
        for name in ("max_triangles", "max_shells", "triangle_batch_size"):
            if type(getattr(self, name)) is not int or getattr(self, name) <= 0:
                raise ValueError("Cavity count limits must be positive integers")
        if self.max_shells > 64 or self.triangle_batch_size > 4096:
            raise ValueError("Cavity working-set limits exceeded")
        for name in ("timeout_seconds", "clearance_mm", "winding_tolerance"):
            value = getattr(self, name)
            if (
                type(value) not in (int, float)
                or not math.isfinite(value)
                or value <= 0
            ):
                raise ValueError("Cavity tolerances must be positive finite numbers")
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
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
