"""114: official 100 parity of analyzer features vs the shape table BE imports.

print_history features come from shapes_metadata.csv; new quotes will use the
analyzer. Both must agree within the table's displayed precision, otherwise the
same shape would land on different vectors.
"""

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

from mesh_measurement.dataset_evaluation import PREFIX, load_rows, reference_tolerance
from mesh_measurement.inspection import inspect_file
from mesh_measurement.shape_features import FEATURE_KEYS, shape_features

# CSV column -> (feature key, unit scale to the BE mm unit)
COLUMNS = {
    "bbox_x_mm": ("bboxXMm", 1),
    "bbox_y_mm": ("bboxYMm", 1),
    "bbox_z_mm": ("bboxZMm", 1),
    "volume_cm3": ("volumeMm3", 1000),
    "surface_area_cm2": ("surfaceAreaMm2", 100),
    "overhang_ratio": ("overhangRatio", 1),
}


def compare(row, features):
    if not row["volume_cm3"]:
        # Broken meshes have no table features; a repaired analyzer value is not comparable.
        return {"expected": "NO_TABLE_FEATURES", "passed": None}
    if features is None:
        return {"expected": "TABLE_FEATURES", "passed": False}
    checks = {}
    for column, (key, scale) in COLUMNS.items():
        expected = float(row[column]) * scale
        tolerance = reference_tolerance(row[column], scale)
        checks[key] = {
            "actual": features[key],
            "expected": expected,
            "tolerance": tolerance,
            "passed": abs(features[key] - expected) <= tolerance,
        }
    return {
        "expected": "TABLE_FEATURES",
        "checks": checks,
        "passed": all(c["passed"] for c in checks.values()),
    }


def evaluate(archive_path, manifest_path):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    digest = hashlib.sha256(archive_path.read_bytes()).hexdigest()
    if digest != manifest["archiveSha256"]:
        raise ValueError("Archive hash mismatch")
    results = []
    with zipfile.ZipFile(archive_path) as archive, tempfile.TemporaryDirectory() as d:
        for row in load_rows(archive, manifest):
            path = Path(d) / row["file_name"]
            path.write_bytes(archive.read(PREFIX + "shapes/" + path.name))
            result = inspect_file(path, "MM", path.with_suffix(".obj"))
            features = shape_features(result)
            results.append(
                {
                    "file": path.name,
                    "category": row["category"],
                    "repairStatus": result["repairStatus"],
                    "features": features,
                    **compare(row, features),
                }
            )
    return {
        "suite": "114-official-shape-feature-parity-v1",
        "runAt": datetime.now(timezone.utc).isoformat(),
        "archiveSha256": digest,
        "featureKeys": list(FEATURE_KEYS),
        "planned": manifest["caseCount"],
        "executed": len(results),
        "compared": sum(r["passed"] is not None for r in results),
        "passed": sum(r["passed"] is True for r in results),
        "analyzerFeaturesMissing": [
            r["file"] for r in results if r["passed"] is False and not r["features"]
        ],
        "valueMismatch": [
            r["file"] for r in results if r["passed"] is False and r["features"]
        ],
        "notComparable": [r["file"] for r in results if r["passed"] is None],
        "results": results,
        "scope": "Feature parity with the shape table only, not RAG accuracy",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "tests/fixtures/official-dataset-v1.json",
    )
    args = parser.parse_args()
    report = evaluate(args.archive, args.manifest)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    print(
        json.dumps(
            {k: v for k, v in report.items() if k != "results"}, ensure_ascii=False
        )
    )


if __name__ == "__main__":
    main()
