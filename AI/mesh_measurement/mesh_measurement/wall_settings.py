"""108 numerical/sampling settings; never material or manufacturing thresholds."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

from .measurement import MAX_BINARY_TRIANGLES

WALL_VERSION = "wall-0.4.5"
LOCAL_WALL_RESOURCE_TIMEOUT_SECONDS = 120.0
WALL_METHOD = "area-stratified-inward-normal-ray-f64-refinement-v1"
LOCAL_WALL_METHOD = "all-faces-seven-opposing-refined-targets-provisional-v2"
LOCAL_PROBE_WEIGHTS = (
    (1 / 3, 1 / 3, 1 / 3),
    (2 / 3, 1 / 6, 1 / 6),
    (1 / 6, 2 / 3, 1 / 6),
    (1 / 6, 1 / 6, 2 / 3),
    (0.9, 0.05, 0.05),
    (0.05, 0.9, 0.05),
    (0.05, 0.05, 0.9),
)


class WallMeasurementError(ValueError):
    """A stable local code, never a library exception message."""


@dataclass(frozen=True)
class WallSettings:
    sample_count: int = 4096
    seed: int = 0
    max_numeric_error_mm: float = 0.001
    # Same as the common parser limit (100 MiB binary STL, 2,097,150 faces) like the
    # cavity and feature checks (S15P31D110-261). The 120-second cooperative deadline
    # and the worker memory cap protect large files; a timeout returns
    # FAILED (LOCAL_WALL_TIME_LIMIT) with no measured value and goes to operator review.
    local_max_faces: int = MAX_BINARY_TRIANGLES
    # Provisional resource protection, independent of the upload-to-quote target.
    # Keep the existing allowed maximum; worker remaining time still takes priority.
    local_timeout_seconds: float = LOCAL_WALL_RESOURCE_TIMEOUT_SECONDS
    local_normal_dot_max: float = -0.5
    local_batch_faces: int = 2048
    report_resolution_mm: float = 0.001

    def __post_init__(self):
        if (
            type(self.local_normal_dot_max) not in (int, float)
            or not math.isfinite(self.local_normal_dot_max)
            or not -1 <= self.local_normal_dot_max < 0
        ):
            raise ValueError("Local normal cutoff must be finite in [-1,0)")
        if type(self.sample_count) is not int or not 1024 <= self.sample_count <= 32768:
            raise ValueError("Wall sample count must be an integer in [1024,32768]")
        if type(self.seed) is not int or not 0 <= self.seed < 2**32:
            raise ValueError("Wall seed must be a uint32 integer")
        if (
            type(self.local_max_faces) is not int
            or not 1 <= self.local_max_faces <= MAX_BINARY_TRIANGLES
        ):
            raise ValueError("Local face limit must be in [1,2097150]")
        if (
            type(self.local_batch_faces) is not int
            or not 1 <= self.local_batch_faces <= 4096
        ):
            raise ValueError("Local batch size must be an integer in [1,4096]")
        if (
            type(self.local_timeout_seconds) not in (int, float)
            or not math.isfinite(self.local_timeout_seconds)
            or not 0 < self.local_timeout_seconds <= LOCAL_WALL_RESOURCE_TIMEOUT_SECONDS
        ):
            raise ValueError("Local probe timeout must be in (0,120] seconds")
        if (
            type(self.max_numeric_error_mm) not in (int, float)
            or not math.isfinite(self.max_numeric_error_mm)
            or not 0 < self.max_numeric_error_mm <= 0.01
        ):
            raise ValueError("Numeric error limit must be in (0,0.01] mm")
        if self.report_resolution_mm != 0.001:
            raise ValueError(
                "Report resolution is fixed at 0.001 mm (P2 boundary policy)"
            )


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
        "localWallMethod": LOCAL_WALL_METHOD,
        "localProbeWeights": LOCAL_PROBE_WEIGHTS,
        "localGlobalCoverageVerified": False,
    }
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, allow_nan=False).encode()
    ).hexdigest()
