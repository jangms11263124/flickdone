"""Evaluate supplied analytic/complex cases; reference labels stay outside runtime.

The source package is external and is never modified. This reports agreement
with supplied references, not independent manufacturing accuracy or new holdout.
"""

import argparse
import hashlib
import json
from pathlib import Path
import time

import numpy as np

from mesh_measurement.inspection_settings import (
    INSPECTOR_VERSION,
    InspectionSettings,
    settings_hash,
)
from mesh_measurement.measurement import (
    Limits,
    load_geometry_file,
    normalize_geometry_mm,
)
from mesh_measurement.mesh_diagnostics import geometry_backend
from mesh_measurement.spatial_intersections import check_spatial_intersection


def evaluate(package, output):
    if output.exists():
        raise ValueError("Output must be new; archived evidence is preserved")
    case_root = package / "workspace/output/mesh_protocol_v2/20261015T033852Z_460de5"
    gold = json.loads((case_root / "_sealed/gold.json").read_text(encoding="utf-8"))
    public = json.loads((case_root / "cases.json").read_text(encoding="utf-8"))
    wanted = [row for row in public if row["suite"] in ("analytic", "holdout")]
    if not wanted:
        raise ValueError("No analytic or holdout evaluation cases")
    references = {row["case_id"]: row for row in gold}
    settings = InspectionSettings()
    record = {
        "analyzerVersion": INSPECTOR_VERSION,
        "settingsHash": settings_hash(settings, Limits()),
        "planned": len(wanted),
        "executed": 0,
        "unexecuted": len(wanted),
        "completion": "INCOMPLETE",
        "referenceAgreement": None,
        "sourceHashes": {},
        "results": [],
        "scope": "Self-intersection only; existing supplied analytic/public references; no new holdout or manufacturing approval",
    }
    root = Path(__file__).resolve().parents[1]
    record["sourceHashes"] = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in (root / "mesh_measurement").glob("*.py")
    }
    for row in wanted:
        entry = _evaluate_case(case_root, row, references[row["case_id"]], settings)
        record["results"].append(entry)
        record["executed"] += 1
        record["unexecuted"] -= 1
        _write_report(output, record)
        print(json.dumps(entry), flush=True)
    _complete_summary(record)
    _write_report(output, record)
    return record


def _reference_result(prediction, reference):
    expected = reference["references"].get("self_intersecting")
    evaluated = prediction is not None and type(expected) is bool
    return {
        "expected": expected,
        "evaluated": evaluated,
        "matched": prediction == expected if evaluated else None,
    }


def _evaluate_case(case_root, row, reference, settings):
    name = row["case_id"]
    path = case_root / "inputs" / f"{name}.stl"
    entry = {"id": name, "suite": row["suite"], "state": "ERROR"}
    started = time.perf_counter()
    try:
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest != reference["sha256"]:
            raise ValueError("INPUT_HASH_MISMATCH")
        geometry, _ = load_geometry_file(path, "MM")
        mesh, _ = normalize_geometry_mm(geometry, "MM")
        prediction, evidence = check_spatial_intersection(
            np.asarray(mesh.vertices),
            np.asarray(mesh.faces),
            geometry_backend(),
            settings,
        )
        entry.update(
            sha256=digest,
            faces=len(mesh.faces),
            prediction=prediction,
            **_reference_result(prediction, reference),
            state=evidence["state"],
            evidence=evidence,
        )
    except (ValueError, OSError) as exc:
        entry["errorType"] = type(exc).__name__
    entry["fileAndCoreSeconds"] = time.perf_counter() - started
    return entry


def _complete_summary(record):
    record["completion"] = "COMPLETE"
    evaluated = [r for r in record["results"] if r.get("evaluated")]
    record["evaluated"] = len(evaluated)
    record["unevaluated"] = record["planned"] - len(evaluated)
    record["matched"] = sum(r["matched"] for r in evaluated)
    record["falsePositives"] = sum(
        r["prediction"] is True and r["expected"] is False for r in evaluated
    )
    record["falseNegatives"] = sum(
        r["prediction"] is False and r["expected"] is True for r in evaluated
    )
    record["referenceAgreement"] = (
        record["matched"] / record["planned"]
        if len(evaluated) == record["planned"]
        else None
    )


def _write_report(output, record):
    output.write_text(
        json.dumps(record, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = evaluate(args.package, args.output)
    raise SystemExit(
        0 if report["evaluated"] == report["matched"] == report["planned"] else 1
    )
