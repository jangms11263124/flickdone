"""Provisional detection settings; no manufacturing policy or absence approval."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

from .inspection_settings import INSPECTOR_VERSION
from .measurement import Limits
from .feature_absence import PROFILE_ID

FEATURE_VERSION = "feature-0.2.1"
FEATURE_METHOD = "convex-cap-prismatic-root-v2-provisional"


@dataclass(frozen=True)
class FeatureSettings:
    max_triangles: int = 20_000
    timeout_seconds: float = 30.0
    max_cap_vertices: int = 256
    coordinate_tolerance_mm: float = 0.00001
    angular_tolerance_radians: float = 0.01
    normal_tolerance: float = 0.0001

    def __post_init__(self):
        for name in ("max_triangles", "max_cap_vertices"):
            if type(getattr(self, name)) is not int or getattr(self, name) <= 0:
                raise ValueError("Feature count limits must be positive integers")
        for name in (
            "timeout_seconds",
            "coordinate_tolerance_mm",
            "angular_tolerance_radians",
            "normal_tolerance",
        ):
            value = getattr(self, name)
            if (
                type(value) not in (int, float)
                or not math.isfinite(value)
                or value <= 0
            ):
                raise ValueError("Feature tolerances must be positive finite numbers")
        if not 6 <= self.max_cap_vertices <= 256 or self.normal_tolerance >= 0.01:
            raise ValueError("Unsupported cap or normal tolerance")
        if self.angular_tolerance_radians >= 0.1:
            raise ValueError("Angular tolerance is too broad")


def feature_settings_hash(settings, limits=Limits()):
    payload = {
        "analyzerVersion": FEATURE_VERSION,
        "method": FEATURE_METHOD,
        "inspectionVersion": INSPECTOR_VERSION,
        "trimeshVersion": "5.2.0",
        "absenceCandidateProfileId": PROFILE_ID,
        "regularMeasurement": "REGULAR_CIRCUMDIAMETER",
        "otherConvexMeasurement": "CONVEX_MIN_CALIPER_WIDTH",
        "settings": asdict(settings),
        "limits": asdict(limits),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
