"""Area-independent face probes: positive local evidence, never absence proof."""

import time

import numpy as np

from .wall_pins import PinSplitAbandoned, PinSplitter
from .wall_rays import HitFaceArrays, WallRayScene, ray_thickness
from .wall_settings import (
    LOCAL_PROBE_WEIGHTS,
    LOCAL_WALL_METHOD,
    PIN_SPLIT_METHODS,
    WallMeasurementError,
)
from .wall_thickness import _precondition

WEIGHTS = np.asarray(LOCAL_PROBE_WEIGHTS, dtype=np.float64)


def face_probes(mesh, start=0, stop=None, face_arrays=None):
    """face_arrays: WallRayScene.face_arrays, so a batch does not hash the mesh."""
    faces = HitFaceArrays(mesh) if face_arrays is None else face_arrays
    stop = len(mesh.faces) if stop is None else stop
    ids = np.repeat(np.arange(start, stop), len(WEIGHTS))
    points = np.einsum("pi,fij->fpj", WEIGHTS, faces.triangles[start:stop]).reshape(
        -1, 3
    )
    normals = np.asarray(faces.face_normals[ids])
    error = np.einsum("ij,ij->i", faces.triangles[ids, 0] - points, normals)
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


def _refinement(index, mismatch, unresolved):
    if unresolved[index]:
        return "UNRESOLVED"
    if mismatch[index]:
        return "MISMATCH"
    return "MATCHED"


class _Candidates:
    """Thin probes kept for the pin split: the pin_candidate_limit smallest.

    Only compact arrays are kept (about 70 bytes per probe); the witness of the
    probe finally selected is rebuilt by casting that single probe again.
    """

    def __init__(self, settings):
        self.limit = settings.pin_candidate_limit
        self.cutoff = settings.pin_candidate_max_mm
        self.parts = []
        self.size = 0
        self.truncated = False

    def add(self, points, normals, ids, values, keep):
        rows = np.flatnonzero(values < self.cutoff)
        if not len(rows):
            return
        self.parts.append(
            {
                # face_probes repeats each face len(WEIGHTS) times from a face boundary
                "probeIndex": (rows % len(WEIGHTS)).astype(np.int8),
                "values": values[rows],
                "keep": keep[rows],
                "faceIds": ids[rows].astype(np.int64),
                "points": points[rows],
                "normals": normals[rows],
            }
        )
        self.size += len(rows)
        if self.size > 2 * self.limit:
            self._trim()

    def _trim(self):
        arrays = self.arrays()
        if len(arrays["values"]) <= self.limit:
            return
        order = np.argsort(arrays["values"], kind="stable")[: self.limit]
        order.sort()
        self.parts = [{k: v[order] for k, v in arrays.items()}]
        self.size = len(order)
        self.truncated = True

    def arrays(self):
        if not self.parts:
            empty = np.zeros(0)
            return {
                "probeIndex": empty.astype(np.int8),
                "values": empty,
                "keep": empty.astype(bool),
                "faceIds": empty.astype(np.int64),
                "points": np.zeros((0, 3)),
                "normals": np.zeros((0, 3)),
            }
        return {k: np.concatenate([p[k] for p in self.parts]) for k in self.parts[0]}

    def finish(self):
        self._trim()
        return {"arrays": self.arrays(), "truncated": self.truncated}


def _probe_again(mesh, scene, settings, point, normal, face_id):
    """Cast one stored probe again for its witness (same ray, same result)."""
    points, normals = point[None, :], normal[None, :]
    ids = np.asarray([face_id])
    evidence = {}
    values, _ = ray_thickness(
        mesh,
        points,
        normals,
        ids,
        settings,
        evidence_out=evidence,
        ray_scene=scene,
        defer_refinement_check=True,
    )
    mismatch = evidence["refinementMismatch"]
    unresolved = evidence["refinementUnresolved"]
    return (
        float(values[0]),
        _witness(points, normals, values, ids, evidence, 0),
        _refinement(0, mismatch, unresolved),
    )


def _batch_observations(mesh, settings, start, stop, scene, candidates=None):
    points, normals, ids = face_probes(mesh, start, stop, scene.face_arrays)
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
        defer_resolution_check=True,
    )
    if (
        len(values) != len(points)
        or not np.isfinite(values).all()
        or np.any(values <= 0)
    ):
        raise WallMeasurementError("INVALID_LOCAL_WALL_SAMPLES")
    mismatch = evidence.get("refinementMismatch")
    unresolved = evidence.get("refinementUnresolved")
    below = evidence.get("belowNumericResolution")
    if (
        not evidence
        or len(evidence["normalDotMax"]) != len(values)
        or mismatch is None
        or len(mismatch) != len(values)
        or unresolved is None
        or len(unresolved) != len(values)
        or below is None
        or len(below) != len(values)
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
    # 수치 보호 해상도 이하 거리도 인정 표본일 때만 전체 실패다. 날카로운 볼록 테두리(구멍 가장자리 등)를
    # 스친 제외 표본은 판정에 쓰지 않으므로 세기만 한다. P01은 436에서 같은 규칙이다 (211 남은 일)
    if np.any(keep & below):
        raise WallMeasurementError("WALL_BELOW_NUMERIC_RESOLUTION")
    raw_index = int(np.argmin(values))
    data = {
        "allFaceProbesCompleted": True,
        "probeCount": len(values),
        "acceptedProbeCount": int(keep.sum()),
        "excludedProbeCount": int((~keep).sum()),
        "excludedRefinementMismatchCount": int((~keep & mismatch).sum()),
        "excludedRefinementUnresolvedCount": int((~keep & unresolved).sum()),
        "excludedBelowResolutionCount": int((~keep & below).sum()),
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
            "refinement": _refinement(excluded, mismatch, unresolved),
        }
    if candidates is not None:
        candidates.add(points, normals, ids, values, keep)
        # Minima above the cutoff: a pin split never needs to classify them.
        above = values >= candidates.cutoff
        if np.any(keep & above):
            i = int(np.flatnonzero(keep & above)[np.argmin(values[keep & above])])
            data["aboveAccepted"] = (
                float(values[i]),
                _witness(points, normals, values, ids, evidence, i),
            )
        if np.any(~keep & above):
            i = int(np.flatnonzero(~keep & above)[np.argmin(values[~keep & above])])
            data["aboveExcluded"] = {
                "minimumMm": float(values[i]),
                "reasonCode": "NON_OPPOSING_NORMAL",
                "witness": _witness(points, normals, values, ids, evidence, i),
                "refinement": _refinement(i, mismatch, unresolved),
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
        "excludedBelowResolutionCount",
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
    above = batch.get("aboveAccepted")
    if above is not None and (
        "aboveAccepted" not in total or above[0] < total["aboveAccepted"][0]
    ):
        total["aboveAccepted"] = above
    above = batch.get("aboveExcluded")
    if above is not None and (
        "aboveExcluded" not in total
        or above["minimumMm"] < total["aboveExcluded"]["minimumMm"]
    ):
        total["aboveExcluded"] = above
    total["numericResolutionEstimateMm"] = batch["numericResolutionEstimateMm"]


def _observations(mesh, settings, started, clock, pin_out=None):
    _check_deadline(started, settings, clock)
    scene = WallRayScene(mesh, settings)
    total = {}
    candidates = _Candidates(settings) if settings.pin_split else None
    for start in range(0, len(mesh.faces), settings.local_batch_faces):
        _check_deadline(started, settings, clock)
        batch = _batch_observations(
            mesh,
            settings,
            start,
            min(start + settings.local_batch_faces, len(mesh.faces)),
            scene,
            candidates,
        )
        _check_deadline(started, settings, clock)
        _merge_observations(total, batch)
    total["allFaceProbesCompleted"] = True
    above_accepted = total.pop("aboveAccepted", None)
    above_excluded = total.pop("aboveExcluded", None)
    if total["acceptedProbeCount"]:
        total.update(state="PROBED", reasonCode=None)
        if candidates is not None:
            _split_pins(
                mesh,
                scene,
                settings,
                total,
                candidates,
                above_accepted,
                above_excluded,
                started,
                clock,
                pin_out,
            )
    else:
        total.update(state="NOT_RUN", reasonCode="NO_OPPOSING_WALL_OBSERVATION")
    return total


def _split_pins(
    mesh,
    scene,
    settings,
    total,
    candidates,
    above_accepted,
    above_excluded,
    started,
    clock,
    pin_out,
):
    """Remove positively identified pin faces from the local wall minima (265)."""
    cutoff = settings.pin_candidate_max_mm
    excluded = total.get("excludedObservation")
    split = {
        "method": PIN_SPLIT_METHODS[settings.pin_split_mode],
        "candidateMaxMm": cutoff,
        "widthRatio": settings.pin_width_ratio,
        "unsplitMinimumObservedMm": total["minimumObservedMm"],
        "unsplitExcludedMinimumMm": None if excluded is None else excluded["minimumMm"],
        "pinFaceCount": 0,
        "classifiedProbeCount": 0,
        "minimumPinWidthMm": None,
        "pinPointMm": None,
        "reasonCode": None,
    }
    total["pinSplit"] = split
    if _all_above(cutoff, total["minimumObservedMm"], excluded):
        split["state"] = "NOT_NEEDED"
        return

    def check_time():
        if clock() - started >= settings.local_timeout_seconds:
            raise PinSplitAbandoned("PIN_TIME_LIMIT")

    splitter = PinSplitter(mesh, scene, settings, candidates.finish(), check_time)
    try:
        keep = splitter.c["keep"]
        accepted_row = splitter.first_wall(keep)
        excluded_row = splitter.first_wall(~keep)
    except PinSplitAbandoned as exc:
        split.update(state="ABANDONED", reasonCode=exc.code)
        split["classifiedProbeCount"] = splitter.classified
        return
    split["classifiedProbeCount"] = splitter.classified
    if splitter.skeleton is not None:
        split["skeleton"] = _skeleton_diagnostics(splitter, settings)
    pins = splitter.pin_faces()
    if not pins:
        split["state"] = "NO_PIN"
        return

    def again(row):
        value, witness, refinement = _probe_again(
            mesh,
            scene,
            settings,
            splitter.c["points"][row],
            splitter.c["normals"][row],
            int(splitter.c["faceIds"][row]),
        )
        if value != splitter.c["values"][row]:
            raise PinSplitAbandoned("PIN_WITNESS_MISMATCH")
        return value, witness, refinement

    try:
        accepted = above_accepted if accepted_row is None else again(accepted_row)[:2]
        excluded_again = None if excluded_row is None else again(excluded_row)
    except PinSplitAbandoned as exc:
        split.update(state="ABANDONED", reasonCode=exc.code)
        return
    if accepted is None:
        # Every accepted probe is a pin: keep the wall values (no wall to judge).
        split.update(state="ABANDONED", reasonCode="NO_WALL_LEFT")
        return
    _apply_pin_split(
        total, split, splitter, pins, accepted, excluded_again, above_excluded
    )
    if pin_out is not None:
        pin_out["splitter"] = splitter


def _all_above(cutoff, minimum, excluded):
    """Both the accepted and the excluded minimum are at or above the cutoff."""
    return minimum >= cutoff and (excluded is None or excluded["minimumMm"] >= cutoff)


def _skeleton_diagnostics(splitter, settings):
    # AI 진단(중심선 방식만). 실행마다 달라지는 단계별 시간은 남기지 않는다
    return {
        "mode": settings.pin_split_mode,
        "sampleCount": splitter.skeleton.sampled,
        **splitter.skeleton.stats,
        "skeletonPinFaceCount": len(splitter.skeleton_faces),
        "components": dict(splitter.skeleton.reasons),
    }


def _apply_pin_split(
    total, split, splitter, pins, accepted, excluded_again, above_excluded
):
    if excluded_again is not None:
        value, witness, refinement = excluded_again
        excluded = {
            "minimumMm": value,
            "reasonCode": "NON_OPPOSING_NORMAL",
            "witness": witness,
            "refinement": refinement,
        }
    else:
        excluded = above_excluded
    total["minimumObservedMm"], total["witness"] = accepted
    total["excludedObservation"] = excluded
    # These are current wall evidence, not the pre-split pin observations.
    if excluded is None or accepted[0] <= excluded["minimumMm"]:
        total["rawMinimumObservedMm"], total["rawWitness"] = accepted
    else:
        total["rawMinimumObservedMm"] = excluded["minimumMm"]
        total["rawWitness"] = excluded["witness"]
    split["unsplitExcludedProbeCount"] = total["excludedProbeCount"]
    excluded_pins = sum(
        int((~splitter.c["keep"][slice(*splitter.rows[f])]).sum()) for f in pins
    )
    total["excludedProbeCount"] -= excluded_pins
    if excluded is None:
        total["excludedProbeCount"] = 0
    width = splitter.minimum_pin_width()
    split.update(
        state="APPLIED",
        pinFaceCount=len(pins),
        minimumPinWidthMm=None if width is None else width[0],
        pinPointMm=None if width is None else width[1],
    )


def inspect_local_wall(mesh, inspection, settings, clock=time.monotonic, pin_out=None):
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
        "excludedBelowResolutionCount": 0,
        "rawMinimumObservedMm": None,
        "rawWitness": None,
        "excludedObservation": None,
        "pinSplit": None,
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
        data = _observations(mesh, settings, started, clock, pin_out)
        record.update(data)
    except WallMeasurementError as exc:
        record.update(state="FAILED", reasonCode=str(exc))
    except (ValueError, RuntimeError, IndexError, OSError, MemoryError):
        record.update(state="FAILED", reasonCode="LOCAL_WALL_PROBE_FAILED")
    return record
