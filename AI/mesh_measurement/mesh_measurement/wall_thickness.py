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
        evidence = {}
        values, uncertainty = ray_thickness(
            mesh,
            points,
            normals,
            faces,
            settings,
            evidence_out=evidence,
            defer_refinement_check=True,
            defer_resolution_check=True,
        )
        # 마주 보는 면(법선 내적 ≤ local_normal_dot_max, 두 면 사이 60도 이하)에 맞은 표본만 벽으로 센다.
        # 날카로운 볼록 모서리(정사면체·원뿔) 옆 표본은 바로 옆 면에 맞아 0에 가깝게 나오지만 벽이 아니다.
        # 국소 벽 두께와 같은 기준이다 (S15P31D110-436)
        keep = evidence["normalDotMax"] <= settings.local_normal_dot_max
        if np.any(keep & evidence["refinementMismatch"]):
            raise WallMeasurementError("RAY_REFINEMENT_MISMATCH")
        if np.any(keep & evidence["refinementUnresolved"]):
            raise WallMeasurementError("RAY_REFINEMENT_OUTSIDE_TRIANGLE")
        if np.any(keep & evidence["belowNumericResolution"]):
            raise WallMeasurementError("WALL_BELOW_NUMERIC_RESOLUTION")
        record["evidence"]["excludedNonOpposingSamples"] = int(np.sum(~keep))
        if not np.any(keep):
            record.update(state="NOT_RUN", reasonCode="NO_OPPOSING_WALL_OBSERVATION")
            return None, record
        values, faces = np.asarray(values)[keep], np.asarray(faces)[keep]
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
