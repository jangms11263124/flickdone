"""Offline official-data feature observations; labels are scoring inputs only."""

import argparse
import csv
import hashlib
import json
from pathlib import Path
import time

from mesh_measurement.feature_analysis import inspect_feature_file
from mesh_measurement.feature_settings import FEATURE_VERSION


def evaluate(dataset):
    metadata = dataset / "shapes_metadata.csv"
    rows = list(csv.DictReader(metadata.read_text(encoding="utf-8-sig").splitlines()))
    results = []
    for row in rows:
        path = dataset / "shapes" / row["file_name"]
        before = hashlib.sha256(path.read_bytes()).hexdigest()
        result = inspect_feature_file(path, "MM")
        # The engine has already finished. Only now read the reference dimensions.
        expected = (
            float(row["design_min_feature_mm"])
            if row["design_min_feature_mm"]
            else None
        )
        observed = result["minimumAttachedFeatureMm"]
        results.append(
            {
                "shapeId": row["shape_id"],
                "category": row["category"],
                "expectedOverallDfm": row["expected_dfm"],
                "referenceFeatureMm": expected,
                "observedFeatureMm": observed,
                "minimumCapSizeMm": result["minimumObservedFeatureMm"],
                "attachedObservationCount": result["attachedObservationCount"],
                "absenceProfileCandidate": result["absenceProfileCandidate"],
                "absoluteDifferenceMm": abs(observed - expected)
                if observed is not None and expected is not None
                else None,
                "observationState": result["observationState"],
                "reasonCode": result["reasonCode"],
                "observationCount": len(result["observations"]),
                "witness": min(
                    (
                        x
                        for x in result["observations"]
                        if x["attachment"]["state"] == "ATTACHED_PRISM"
                    ),
                    key=lambda x: x["thicknessMm"],
                )
                if observed is not None
                else None,
                "measurementStatus": result["measurementStatus"],
                "settingsHash": result["settingsHash"],
                "sourceSha256": before,
                "sourcePreserved": before
                == hashlib.sha256(path.read_bytes()).hexdigest(),
                "elapsedSeconds": result["elapsedSeconds"],
            }
        )
    return {
        "suite": "110-official-attached-observations-v2",
        "analyzerVersion": FEATURE_VERSION,
        "measurementDefinition": "CONVEX_MIN_CALIPER_WIDTH",
        "referenceComparisonNote": (
            "Dataset design values are preserved verbatim. A faceted pin's design "
            "circumdiameter is not its minimum caliper width; absoluteDifferenceMm "
            "is a raw reference difference, not an accuracy or DFM pass metric."
        ),
        "metadataSha256": hashlib.sha256(metadata.read_bytes()).hexdigest(),
        "planned": len(rows),
        "executed": len(results),
        "unexecuted": len(rows) - len(results),
        "completion": "COMPLETE" if len(rows) == len(results) else "PARTIAL",
        "fullDfmAccuracy": None,
        "globalFeatureValidationComplete": False,
        "results": results,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("output must be a new file; preserve historical evidence")
    start = time.monotonic()
    report = evaluate(args.dataset)
    report["elapsedSeconds"] = time.monotonic() - start
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    print(
        json.dumps(
            {
                k: report[k]
                for k in ("planned", "executed", "completion", "elapsedSeconds")
            }
        )
    )


if __name__ == "__main__":
    main()
