"""108 analytic boundary probes and official design-wall reference comparisons."""

import argparse
from collections import Counter
from dataclasses import replace
from datetime import datetime, timezone
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import tempfile
import time
import zipfile

import trimesh

from mesh_measurement.dataset_evaluation import PREFIX, load_rows
from mesh_measurement.measurement import (
    MeasurementError,
    load_geometry_file,
    normalize_geometry_mm,
)
from mesh_measurement.wall_analysis import inspect_wall_file, inspect_wall_geometry
from mesh_measurement.wall_settings import WALL_VERSION, WallSettings
from tools.faceted_wall_reference import parallel_side_reference
from tools.wall_probes import stepped_slab


def _plate_boundary_case(settings, boundary, delta, seed):
    expected = boundary + delta
    result = inspect_wall_geometry(
        trimesh.creation.box(extents=(20, 30, expected)),
        "MM",
        wall_settings=replace(settings, seed=seed),
    )
    measured = result["wallThicknessP01Mm"]
    return {
        "kind": "analytic-plate-boundary",
        "boundaryMm": boundary,
        "expectedMm": expected,
        "seed": seed,
        "sampleCount": settings.sample_count,
        "measuredMm": measured,
        "absoluteErrorMm": abs(measured - expected) if measured is not None else None,
        "passed": measured is not None and abs(measured - expected) <= 1e-9,
    }


def _plate_density_cases(settings):
    cases = []
    for count in (1024, 8192, 32768):
        result = inspect_wall_geometry(
            trimesh.creation.box(extents=(20, 30, 0.5)),
            "MM",
            wall_settings=replace(settings, sample_count=count),
        )
        measured = result["wallThicknessP01Mm"]
        cases.append(
            {
                "kind": "analytic-plate-sample-density",
                "sampleCount": count,
                "expectedMm": 0.5,
                "measuredMm": measured,
                "absoluteErrorMm": abs(measured - 0.5)
                if measured is not None
                else None,
                "passed": measured is not None and abs(measured - 0.5) <= 1e-9,
            }
        )
    return cases


def _connected_step_cases(settings):
    cases = []
    for width, expected in ((10.0, 0.3), (0.01, 1.0)):
        for seed in (0, 1, 2):
            result = inspect_wall_geometry(
                stepped_slab(width), "MM", wall_settings=replace(settings, seed=seed)
            )
            measured = result["wallThicknessP01Mm"]
            cases.append(
                {
                    "kind": "analytic-connected-step",
                    "thinWidthMm": width,
                    "knownMinimumMm": 0.3,
                    "expectedMm": expected,
                    "seed": seed,
                    "measuredMm": measured,
                    "sampleMinMm": result["wallThicknessMeasurement"]["evidence"][
                        "sampleMinMm"
                    ],
                    "passed": measured is not None and abs(measured - expected) <= 1e-9,
                }
            )
    return cases


def analytic_cases():
    settings = WallSettings()
    cases = [
        _plate_boundary_case(settings, boundary, delta, seed)
        for boundary in (0.4, 0.6, 0.8, 1.0)
        for delta in (-0.001, 0, 0.001)
        for seed in (0, 1, 2)
    ]
    cases.extend(_plate_density_cases(settings))
    cases.extend(_connected_step_cases(settings))
    return cases


def official_cases(archive_path, manifest_path):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    report = {
        "planned": manifest["caseCount"],
        "results": [],
        "archiveSha256": None,
        "manifestSha256": hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
        "referenceToleranceMm": 0.001,
        "referenceToleranceTeamApproved": False,
        "referenceMeaning": "design_min_wall_mm is a design reference, not an independent surface-P01 truth",
    }
    try:
        report["archiveSha256"] = hashlib.sha256(archive_path.read_bytes()).hexdigest()
        if report["archiveSha256"] != manifest["archiveSha256"]:
            raise ValueError("Archive hash mismatch")
        with (
            zipfile.ZipFile(archive_path) as archive,
            tempfile.TemporaryDirectory() as folder,
        ):
            for row in load_rows(archive, manifest):
                path = Path(folder) / row["file_name"]
                data = archive.read(PREFIX + "shapes/" + path.name)
                path.write_bytes(data)
                entry = _measure_official(path, row)
                entry["sourcePreserved"] = path.read_bytes() == data
                report["results"].append(entry)
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        report["runError"] = type(exc).__name__
    executed = len(report["results"])
    complete = executed == report["planned"] and "runError" not in report
    references = [r for r in report["results"] if r["designReferenceMm"] is not None]
    probes = [
        r["geometricReferenceProbe"]
        for r in report["results"]
        if "geometricReferenceProbe" in r
    ]
    report.update(
        executed=executed,
        unexecuted=report["planned"] - executed,
        completion="COMPLETE" if complete else "INCOMPLETE",
        measured=sum(r.get("state") == "MEASURED" for r in report["results"]),
        states=dict(Counter(r.get("state", "ERROR") for r in report["results"])),
        reasonCounts=dict(
            Counter(
                r.get("reasonCode") for r in report["results"] if r.get("reasonCode")
            )
        ),
        referenceCases=len(references),
        referenceMeasured=sum(r.get("measuredMm") is not None for r in references),
        referenceUnavailable=sum(r.get("measuredMm") is None for r in references),
        nominalReferenceDifferent=sum(
            r.get("measuredMm") is not None and r["referencePassed"] is False
            for r in references
        ),
        referencePassed=sum(r["referencePassed"] is True for r in references),
        referenceFailed=sum(r["referencePassed"] is False for r in references),
        referenceAgreementRate=(
            sum(r["referencePassed"] is True for r in references) / len(references)
        )
        if complete and references
        else None,
        globalDfmAccuracy=None,
        geometricProbeCases=len(probes),
        geometricProbePassed=sum(p.get("passed") is True for p in probes),
        geometricProbeFailed=sum(p.get("passed") is not True for p in probes),
    )
    return report


def _measure_official(path, row):
    reference = float(row["design_min_wall_mm"]) if row["design_min_wall_mm"] else None
    entry = {
        "file": path.name,
        "category": row["category"],
        "designReferenceMm": reference,
        "referencePassed": None,
    }
    try:
        result = inspect_wall_file(path, "MM", path.with_suffix(".obj"))
        record = result["wallThicknessMeasurement"]
        measured = result["wallThicknessP01Mm"]
        entry.update(
            state=record["state"],
            reasonCode=record["reasonCode"],
            measuredMm=measured,
            measuredTarget=result["measuredTarget"],
            evidence=record["evidence"],
            localWallInspection=result["localWallInspection"],
        )
        if reference is not None:
            entry["absoluteErrorMm"] = (
                abs(measured - reference) if measured is not None else None
            )
            entry["referencePassed"] = (
                measured is not None and abs(measured - reference) <= 0.001
            )
        if row["category"] in ("knob_cap", "tube"):
            entry["geometricReferenceProbe"] = _geometric_probe(path, measured)
    except MeasurementError as exc:
        entry.update(state="ERROR", reasonCode=exc.code)
        if reference is not None:
            entry["referencePassed"] = False
    return entry


def _geometric_probe(path, measured):
    try:
        geometry, _ = load_geometry_file(path, "MM")
        mesh, _ = normalize_geometry_mm(geometry, "MM")
        reference = parallel_side_reference(mesh)
        reference["comparisonToleranceMm"] = 0.00001
        reference["absoluteErrorMm"] = (
            abs(measured - reference["referenceMm"]) if measured is not None else None
        )
        reference["passed"] = (
            measured is not None and reference["absoluteErrorMm"] <= 0.00001
        )
        return reference
    except ValueError as exc:
        return {"passed": False, "reasonCode": str(exc)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "tests/fixtures/official-dataset-v1.json",
    )
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output must be new; archived evidence is preserved")
    started = time.perf_counter()
    analytic = analytic_cases()
    official = official_cases(args.archive, args.manifest)
    module = Path(__file__).resolve().parents[1] / "mesh_measurement"
    report = {
        "suite": "wall-reference-and-analytic-v1",
        "runAt": datetime.now(timezone.utc).isoformat(),
        "analyzerVersion": WALL_VERSION,
        "sourceHashes": {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(module.glob("*.py"))
        },
        "dependencyVersions": {
            name: version(name) for name in ("numpy", "trimesh", "open3d")
        },
        "analytic": {
            "planned": 45,
            "executed": len(analytic),
            "passed": sum(r["passed"] for r in analytic),
            "results": analytic,
        },
        "official": official,
        "elapsedSeconds": time.perf_counter() - started,
        "holdoutCases": 0,
        "manufacturingAccuracyVerified": False,
        "workerIntegrationVerified": False,
    }
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, allow_nan=False, indent=2)
        stream.write("\n")
    print(
        json.dumps(
            {
                "analyticPassed": report["analytic"]["passed"],
                **{
                    k: official[k]
                    for k in (
                        "planned",
                        "executed",
                        "completion",
                        "states",
                        "referenceCases",
                        "referencePassed",
                        "referenceFailed",
                    )
                },
            }
        )
    )
    return (
        0
        if all(r["passed"] for r in analytic)
        and official["completion"] == "COMPLETE"
        and official["referenceFailed"] == 0
        else 1
    )


if __name__ == "__main__":
    raise SystemExit(main())
