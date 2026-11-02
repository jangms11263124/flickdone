"""Bounded cavity-only soft budgets; never changes the worker's hard deadline."""

from .cavity_settings import CAVITY_BUDGET_POLICY
from .measurement import MeasurementError


def cavity_time_budget(triangle_count, settings, limits, source_size_bytes=None):
    if type(triangle_count) is not int or triangle_count <= 0:
        raise MeasurementError("CAVITY_INVALID_SIZE_METADATA")
    if source_size_bytes is not None:
        if (
            type(source_size_bytes) is not int
            or not 0 < source_size_bytes <= limits.max_file_bytes
        ):
            raise MeasurementError("CAVITY_INVALID_SIZE_METADATA")
    return {
        "policy": CAVITY_BUDGET_POLICY,
        "basis": "FIXED_STAGE_LIMIT",
        # Size is diagnostic, never a multiplier or an early-stop threshold.
        "sourceSizeBytes": source_size_bytes,
        "triangleCount": triangle_count,
        "effectiveSeconds": settings.timeout_seconds,
        "hardDeadlineEnforced": False,
    }
