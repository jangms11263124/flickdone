"""Versioned algorithm settings, not manufacturing or DFM approval thresholds."""

from dataclasses import asdict, dataclass
import hashlib
import json
import math

from .measurement import Limits

INSPECTOR_VERSION = "inspection-0.2.0"


@dataclass(frozen=True)
class InspectionSettings:
    repair: bool = True
    self_intersection_max_triangles: int = 20_000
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


def settings_hash(settings: InspectionSettings, limits: Limits):
    payload = {
        "analyzerVersion": INSPECTOR_VERSION,
        "settings": asdict(settings),
        "limits": asdict(limits),
        "method": "bounded-o3d-0.19-topology-trimesh-5.2-small-holes-v2",
        "overhangDenominator": "total-surface-area",
        "bottomExclusion": "face-centroid-height-band-v1-provisional",
        "outputFormat": "OBJ-17-significant-digits-mm",
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, allow_nan=False).encode()
    ).hexdigest()
