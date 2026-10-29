"""108 numerical/sampling settings; never material or manufacturing thresholds."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

WALL_VERSION = "wall-0.1.0"
WALL_METHOD = "area-stratified-inward-normal-ray-f64-refinement-v1"


class WallMeasurementError(ValueError):
    """A stable local code, never a library exception message."""


@dataclass(frozen=True)
class WallSettings:
    sample_count: int = 4096
    seed: int = 0
    max_numeric_error_mm: float = 0.001

    def __post_init__(self):
        if type(self.sample_count) is not int or not 1024 <= self.sample_count <= 32768:
            raise ValueError("Wall sample count must be an integer in [1024,32768]")
        if type(self.seed) is not int or not 0 <= self.seed < 2**32:
            raise ValueError("Wall seed must be a uint32 integer")
        if (
            type(self.max_numeric_error_mm) not in (int, float)
            or not math.isfinite(self.max_numeric_error_mm)
            or not 0 < self.max_numeric_error_mm <= 0.01
        ):
            raise ValueError("Numeric error limit must be in (0,0.01] mm")


def wall_settings_hash(inspection_hash, settings):
    value = {
        "analyzerVersion": WALL_VERSION,
        "inspectionSettingsHash": inspection_hash,
        "wallSettings": asdict(settings),
        "method": WALL_METHOD,
        "percentile": 1,
        "quantileInterpolation": "linear",
        "requiredRayCoverage": 1.0,
        "precisionGuard": "centered-scaled-f32-16eps-f64-hit-refinement-v1",
    }
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, allow_nan=False).encode()
    ).hexdigest()
