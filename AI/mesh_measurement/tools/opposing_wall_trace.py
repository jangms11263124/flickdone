"""Test-only observation of refined ray targets; does not change runtime distances."""

from unittest.mock import patch

import numpy as np

from mesh_measurement import wall_rays
from mesh_measurement.wall_hit_evidence import recover_hit_evidence


def refined_target_dots(
    mesh,
    points,
    directions,
    source_ids,
    hit_ids,
    values,
    *,
    edge_tolerance_mm=0.0,
    unresolved=None,
    face_arrays=None,
):
    evidence = recover_hit_evidence(
        mesh,
        points,
        directions,
        source_ids,
        hit_ids,
        values,
        wall_rays._candidate_distances,
        edge_tolerance_mm=edge_tolerance_mm,
        unresolved=unresolved,
        face_arrays=face_arrays,
    )
    normals = np.asarray(mesh.face_normals)
    initial = np.einsum("ij,ij->i", normals[source_ids], normals[hit_ids])
    targets = evidence["refinedHitCandidates"]
    return {
        "initialDots": initial,
        "minDots": evidence["normalDotMin"],
        "maxDots": evidence["normalDotMax"],
        "fallbackRays": len(targets),
        "ambiguousFallbackRays": sum(len(ids) > 1 for ids in targets.values()),
        "initialHitIds": evidence["initialHitIds"],
        "refinedHitCandidates": targets,
    }


class LocalRayTrace:
    """Patch only the local probe call and restore both callables on exit."""

    def __init__(self):
        self.data = None
        self.error = None

    def __enter__(self):
        self.patch = patch(
            "mesh_measurement.local_wall.ray_thickness", side_effect=self.ray
        )
        self.patch.start()
        return self

    def __exit__(self, *args):
        self.patch.stop()

    def ray(self, mesh, points, normals, ids, settings, **kwargs):
        self.data, self.error = None, None
        original_refine = wall_rays._refine_hits

        def refine(
            target, origins, directions, hits, edge_tolerance=0.0, face_arrays=None
        ):
            values, unresolved = original_refine(
                target,
                origins,
                directions,
                hits,
                edge_tolerance,
                face_arrays=face_arrays,
            )
            try:
                data = refined_target_dots(
                    target,
                    origins,
                    directions,
                    ids,
                    hits,
                    values,
                    edge_tolerance_mm=edge_tolerance,
                    unresolved=unresolved,
                    face_arrays=face_arrays,
                )
                data.update(
                    values=values.copy(),
                    points=origins.copy(),
                    directions=directions.copy(),
                    sourceIds=np.asarray(ids).copy(),
                )
                self.data = data
            except (ValueError, IndexError, MemoryError):
                self.error = "TRACE_REFINED_TARGET_UNRESOLVED"
            return values, unresolved

        with patch("mesh_measurement.wall_rays._refine_hits", side_effect=refine):
            return wall_rays.ray_thickness(
                mesh, points, normals, ids, settings, **kwargs
            )


def filtered_observation(trace, threshold):
    """Conservative tie rule: every recovered winning normal must qualify."""
    if not np.isfinite(threshold) or not -1 <= threshold < 0:
        raise ValueError("Threshold must be finite in [-1,0)")
    if trace.data is None or trace.error is not None:
        return {
            "state": "NOT_RUN",
            "reasonCode": "TRACE_UNAVAILABLE",
            "minimumMm": None,
        }
    data = trace.data
    keep = data["maxDots"] <= threshold
    if not np.any(keep):
        return {"state": "NOT_RUN", "reasonCode": "NO_OPPOSING_HIT", "minimumMm": None}
    index = np.flatnonzero(keep)[np.argmin(data["values"][keep])]
    distance = float(data["values"][index])
    return {
        "state": "PROBED",
        "reasonCode": None,
        "minimumMm": distance,
        "acceptedProbeCount": int(keep.sum()),
        "sourceFaceId": int(data["sourceIds"][index]),
        "hitFaceIds": data["refinedHitCandidates"].get(
            int(index), [int(data["initialHitIds"][index])]
        ),
        "pointMm": data["points"][index].tolist(),
        "direction": data["directions"][index].tolist(),
        "hitPointMm": (
            data["points"][index] + data["directions"][index] * distance
        ).tolist(),
        "normalDotRange": [
            float(data["minDots"][index]),
            float(data["maxDots"][index]),
        ],
    }
