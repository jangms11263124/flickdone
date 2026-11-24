"""108 numerical/sampling settings; never material or manufacturing thresholds."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

from .measurement import MAX_BINARY_TRIANGLES

# 핀/벽 가르기 방법 이름(분석 결과 pinSplit.method와 설정 해시에 남는다)
PIN_SPLIT_METHODS = {
    "chord": "cross-section-chord-pin-split-v1",  # 265
    "skeleton": "medial-skeleton-pin-split-v1",  # 휘어진 핀(D)
    "skeleton-assist": "chord-then-medial-skeleton-pin-split-v1",
}
PIN_SPLIT_METHOD = PIN_SPLIT_METHODS["skeleton"]  # 기본값

WALL_VERSION = "wall-0.5.4"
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
    # 기본값은 60초(2026-11-17 Thingi10K 91개 실측: 최대 36초·p99 21초, 1회 시도로 바꾸며 1분 안으로).
    # 명시 설정의 허용 최대는 그대로 120초이고, 워커의 남은 시간이 먼저다
    local_timeout_seconds: float = 60.0
    local_normal_dot_max: float = -0.5
    local_batch_faces: int = 2048
    report_resolution_mm: float = 0.001
    # S15P31D110-265: thin pins leave the wall verdict inputs and are judged as fine
    # features. Only probes below the cutoff (current material minimum wall, 0.6 mm)
    # can change a verdict, so only they are classified; above it a pin is judged
    # as a wall exactly as before.
    pin_split: bool = True
    pin_candidate_max_mm: float = 0.6
    pin_width_ratio: float = 1.5
    pin_directions: int = 8
    pin_candidate_limit: int = 1_000_000
    # 핀/벽 가르기 방법. skeleton(기본) = 얇은 영역 중심선(휘어진 핀, wall-0.5.3부터),
    # chord = 265 단면 현(wall-0.5.2까지의 기본), skeleton-assist = chord가 핀이 아니라고
    # 한 면만 중심선으로 다시 봄(chord의 휘어진 막대 느슨함을 그대로 가짐, 비교용)
    pin_split_mode: str = "skeleton"

    def __post_init__(self):
        # 검사 순서가 먼저 나는 오류 문구를 정하므로 순서를 바꾸지 않는다.
        _require(
            _is_finite_number(self.local_normal_dot_max)
            and -1 <= self.local_normal_dot_max < 0,
            "Local normal cutoff must be finite in [-1,0)",
        )
        _require(
            _is_int(self.sample_count) and 1024 <= self.sample_count <= 32768,
            "Wall sample count must be an integer in [1024,32768]",
        )
        _require(
            _is_int(self.seed) and 0 <= self.seed < 2**32,
            "Wall seed must be a uint32 integer",
        )
        _require(
            _is_int(self.local_max_faces)
            and 1 <= self.local_max_faces <= MAX_BINARY_TRIANGLES,
            "Local face limit must be in [1,2097150]",
        )
        _require(
            _is_int(self.local_batch_faces) and 1 <= self.local_batch_faces <= 4096,
            "Local batch size must be an integer in [1,4096]",
        )
        _require(
            _is_finite_number(self.local_timeout_seconds)
            and 0 < self.local_timeout_seconds <= LOCAL_WALL_RESOURCE_TIMEOUT_SECONDS,
            "Local probe timeout must be in (0,120] seconds",
        )
        _require(
            _is_finite_number(self.max_numeric_error_mm)
            and 0 < self.max_numeric_error_mm <= 0.01,
            "Numeric error limit must be in (0,0.01] mm",
        )
        _require(type(self.pin_split) is bool, "Pin split must be a boolean")
        _require(
            _is_finite_number(self.pin_candidate_max_mm)
            and 0 < self.pin_candidate_max_mm <= 2,
            "Pin candidate cutoff must be in (0,2] mm",
        )
        _require(
            _is_finite_number(self.pin_width_ratio) and 1 <= self.pin_width_ratio <= 3,
            "Pin width ratio must be in [1,3]",
        )
        _require(
            _is_int(self.pin_directions) and 4 <= self.pin_directions <= 32,
            "Pin directions must be an integer in [4,32]",
        )
        _require(
            _is_int(self.pin_candidate_limit)
            and 1 <= self.pin_candidate_limit <= 1_000_000,
            "Pin candidate limit must be in [1,1000000]",
        )
        _require(
            self.pin_split_mode in ("chord", "skeleton", "skeleton-assist"),
            "Pin split mode must be chord, skeleton or skeleton-assist",
        )
        # 정책상 고정값(0.001mm)과 정확히 같은지 검사한다. 근삿값을 허용하면 정책이 바뀐다.
        _require(
            self.report_resolution_mm == 0.001,  # NOSONAR
            "Report resolution is fixed at 0.001 mm (P2 boundary policy)",
        )


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _is_int(value):
    return type(value) is int


def _is_finite_number(value):
    return type(value) in (int, float) and math.isfinite(value)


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
        "pinSplitMethod": (
            PIN_SPLIT_METHODS[settings.pin_split_mode] if settings.pin_split else None
        ),
    }
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, allow_nan=False).encode()
    ).hexdigest()
