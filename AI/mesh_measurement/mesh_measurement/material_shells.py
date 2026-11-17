"""Verified single material body with enclosed voids; never disconnected parts."""

import math
import time

from .cavity_settings import CavitySettings
from .cavity_shells import classify_shells
from .measurement import MeasurementError


def verify_material_shells(mesh, diagnostics, timeout_seconds):
    result = {"state": "NOT_VERIFIED", "reasonCode": None, "volumeMm3": None}
    if not (
        diagnostics["isWatertight"]
        and diagnostics["isManifold"]
        and diagnostics["isWindingConsistent"]
        and diagnostics["hasSelfIntersection"] is False
    ):
        return {**result, "reasonCode": "SHELL_DIAGNOSTICS_INCOMPLETE"}
    settings = CavitySettings(timeout_seconds=min(300.0, timeout_seconds))
    try:
        rows, _ = classify_shells(
            mesh, settings, time.monotonic() + settings.timeout_seconds
        )
        roots = [row for row in rows if row["depth"] == 0]
        if len(roots) != 1 or any(row["depth"] > 1 for row in rows):
            raise MeasurementError("MULTIPLE_MATERIAL_BODIES_UNSUPPORTED")
        volume = math.fsum(row["signedBoundaryVolumeMm3"] for row in rows)
        if not math.isfinite(volume) or volume <= 0:
            raise MeasurementError("NON_POSITIVE_VOLUME")
        return {
            "state": "VERIFIED",
            "reasonCode": None,
            "volumeMm3": volume,
            "shellCount": len(rows),
        }
    except MeasurementError as exc:
        return {**result, "reasonCode": exc.code}
    except (ValueError, RuntimeError, IndexError, ArithmeticError):
        return {**result, "reasonCode": "MATERIAL_SHELL_COMPUTATION_FAILED"}
