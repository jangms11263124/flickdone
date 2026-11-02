"""Official fixture and analytic topology checks, separate from full DFM scoring."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import time

import trimesh

from mesh_measurement.cavity_analysis import (
    inspect_cavity_file,
    inspect_cavity_geometry,
)
from mesh_measurement.cavity_settings import CAVITY_VERSION, CavitySettings
from tools.cavity_fixtures import (
    closed_box,
    cup,
    island_in_cavity,
    two_cavities,
    vented_housing,
)
from tools.cavity_rule_preview import preview_cavity_rule


def synthetic_cases():
    items = [
        ("solid", trimesh.creation.box(), False, CavitySettings()),
        ("sealed-box", closed_box(), True, CavitySettings()),
        ("open-cup", cup(), False, CavitySettings()),
        ("drain-0.2mm", vented_housing(0.2), False, CavitySettings()),
        ("drain-0.001mm", vented_housing(0.001), False, CavitySettings()),
        ("two-voids", two_cavities(), True, CavitySettings()),
        ("island-in-void", island_in_cavity(), True, CavitySettings()),
        ("same-orientation", closed_box(inner_outward=True), None, CavitySettings()),
        ("near-coincident", closed_box(inner_extent=6 - 1e-6), None, CavitySettings()),
        ("face-limit", closed_box(), None, CavitySettings(max_triangles=1)),
        ("shell-limit", closed_box(), None, CavitySettings(max_shells=1)),
    ]
    a, b = trimesh.creation.box(), trimesh.creation.box()
    b.apply_translation([3, 0, 0])
    items.append(
        (
            "two-disjoint-parts",
            trimesh.util.concatenate((a, b)),
            False,
            CavitySettings(),
        )
    )
    for turn in range(3):
        target = closed_box()
        target.apply_transform(
            trimesh.transformations.rotation_matrix(turn * 0.57, [1, 2, 3])
        )
        target.apply_translation([turn * 4, turn * 2, -turn])
        items.append((f"sealed-rotated-{turn}", target, True, CavitySettings()))
    return items


def evaluate(dataset, policy):
    metadata = dataset / "shapes_metadata.csv"
    manifest = json.loads(
        (
            Path(__file__).resolve().parents[1]
            / "tests/fixtures/official-dataset-v1.json"
        ).read_text(encoding="utf-8")
    )
    if hashlib.sha256(metadata.read_bytes()).hexdigest() != manifest["metadataSha256"]:
        raise ValueError("Official metadata hash mismatch")
    source = list(csv.DictReader(metadata.read_text(encoding="utf-8-sig").splitlines()))
    rows = []
    for row in source:
        path = dataset / "shapes" / row["file_name"]
        before = hashlib.sha256(path.read_bytes()).hexdigest()
        result = inspect_cavity_file(path, "MM")
        rows.append(
            {
                "shapeId": row["shape_id"],
                "category": row["category"],
                "expectedOverallDfm": row["expected_dfm"],
                "officialCavityPositiveLabel": row["category"] == "dfm_sealed_cavity",
                "state": result["state"],
                "reasonCode": result["reasonCode"],
                "hasEnclosedCavity": result["hasEnclosedCavity"],
                "cavityCount": result["cavityCount"],
                "shells": result["shells"],
                "containmentEvidence": result["containmentEvidence"],
                "rulePreview": preview_cavity_rule(result, policy),
                "quoteReady": result["quoteReady"],
                "settingsHash": result["settingsHash"],
                "sourceSha256": before,
                "sourcePreserved": before
                == hashlib.sha256(path.read_bytes()).hexdigest(),
                "elapsedSeconds": result["elapsedSeconds"],
            }
        )
    synthetic = []
    for name, mesh, expected, settings in synthetic_cases():
        result = inspect_cavity_geometry(mesh, "MM", settings)
        valid = result["hasEnclosedCavity"] is expected and (
            result["state"] == "MEASURED"
            if expected is not None
            else result["state"] != "MEASURED"
        )
        synthetic.append(
            {
                "case": name,
                "expected": expected,
                "passed": valid,
                "state": result["state"],
                "reasonCode": result["reasonCode"],
                "hasEnclosedCavity": result["hasEnclosedCavity"],
                "cavityCount": result["cavityCount"],
                "elapsedSeconds": result["elapsedSeconds"],
            }
        )
    return {
        "suite": "111-official-and-topology-v1",
        "analyzerVersion": CAVITY_VERSION,
        "metadataSha256": hashlib.sha256(metadata.read_bytes()).hexdigest(),
        "planned": len(source),
        "executed": len(rows),
        "unexecuted": len(source) - len(rows),
        "completion": "COMPLETE" if len(rows) == len(source) else "PARTIAL",
        "officialCavityPositiveCases": sum(
            r["officialCavityPositiveLabel"] for r in rows
        ),
        "officialCavityPositivesDetected": sum(
            r["officialCavityPositiveLabel"] and r["hasEnclosedCavity"] is True
            for r in rows
        ),
        "unlabelledPositiveShapeIds": [
            r["shapeId"]
            for r in rows
            if not r["officialCavityPositiveLabel"] and r["hasEnclosedCavity"] is True
        ],
        "fullDfmAccuracy": None,
        "synthetic": synthetic,
        "results": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("output must be new; preserve older evidence")
    start = time.monotonic()
    report = evaluate(args.dataset, json.loads(args.policy.read_text(encoding="utf-8")))
    report["elapsedSeconds"] = time.monotonic() - start
    peak = Path("/sys/fs/cgroup/memory.peak")
    report["containerMemoryPeakBytes"] = (
        int(peak.read_text()) if peak.exists() else None
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    print(
        json.dumps(
            {
                k: report[k]
                for k in (
                    "planned",
                    "executed",
                    "completion",
                    "officialCavityPositivesDetected",
                    "elapsedSeconds",
                )
            }
        )
    )
    success = (
        report["completion"] == "COMPLETE"
        and report["officialCavityPositivesDetected"]
        == report["officialCavityPositiveCases"]
        and all(row["sourcePreserved"] for row in report["results"])
        and all(row["passed"] for row in report["synthetic"])
    )
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())
