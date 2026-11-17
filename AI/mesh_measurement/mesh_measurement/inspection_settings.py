"""Versioned algorithm settings, not manufacturing or DFM approval thresholds."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

from .measurement import Limits

INSPECTOR_VERSION = "inspection-0.4.2"


@dataclass(frozen=True)
class InspectionSettings:
    repair: bool = True
    self_intersection_max_triangles: int = 2_097_150
    self_intersection_backend: str = "spatial"
    intersection_leaf_size: int = 48
    intersection_timeout_seconds: float = 120.0
    intersection_max_tree_nodes: int = 262_143
    intersection_max_node_pairs: int = 5_000_000
    # 넓고 얇은 부조(A4 크기·삼각형 65.8만 개)는 61.6만 개가 필요해 60만에서 '진단 미완료'로 분석 전체가 실패했다.
    # 300만으로 올려도 같은 파일이 65초에 끝났다(기한 120초는 그대로). 2026-11-17, S15P31D110-436
    intersection_max_leaf_blocks: int = 3_000_000
    intersection_max_exact_pairs: int = 100_000
    intersection_max_shared_pairs: int = 40_000_000
    intersection_max_vertex_degree: int = 2048
    intersection_max_working_bytes: int = 1_500_000_000
    overhang_angle_deg: float = 45.0
    bottom_tolerance_mm: float = 0.2
    repair_max_bbox_change_mm: float = 1e-6
    repair_max_relative_area_change: float = 0.05
    repair_max_relative_volume_change: float = 0.05

    def __post_init__(self):
        if type(self.repair) is not bool:
            raise ValueError("repair must be boolean")
        if (
            type(self.self_intersection_max_triangles) is not int
            or self.self_intersection_max_triangles <= 0
        ):
            raise ValueError("Intersection triangle limit must be a positive integer")
        values = asdict(self)
        values.pop("repair")
        values.pop("self_intersection_backend")
        self._validate_intersection_profile(values)
        if any(
            type(v) not in (int, float) or not math.isfinite(v) or v <= 0
            for v in values.values()
        ):
            raise ValueError("Settings must be positive finite numbers")
        if self.overhang_angle_deg >= 90:
            raise ValueError("Overhang angle must be below 90 degrees")
        if (
            max(
                self.repair_max_relative_area_change,
                self.repair_max_relative_volume_change,
            )
            > 1
        ):
            raise ValueError("Relative repair change must not exceed one")

    def _validate_intersection_profile(self, values):
        if type(
            self.self_intersection_backend
        ) is not str or self.self_intersection_backend not in {"native", "spatial"}:
            raise ValueError("Unknown intersection backend")
        for name, value in values.items():
            is_budget = (
                name.startswith("intersection_")
                and name != "intersection_timeout_seconds"
            )
            if is_budget and (type(value) is not int or value <= 0):
                raise ValueError("Intersection budgets must be positive integers")
        if self.intersection_leaf_size > 128:
            raise ValueError("Intersection leaf size must not exceed 128")


def settings_hash(settings: InspectionSettings, limits: Limits):
    payload = {
        "analyzerVersion": INSPECTOR_VERSION,
        "settings": asdict(settings),
        "limits": asdict(limits),
        "method": "bounded-spatial-shared-contact-interval-exact-v4",
        "overhangDenominator": "total-surface-area",
        "bottomExclusion": "face-centroid-height-band-v1-provisional",
        "outputFormat": "OBJ-17-significant-digits-mm",
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, allow_nan=False).encode()
    ).hexdigest()
