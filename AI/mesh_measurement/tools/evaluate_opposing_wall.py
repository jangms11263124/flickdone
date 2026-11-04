"""Unapproved opposing-normal hypothesis: refined targets, no runtime policy change."""

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

import numpy as np
import trimesh

from mesh_measurement.dataset_evaluation import PREFIX, load_rows
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.measurement import (
    Limits,
    load_geometry_file,
    normalize_geometry_mm,
)
from mesh_measurement.wall_analysis import _inspect_wall, inspect_wall_file
from mesh_measurement.wall_settings import WallSettings
from tools.local_wall_review import compare
from tools.opposing_wall_fixtures import attached_tetrahedral_tip
from tools.opposing_wall_trace import LocalRayTrace, filtered_observation
from tools.probe_local_wall_edges import cases, prism
from tools.wall_probes import stepped_slab

THRESHOLDS = (-0.9, -0.7, -0.5, -0.2)


def profiles(result, trace):
    raw = result["localWallInspection"]
    records = {}
    for threshold in THRESHOLDS:
        if raw["allFaceProbesCompleted"] and trace.data is not None:
            observed = filtered_observation(trace, threshold)
        else:
            observed = {
                "state": raw["state"],
                "reasonCode": raw["reasonCode"],
                "minimumMm": None,
            }
        records[str(threshold)] = observed
    return records


def experiment_result(result, trace):
    data = trace.data
    return {
        "rawLocalState": "PROBED"
        if result["localWallInspection"]["allFaceProbesCompleted"]
        else result["localWallInspection"]["state"],
        "runtimeLocalState": result["localWallInspection"]["state"],
        "rawLocalReason": result["localWallInspection"]["reasonCode"],
        "rawLocalMm": result["localWallInspection"]["rawMinimumObservedMm"],
        "p01Mm": result["wallThicknessP01Mm"],
        "p01State": result["wallThicknessMeasurement"]["state"],
        "traceError": trace.error,
        "fallbackRays": data["fallbackRays"] if data else None,
        "ambiguousFallbackRays": data["ambiguousFallbackRays"] if data else None,
        "initialVsRefinedNormalChanged": int(
            np.count_nonzero(data["initialDots"] != data["maxDots"])
        )
        if data
        else None,
        "byThreshold": profiles(result, trace),
    }


def official_case(path, row, policy):
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    with LocalRayTrace() as trace:
        result = inspect_wall_file(path, "MM", path.with_suffix(".obj"))
    entry = experiment_result(result, trace)
    entry.update(
        file=path.name,
        category=row["category"],
        expectedOverall=row["expected_dfm"],
        sourceSha256=before,
        sourcePreserved=hashlib.sha256(path.read_bytes()).hexdigest() == before,
    )
    for observed in entry["byThreshold"].values():
        local = {
            **result["localWallInspection"],
            "state": observed["state"],
            "minimumObservedMm": observed["minimumMm"],
        }
        observed["comparison"] = compare(
            row, {**result, "localWallInspection": local}, policy
        )
    return entry


def synthetic_cases(dome):
    yield from cases(dome)
    tetra = trimesh.Trimesh(
        np.array([[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]]) * 0.1,
        [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]],
        process=False,
    )
    tetra.fix_normals()
    rotated = stepped_slab(0.001)
    rotated.apply_transform(trimesh.transformations.rotation_matrix(0.37, (1, 2, 3)))
    rotated.apply_translation((100, -300, 200))
    extras = [
        ("thin-0.3mm-plate", trimesh.creation.box(extents=(20, 20, 0.3))),
        ("thin-0.3mm-rib", prism([(0, 0), (0.3, 0), (0.3, 10), (0, 10)])),
        ("regular-tetra-small", tetra),
        ("attached-tetrahedral-tip", attached_tetrahedral_tip()),
        (
            "thin-faceted-tube",
            trimesh.creation.annulus(r_min=9.7, r_max=10, height=5, sections=48),
        ),
        ("rotated-unsampled-thin-step", rotated),
    ]
    for name, original in extras:
        mesh = original.copy()
        for level in range(2):
            yield name, level, original, mesh
            mesh = mesh.subdivide()


def summarize_official(report):
    rows = report["official"]
    report.update(executed=len(rows), unexecuted=report["planned"] - len(rows))
    report["completion"] = (
        "COMPLETE"
        if len(rows) == report["planned"] and not report.get("runError")
        else "INCOMPLETE"
    )
    report["summaries"] = {}
    for threshold in THRESHOLDS:
        key = str(threshold)
        report["summaries"][key] = {
            "wallVerdicts": dict(
                Counter(
                    r["byThreshold"][key]["comparison"]["proposedWallVerdict"]
                    for r in rows
                )
            ),
            "newFailCases": [
                r["file"]
                for r in rows
                if r["byThreshold"][key]["comparison"]["newFail"]
            ],
            "thinWallCases": sum(r["category"] == "dfm_thin_wall" for r in rows),
            "thinWallMatched": sum(
                r["byThreshold"][key]["comparison"]["thinWallReferenceMatched"] is True
                for r in rows
            ),
        }


def evaluate(archive_path, manifest_path, policy_path):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    policy = json.loads(policy_path.read_text(encoding="utf-8"))
    digest = hashlib.sha256(archive_path.read_bytes()).hexdigest()
    if digest != manifest["archiveSha256"]:
        raise ValueError("Archive hash mismatch")
    report = {
        "suite": "opposing-wall-hypothesis-refined-target-v1",
        "runAt": datetime.now(timezone.utc).isoformat(),
        "productionApproved": False,
        "runtimeCriterionChanged": False,
        "holdoutCases": 0,
        "planned": manifest["caseCount"],
        "official": [],
        "synthetic": [],
        "archiveSha256": digest,
        "policySha256": hashlib.sha256(policy_path.read_bytes()).hexdigest(),
        "tiePolicy": "All equal-distance recovered fallback normals must meet cutoff; unresolved tracing is unknown",
    }
    try:
        with (
            zipfile.ZipFile(archive_path) as archive,
            tempfile.TemporaryDirectory() as folder,
        ):
            for row in load_rows(archive, manifest):
                path = Path(folder) / row["file_name"]
                path.write_bytes(archive.read(PREFIX + "shapes/" + path.name))
                report["official"].append(official_case(path, row, policy))
            path = Path(folder) / "dome.stl"
            path.write_bytes(archive.read(PREFIX + "shapes/SHP-023_sphere.stl"))
            dome, _ = normalize_geometry_mm(load_geometry_file(path, "MM")[0], "MM")
            for name, level, original, mesh in synthetic_cases(dome):
                with LocalRayTrace() as trace:
                    result, _ = _inspect_wall(
                        mesh, "MM", WallSettings(), InspectionSettings(), Limits()
                    )
                entry = experiment_result(result, trace)
                entry.update(
                    case=name,
                    subdivision=level,
                    triangleCount=len(mesh.faces),
                    sameSurface=bool(
                        np.isclose(mesh.area, original.area, rtol=1e-12)
                        and np.isclose(mesh.volume, original.volume, rtol=1e-12)
                    ),
                )
                report["synthetic"].append(entry)
    except KeyboardInterrupt:
        report["runError"] = "INTERRUPTED"
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        report["runError"] = type(exc).__name__
    summarize_official(report)
    report["syntheticPlanned"] = 23
    report["syntheticExecuted"] = len(report["synthetic"])
    report["syntheticCompletion"] = (
        "COMPLETE" if len(report["synthetic"]) == 23 else "INCOMPLETE"
    )
    if report["syntheticCompletion"] != "COMPLETE":
        report["completion"] = "INCOMPLETE"
    report["sourceHashes"] = {
        str(p.relative_to(Path(__file__).resolve().parents[1])).replace(
            "\\", "/"
        ): hashlib.sha256(p.read_bytes()).hexdigest()
        for pattern in (
            "mesh_measurement/*.py",
            "tools/opposing_wall_trace.py",
            "tools/opposing_wall_fixtures.py",
            "tools/evaluate_opposing_wall.py",
        )
        for p in sorted(Path(__file__).resolve().parents[1].glob(pattern))
    }
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "tests/fixtures/official-dataset-v1.json",
    )
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output must be new")
    report = evaluate(args.archive, args.manifest, args.policy)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(
        json.dumps(
            {
                k: report[k]
                for k in ("completion", "executed", "syntheticExecuted", "summaries")
            }
        )
    )
    return (
        0
        if report["completion"] == "COMPLETE" and report["syntheticExecuted"] == 23
        else 1
    )


if __name__ == "__main__":
    raise SystemExit(main())
