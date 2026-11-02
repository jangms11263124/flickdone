"""114 RAG shape features: same keys and units as BE print_history (MR !111).

BE turns these six values into the shape-feature-v1 vector (backend/src/ai/
shape-embedding.ts) for both new meshes and print history, so the analyzer only
reports raw measurements here. A mesh that cannot be measured completely
returns None instead of a partial or zero-filled dictionary.
"""

import math

FEATURE_KEYS = (
    "bboxXMm",
    "bboxYMm",
    "bboxZMm",
    "volumeMm3",
    "surfaceAreaMm2",
    "overhangRatio",
)


def _valid(key, value):
    if type(value) not in (int, float) or not math.isfinite(value):
        return False
    return 0 <= value <= 1 if key == "overhangRatio" else value > 0


def shape_features(result):
    """Map an inspection result (selected mm mesh, original orientation) to features."""
    if result.get("repairStatus") in (None, "FAILED"):
        return None
    bbox = result.get("bboxMm") or {}
    values = {
        "bboxXMm": bbox.get("x"),
        "bboxYMm": bbox.get("y"),
        "bboxZMm": bbox.get("z"),
        "volumeMm3": result.get("volumeMm3"),
        "surfaceAreaMm2": result.get("surfaceAreaMm2"),
        "overhangRatio": result.get("overhangRatio"),
    }
    if not all(_valid(key, values[key]) for key in FEATURE_KEYS):
        return None
    return {key: float(values[key]) for key in FEATURE_KEYS}
