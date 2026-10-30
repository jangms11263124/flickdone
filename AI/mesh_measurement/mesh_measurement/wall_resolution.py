"""Report thickness at a declared resolution for DFM threshold comparison.

STL stores float32 coordinates, so sub-micron differences are input noise rather
than wall geometry. Thresholds are 0.1 mm-scale, so rounding to 0.001 mm never
moves a value across a threshold except for noise smaller than the resolution.
The unrounded value is kept alongside for audit; it is never used for verdicts.
"""

from decimal import ROUND_HALF_UP, Decimal
import math

from .wall_settings import WallMeasurementError


def report_mm(value, resolution_mm):
    """Round half-up to the resolution; a positive value never reports 0."""
    if value is None:
        return None
    if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
        raise WallMeasurementError("INVALID_WALL_REPORT_VALUE")
    step = Decimal(str(resolution_mm))
    rounded = Decimal(repr(float(value))).quantize(step, rounding=ROUND_HALF_UP)
    return float(max(rounded, step))


def apply_report_resolution(value, record, local, resolution_mm):
    """Round every verdict input and keep each unrounded original.

    Rounding is monotonic, so raw == min(accepted, excluded) still holds.
    """
    record["reportResolutionMm"] = resolution_mm
    record["unroundedValueMm"] = value
    local["reportResolutionMm"] = resolution_mm
    local["unroundedMinimumObservedMm"] = local.get("minimumObservedMm")
    local["minimumObservedMm"] = report_mm(
        local.get("minimumObservedMm"), resolution_mm
    )
    local["unroundedRawMinimumObservedMm"] = local.get("rawMinimumObservedMm")
    local["rawMinimumObservedMm"] = report_mm(
        local.get("rawMinimumObservedMm"), resolution_mm
    )
    excluded = local.get("excludedObservation")
    if excluded is not None:
        excluded["unroundedMinimumMm"] = excluded.get("minimumMm")
        excluded["minimumMm"] = report_mm(excluded.get("minimumMm"), resolution_mm)
    return report_mm(value, resolution_mm), record, local
