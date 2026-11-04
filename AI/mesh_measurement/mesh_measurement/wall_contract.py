"""AI-owned mapping proposal for 112; not registered in the production worker."""

import math

from .wall_settings import WallMeasurementError

WITNESS_KEYS = ("sourceFaceId", "hitFaceIds", "pointMm", "direction", "hitPointMm")


def _positive(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def _vector(value):
    return (
        isinstance(value, list)
        and len(value) == 3
        and all(type(v) in (int, float) and math.isfinite(v) for v in value)
    )


def _witness(value):
    if not isinstance(value, dict) or any(k not in value for k in WITNESS_KEYS):
        raise WallMeasurementError("INVALID_WALL_CONTRACT_WITNESS")
    source, hits = value["sourceFaceId"], value["hitFaceIds"]
    if (
        type(source) is not int
        or source < 0
        or not isinstance(hits, list)
        or not hits
        or any(type(h) is not int or h < 0 for h in hits)
        or not all(_vector(value[k]) for k in WITNESS_KEYS[2:])
    ):
        raise WallMeasurementError("INVALID_WALL_CONTRACT_WITNESS")
    return {
        "sourceFaceId": source,
        "hitFaceIds": list(hits),
        **{k: list(value[k]) for k in WITNESS_KEYS[2:]},
    }


def wall_local_fields(result):
    """Return only the wall fragment; 112 must merge minFeatureMm and v2 schema.

    Strip known local diagnostics deliberately; never forward the local object
    wholesale into the BE strict schema. Missing evidence is not safe null.
    """
    local = result.get("localWallInspection")
    if not isinstance(local, dict) or "excludedObservation" not in local:
        raise WallMeasurementError("WALL_CONTRACT_EVIDENCE_MISSING")
    state = local.get("state")
    if state not in {"PROBED", "NOT_RUN", "FAILED"}:
        raise WallMeasurementError("INVALID_WALL_CONTRACT_STATE")
    value, witness, reason = (
        local.get("minimumObservedMm"),
        local.get("witness"),
        local.get("reasonCode"),
    )
    method = local.get("method")
    if not isinstance(method, str) or not method:
        raise WallMeasurementError("INVALID_WALL_CONTRACT_METHOD")
    if state == "PROBED":
        if not _positive(value) or reason is not None:
            raise WallMeasurementError("INVALID_WALL_CONTRACT_VALUE")
        witness = _witness(witness)
    elif (
        value is not None
        or witness is not None
        or not isinstance(reason, str)
        or not reason
    ):
        raise WallMeasurementError("INVALID_WALL_CONTRACT_INCOMPLETE")
    excluded = local["excludedObservation"]
    if excluded is not None:
        if (
            not isinstance(excluded, dict)
            or not _positive(excluded.get("minimumMm"))
            or excluded.get("reasonCode") != "NON_OPPOSING_NORMAL"
        ):
            raise WallMeasurementError("INVALID_WALL_CONTRACT_EXCLUSION")
        excluded = {
            "minimumMm": excluded["minimumMm"],
            "reasonCode": excluded["reasonCode"],
            "witness": _witness(excluded.get("witness")),
        }
    return {
        "wall_local_min_mm": value,
        "wallLocalMinMm": {
            "state": state,
            "method": method,
            "reasonCode": reason,
            "witness": witness,
            "excludedObservation": excluded,
        },
    }
