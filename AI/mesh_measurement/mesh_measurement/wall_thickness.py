"""Sampled normal-direction thickness P01, not an exact global minimum or DFM verdict."""

from dataclasses import asdict
import numpy as np

from .surface_samples import sample_surface
from .wall_rays import ray_thickness
from .wall_settings import WALL_METHOD, WallMeasurementError, WallSettings


def measure_verified_wall(mesh, inspection, settings=WallSettings(), samples_out=None):
    record = {
        "state": "NOT_RUN",
        "method": WALL_METHOD,
        "reasonCode": None,
        "settings": asdict(settings),
        "evidence": {
            "requestedSamples": settings.sample_count,
            "validSamples": 0,
            "sampling": "equal-area-strata-midpoints-seeded-barycentric-v1",
            "percentile": 1,
            "interpolation": "linear",
            "sampleMinMm": None,
            "numericResolutionEstimateMm": None,
            "exactGlobalMinimum": False,
            "manufacturingValidated": False,
        },
    }
    reason = _precondition(inspection)
    if reason is not None:
        record["reasonCode"] = reason
        return None, record
    try:
        points, normals, faces = sample_surface(
            mesh, settings.sample_count, settings.seed
        )
        values, uncertainty = ray_thickness(mesh, points, normals, faces, settings)
        summary = summarize_samples(values)
    except WallMeasurementError as exc:
        record.update(state="FAILED", reasonCode=str(exc))
        return None, record
    except (ValueError, RuntimeError, IndexError, OSError):
        record.update(state="FAILED", reasonCode="WALL_RAYCAST_FAILED")
        return None, record
    record["evidence"].update(
        validSamples=len(values),
        numericResolutionEstimateMm=float(uncertainty),
        **summary,
    )
    record.update(state="MEASURED")
    if samples_out is not None:
        samples_out.update(faceIds=np.asarray(faces), values=np.asarray(values))
    return summary["sampleP01Mm"], record


def _precondition(inspection):
    if not inspection["diagnosticsComplete"]:
        return "DIAGNOSTICS_INCOMPLETE"
    if inspection["repairStatus"] == "FAILED":
        return "REPAIR_FAILED"
    diagnostics = inspection["selectedDiagnostics"]
    if diagnostics["hasMultipleShells"] and (
        (inspection.get("materialShells") or {}).get("state") != "VERIFIED"
    ):
        return "MULTIPLE_SHELLS_UNSUPPORTED"
    if not diagnostics["isWatertight"] or not diagnostics["isManifold"]:
        return "INVALID_WALL_SURFACE"
    if diagnostics["hasSelfIntersection"] is not False:
        return "SELF_INTERSECTION_UNVERIFIED"
    if not diagnostics["isWindingConsistent"] or diagnostics["signedVolumeMm3"] <= 0:
        return "WALL_ORIENTATION_UNVERIFIED"
    return None


def summarize_samples(values):
    values = np.asarray(values, dtype=np.float64)
    if (
        values.ndim != 1
        or not len(values)
        or not np.isfinite(values).all()
        or np.any(values <= 0)
    ):
        raise WallMeasurementError("INVALID_THICKNESS_SAMPLES")
    return {
        "sampleP01Mm": float(np.quantile(values, 0.01, method="linear")),
        "sampleMinMm": float(np.min(values)),
        "sampleMedianMm": float(np.median(values)),
        "sampleMaxMm": float(np.max(values)),
    }
