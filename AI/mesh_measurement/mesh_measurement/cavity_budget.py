"""Bounded cavity-only soft budgets; never changes the worker's hard deadline."""

from .cavity_settings import CAVITY_BUDGET_POLICY, CAVITY_BUDGET_STEP_BYTES
from .measurement import MeasurementError


def cavity_time_budget(triangle_count, settings, limits, source_size_bytes=None):
    if type(triangle_count) is not int or triangle_count <= 0:
        raise MeasurementError("CAVITY_INVALID_SIZE_METADATA")
    if source_size_bytes is None:
        size = 84 + 50 * triangle_count
        basis = "BINARY_STL_EQUIVALENT"
    else:
        if (
            type(source_size_bytes) is not int
            or not 0 < source_size_bytes <= limits.max_file_bytes
        ):
            raise MeasurementError("CAVITY_INVALID_SIZE_METADATA")
        size = source_size_bytes
        basis = "SOURCE_BYTES"
    steps = max(1, (size + CAVITY_BUDGET_STEP_BYTES - 1) // CAVITY_BUDGET_STEP_BYTES)
    return {
        "policy": CAVITY_BUDGET_POLICY,
        "basis": basis,
        "sizeBytes": size,
        "stepBytes": CAVITY_BUDGET_STEP_BYTES,
        "baseSeconds": settings.timeout_seconds,
        "maximumSeconds": settings.max_timeout_seconds,
        "effectiveSeconds": min(
            settings.timeout_seconds * steps, settings.max_timeout_seconds
        ),
        "hardDeadlineEnforced": False,
    }
