"""Area-independent face probes: positive local evidence, never absence proof."""

import time

import numpy as np

from .wall_rays import WallRayScene, ray_thickness
from .wall_settings import LOCAL_WALL_METHOD, LOCAL_PROBE_WEIGHTS, WallMeasurementError
from .wall_thickness import _precondition

WEIGHTS = np.asarray(LOCAL_PROBE_WEIGHTS, dtype=np.float64)


def face_probes(mesh, start=0, stop=None):
    stop = len(mesh.faces) if stop is None else stop
    ids = np.repeat(np.arange(start, stop), len(WEIGHTS))
    points = np.einsum("pi,fij->fpj", WEIGHTS, mesh.triangles[start:stop]).reshape(
        -1, 3
    )
    normals = np.asarray(mesh.face_normals[ids])
    error = np.einsum("ij,ij->i", mesh.triangles[ids, 0] - points, normals)
    points += error[:, None] * normals
    return points, normals, ids


def _witness(points, normals, values, ids, evidence, index):
    return {
        "sourceFaceId": int(ids[index]),
        "hitFaceIds": evidence["refinedHitCandidates"].get(
            int(index), [int(evidence["initialHitIds"][index])]
        ),
        "pointMm": points[index].tolist(),
        "direction": (-normals[index]).tolist(),
        "hitPointMm": (points[index] - normals[index] * values[index]).tolist(),
        "normalDotRange": [
            float(evidence["normalDotMin"][index]),
            float(evidence["normalDotMax"][index]),
        ],
    }


def _batch_observations(mesh, settings, start, stop, scene):
    points, normals, ids = face_probes(mesh, start, stop)
    evidence = {}
    values, resolution = ray_thickness(
        mesh,
        points,
        normals,
        ids,
        settings,
        evidence_out=evidence,
        ray_scene=scene,
        defer_refinement_check=True,
    )
    if (
        len(values) != len(points)
        or not np.isfinite(values).all()
        or np.any(values <= 0)
    ):
        raise WallMeasurementError("INVALID_LOCAL_WALL_SAMPLES")
    mismatch = evidence.get("refinementMismatch")
    unresolved = evidence.get("refinementUnresolved")
    if (
        not evidence
        or len(evidence["normalDotMax"]) != len(values)
        or mismatch is None
        or len(mismatch) != len(values)
        or unresolved is None
        or len(unresolved) != len(values)
    ):
        raise WallMeasurementError("LOCAL_WALL_HIT_EVIDENCE_MISSING")
    keep = evidence["normalDotMax"] <= settings.local_normal_dot_max
    # Only an accepted (opposing-wall) value may decide the result, so only its
    # float32/float64 disagreement or unexplained hit fails (S15P31D110-211, 215).
    # Excluded probes never decide the result and keep their value only as the
    # excludedObservation evidence for review; they are counted, not dropped.
    # Such a value is not guaranteed to be smaller than the true one: float32 can
    # pick a wrong first triangle, so the source is recorded with it.
    if np.any(keep & mismatch):
        raise WallMeasurementError("RAY_REFINEMENT_MISMATCH")
    if np.any(keep & unresolved):
        raise WallMeasurementError("RAY_REFINEMENT_OUTSIDE_TRIANGLE")
    raw_index = int(np.argmin(values))
    data = {
        "allFaceProbesCompleted": True,
        "probeCount": len(values),
        "acceptedProbeCount": int(keep.sum()),
        "excludedProbeCount": int((~keep).sum()),
        "excludedRefinementMismatchCount": int((~keep & mismatch).sum()),
        "excludedRefinementUnresolvedCount": int((~keep & unresolved).sum()),
        "rawMinimumObservedMm": float(values[raw_index]),
        "rawWitness": _witness(points, normals, values, ids, evidence, raw_index),
        "numericResolutionEstimateMm": float(resolution),
    }
    if np.any(~keep):
        excluded = np.flatnonzero(~keep)[np.argmin(values[~keep])]
        data["excludedObservation"] = {
            "minimumMm": float(values[excluded]),
            "reasonCode": "NON_OPPOSING_NORMAL",
            "witness": _witness(points, normals, values, ids, evidence, excluded),
            # AI-only diagnostic; wall_contract forwards the three keys above only
            "refinement": (
                "UNRESOLVED"
                if unresolved[excluded]
                else "MISMATCH"
                if mismatch[excluded]
                else "MATCHED"
            ),
        }
    if not np.any(keep):
        data.update(state="NOT_RUN", reasonCode="NO_OPPOSING_WALL_OBSERVATION")
        return data
    selected = np.flatnonzero(keep)[np.argmin(values[keep])]
    data.update(
        state="PROBED",
        minimumObservedMm=float(values[selected]),
        witness=_witness(points, normals, values, ids, evidence, selected),
    )
    return data


def _check_deadline(started, settings, clock):
    if clock() - started >= settings.local_timeout_seconds:
        raise WallMeasurementError("LOCAL_WALL_TIME_LIMIT")


def _merge_observations(total, batch):
    for name in (
        "probeCount",
        "acceptedProbeCount",
        "excludedProbeCount",
        "excludedRefinementMismatchCount",
        "excludedRefinementUnresolvedCount",
    ):
        total[name] = total.get(name, 0) + batch[name]
    for value, witness in (
        ("rawMinimumObservedMm", "rawWitness"),
        ("minimumObservedMm", "witness"),
    ):
        if value in batch and (value not in total or batch[value] < total[value]):
            total[value], total[witness] = batch[value], batch[witness]
    excluded = batch.get("excludedObservation")
    if excluded is not None and (
        "excludedObservation" not in total
        or excluded["minimumMm"] < total["excludedObservation"]["minimumMm"]
    ):
        total["excludedObservation"] = excluded
    total["numericResolutionEstimateMm"] = batch["numericResolutionEstimateMm"]


def _observations(mesh, settings, started, clock):
    _check_deadline(started, settings, clock)
    scene = WallRayScene(mesh, settings)
    total = {}
    for start in range(0, len(mesh.faces), settings.local_batch_faces):
        _check_deadline(started, settings, clock)
        batch = _batch_observations(
            mesh,
            settings,
            start,
            min(start + settings.local_batch_faces, len(mesh.faces)),
            scene,
        )
        _check_deadline(started, settings, clock)
        _merge_observations(total, batch)
    total["allFaceProbesCompleted"] = True
    if total["acceptedProbeCount"]:
        total.update(state="PROBED", reasonCode=None)
    else:
        total.update(state="NOT_RUN", reasonCode="NO_OPPOSING_WALL_OBSERVATION")
    return total


def inspect_local_wall(mesh, inspection, settings, clock=time.monotonic):
    record = {
        "state": "NOT_RUN",
        "method": LOCAL_WALL_METHOD,
        "measuredTarget": inspection["measuredTarget"],
        "faceIdSpace": "SELECTED_NORMALIZED_MM_MESH",
        "reasonCode": None,
        "allFaceProbesCompleted": False,
        "globalCoverageVerified": False,
        "faceCount": len(mesh.faces),
        "probeCount": 0,
        "minimumObservedMm": None,
        "numericResolutionEstimateMm": None,
        "witness": None,
        "normalDotMax": settings.local_normal_dot_max,
        "acceptedProbeCount": 0,
        "excludedProbeCount": 0,
        "excludedRefinementMismatchCount": 0,
        "excludedRefinementUnresolvedCount": 0,
        "rawMinimumObservedMm": None,
        "rawWitness": None,
        "excludedObservation": None,
    }
    reason = _precondition(inspection)
    if reason is not None:
        record["reasonCode"] = reason
        return record
    if len(mesh.faces) > settings.local_max_faces:
        record["reasonCode"] = "LOCAL_WALL_FACE_LIMIT"
        return record
    started = clock()
    try:
        data = _observations(mesh, settings, started, clock)
        record.update(data)
    except WallMeasurementError as exc:
        record.update(state="FAILED", reasonCode=str(exc))
    except (ValueError, RuntimeError, IndexError, OSError, MemoryError):
        record.update(state="FAILED", reasonCode="LOCAL_WALL_PROBE_FAILED")
    return record
