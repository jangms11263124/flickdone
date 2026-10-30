"""Known synthetic local-wall probes; test agreement, never manufacturing accuracy."""

import argparse
from dataclasses import replace
import hashlib
import json
from pathlib import Path

import trimesh

from mesh_measurement.wall_analysis import inspect_wall_geometry
from mesh_measurement.wall_settings import WALL_VERSION, WallSettings
from tools.wall_probes import stepped_slab


def cases():
    settings = WallSettings()
    rows = []
    for width in (0.01, 0.001, 0.0001):
        for seed in (0, 17):
            rows.append(
                (
                    f"step-{width}-seed-{seed}",
                    stepped_slab(width),
                    "MM",
                    replace(settings, seed=seed),
                    0.3,
                    None,
                )
            )
    for value in (0.399, 0.4, 0.401, 0.599, 0.6, 0.601):
        rows.append(
            (
                f"plate-{value}",
                trimesh.creation.box(extents=(20, 30, value)),
                "MM",
                settings,
                value,
                None,
            )
        )
    original = stepped_slab(0.01)
    transformed = original.copy()
    transformed.apply_transform(
        trimesh.transformations.rotation_matrix(0.37, (1, 2, 3))
    )
    transformed.apply_translation((100, -300, 200))
    reordered = trimesh.Trimesh(
        vertices=original.vertices, faces=original.faces[::-1], process=False
    )
    for name, mesh in (
        ("transformed", transformed),
        ("subdivided", original.subdivide()),
        ("reordered", reordered),
    ):
        rows.append((name, mesh, "MM", settings, 0.3, None))
    inch = original.copy()
    inch.apply_scale(1 / 25.4)
    rows.append(("inch", inch, "INCH", settings, 0.3, None))
    rows.append(
        (
            "budget",
            original,
            "MM",
            replace(settings, local_max_faces=1),
            None,
            "LOCAL_WALL_FACE_LIMIT",
        )
    )
    first = trimesh.creation.box()
    second = first.copy()
    second.apply_translation((3, 0, 0))
    rows.append(
        (
            "multiple-shells",
            trimesh.util.concatenate((first, second)),
            "MM",
            settings,
            None,
            "MULTIPLE_SHELLS_UNSUPPORTED",
        )
    )
    rows.append(
        (
            "numeric-range",
            trimesh.creation.box(extents=(1000, 1000, 1)),
            "MM",
            settings,
            None,
            "NUMERIC_RANGE_UNSUPPORTED",
        )
    )
    return rows


def evaluate_case(row):
    name, mesh, unit, settings, expected, reason = row
    result = inspect_wall_geometry(mesh, unit, wall_settings=settings)
    local = result["localWallInspection"]
    value = local["minimumObservedMm"]
    if expected is None:
        matched = value is None and local["reasonCode"] == reason
    else:
        matched = value is not None and abs(value - expected) <= 1e-8
    return {
        "case": name,
        "expectedLocalMm": expected,
        "minimumObservedMm": value,
        "p01Mm": result["wallThicknessP01Mm"],
        "areaSampleMinMm": result["wallThicknessMeasurement"]["evidence"][
            "sampleMinMm"
        ],
        "localInspection": local,
        "wallSafetyComplete": result["wallSafetyComplete"],
        "quoteReady": result["quoteReady"],
        "testPassed": matched
        and not local["globalCoverageVerified"]
        and not result["wallSafetyComplete"]
        and not result["quoteReady"],
    }


def evaluate(rows):
    if not rows:
        raise ValueError("At least one case is required")
    results = []
    try:
        for row in rows:
            results.append(evaluate_case(row))
    except KeyboardInterrupt:
        pass
    complete = len(results) == len(rows)
    return {
        "suite": "local-wall-analytic-v1",
        "analyzerVersion": WALL_VERSION,
        "planned": len(rows),
        "executed": len(results),
        "unexecuted": len(rows) - len(results),
        "testPassed": sum(row["testPassed"] for row in results),
        "completion": "COMPLETE" if complete else "INCOMPLETE",
        "testAgreementRate": sum(row["testPassed"] for row in results) / len(rows)
        if complete
        else None,
        "absoluteToleranceMm": 1e-8,
        "toleranceTeamApproved": False,
        "scope": "Known synthetic values and unknown handling; no BE or manufacturing verdict",
        "holdoutCases": 0,
        "manufacturingAccuracyVerified": False,
        "backendContractImplemented": False,
        "results": results,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output must be new")
    report = evaluate(cases())
    module = Path(__file__).resolve().parents[1] / "mesh_measurement"
    report["sourceSha256"] = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(module.glob("*.py"))
    }
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(
        json.dumps(
            {
                key: report[key]
                for key in ("planned", "executed", "testPassed", "completion")
            }
        )
    )
    return 0 if report["testPassed"] == report["planned"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
