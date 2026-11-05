"""Provisional detection settings; no manufacturing policy or absence approval."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

import trimesh

from .inspection_settings import INSPECTOR_VERSION
from .measurement import MAX_BINARY_TRIANGLES, Limits
from .feature_absence import PROFILE_ID

FEATURE_VERSION = "feature-0.2.4"
FEATURE_METHOD = "convex-cap-caliper-prismatic-root-v3-provisional"


@dataclass(frozen=True)
class FeatureSettings:
    # No feature-only face cap: the common parser limit (100 MiB binary STL, about two
    # million faces) applies, like cavity. The 30-second soft deadline protects large
    # files: a timeout is NOT_RUN, judged as MIN_FEATURE WARN by BE (S15P31D110-240).
    max_triangles: int = MAX_BINARY_TRIANGLES
    timeout_seconds: float = 30.0
    max_cap_vertices: int = 256
    coordinate_tolerance_mm: float = 0.00001
    angular_tolerance_radians: float = 0.01
    normal_tolerance: float = 0.0001

    def __post_init__(self):
        for name in ("max_triangles", "max_cap_vertices"):
            if type(getattr(self, name)) is not int or getattr(self, name) <= 0:
                raise ValueError("Feature count limits must be positive integers")
        if self.max_triangles > MAX_BINARY_TRIANGLES:
            raise ValueError("Feature face cap exceeds the common parser limit")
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
        "trimeshVersion": trimesh.__version__,
        "absenceCandidateProfileId": PROFILE_ID,
        "measurementDefinition": "CONVEX_MIN_CALIPER_WIDTH",
        "settings": asdict(settings),
        "limits": asdict(limits),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
