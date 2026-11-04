"""Pinned 100-file wall evidence table for BE review; gold stays outside runtime."""

import argparse
import csv
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tempfile
import time
import zipfile

from mesh_measurement.dataset_evaluation import PREFIX, load_rows
from mesh_measurement.wall_analysis import inspect_wall_file
from mesh_measurement.wall_settings import WALL_VERSION
from tools.local_wall_review import compare_be_reply, compare_provisional, summarize


def measure(path, row, policy, be_reply=False):
    started = time.perf_counter()
    source = path.read_bytes()
    result = inspect_wall_file(path, "MM", path.with_suffix(".obj"))
    return {
        "file": path.name,
        "category": row["category"],
        "expectedOverallDfm": row["expected_dfm"],
        "expectedOverallReason": row["expected_dfm_reason"],
        "designWallMm": float(row["design_min_wall_mm"])
        if row["design_min_wall_mm"]
        else None,
        "material": row["recommended_material"],
        "sourceSha256": result["sourceSha256"],
        "sourcePreserved": path.read_bytes() == source,
        "settingsHash": result["settingsHash"],
        "triangleCount": result["triangleCount"],
        "measuredTarget": result["measuredTarget"],
        "repairStatus": result["repairStatus"],
        "p01Mm": result["wallThicknessP01Mm"],
        "p01State": result["wallThicknessMeasurement"]["state"],
        "p01Reason": result["wallThicknessMeasurement"]["reasonCode"],
        "local": result["localWallInspection"],
        "comparison": (compare_be_reply if be_reply else compare_provisional)(
            row, result, policy
        ),
        "totalSeconds": time.perf_counter() - started,
    }


def evaluate(archive_path, manifest_path, policy_path, be_reply=False):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    policy = json.loads(policy_path.read_text(encoding="utf-8"))
    digest = hashlib.sha256(archive_path.read_bytes()).hexdigest()
    if digest != manifest["archiveSha256"]:
        raise ValueError("Archive hash mismatch")
    report = {
        "suite": "official-provisional-opposing-wall-guard-v1",
        "runAt": datetime.now(timezone.utc).isoformat(),
        "analyzerVersion": WALL_VERSION,
        "comparisonContract": "BE_REPLY_20261030"
        if be_reply
        else "PROVISIONAL_20261029",
        "archiveSha256": digest,
        "manifestSha256": hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
        "policySha256": hashlib.sha256(policy_path.read_bytes()).hexdigest(),
        "policyVersion": policy["policy_version"],
        "planned": manifest["caseCount"],
        "results": [],
        "sourceHashes": {
            str(p.relative_to(Path(__file__).resolve().parents[1])).replace(
                "\\", "/"
            ): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(
                Path(__file__).resolve().parents[1].glob("mesh_measurement/*.py")
            )
        },
        "evaluatorHashes": {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in (Path(__file__), Path(__file__).with_name("local_wall_review.py"))
        },
        "scope": "Measurement and proposed wall-only comparison, not BE execution or whole DFM accuracy",
    }
    try:
        with (
            zipfile.ZipFile(archive_path) as archive,
            tempfile.TemporaryDirectory() as folder,
        ):
            for row in load_rows(archive, manifest):
                path = Path(folder) / row["file_name"]
                path.write_bytes(archive.read(PREFIX + "shapes/" + path.name))
                report["results"].append(measure(path, row, policy, be_reply))
    except KeyboardInterrupt:
        report["runError"] = "INTERRUPTED"
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        report["runError"] = type(exc).__name__
    summarize(report)
    if be_reply:
        report["reviewReasonCounts"] = {
            reason: sum(
                reason in r["comparison"]["reviewReasons"] for r in report["results"]
            )
            for reason in ("DFM_FAIL", "ANALYSIS_FAILED", "MIN_WALL_UNCERTAIN")
        }
    return report


def write_csv(path, report):
    fields = [
        "file",
        "category",
        "expectedOverallDfm",
        "material",
        "p01Mm",
        "localMm",
        "rawLocalMm",
        "excludedMm",
        "localState",
        "localReason",
        "p01OnlyVerdict",
        "candidateWallVerdict",
        "unfilteredWallVerdict",
        "requiresReview",
        "reviewReason",
        "proposedWallVerdict",
        "newFail",
        "totalSeconds",
    ]
    if report.get("comparisonContract") == "BE_REPLY_20261030":
        fields.extend(("analysisIncomplete", "reviewReasons", "quoteStateReference"))
    with path.open("x", newline="", encoding="utf-8-sig") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        for row in report["results"]:
            data = {key: row[key] for key in fields if key in row}
            data.update(
                localMm=row["local"]["minimumObservedMm"],
                localState=row["local"]["state"],
                localReason=row["local"]["reasonCode"],
                rawLocalMm=row["local"]["rawMinimumObservedMm"],
                excludedMm=(row["local"]["excludedObservation"] or {}).get("minimumMm"),
            )
            data.update(
                {
                    key: row["comparison"][key]
                    for key in (
                        "p01OnlyVerdict",
                        "proposedWallVerdict",
                        "newFail",
                        "candidateWallVerdict",
                        "unfilteredWallVerdict",
                        "requiresReview",
                        "reviewReason",
                    )
                }
            )
            if "reviewReasons" in fields:
                data.update(
                    {
                        key: row["comparison"][key]
                        for key in (
                            "analysisIncomplete",
                            "reviewReasons",
                            "quoteStateReference",
                        )
                    }
                )
            writer.writerow(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--policy", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--csv", type=Path, required=True)
    parser.add_argument(
        "--be-reply",
        action="store_true",
        help="Use 10/30 BE reply reference without changing archived reports",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path(__file__).resolve().parents[1]
        / "tests/fixtures/official-dataset-v1.json",
    )
    args = parser.parse_args()
    if (
        args.output.exists()
        or args.csv.exists()
        or args.output.resolve() == args.csv.resolve()
    ):
        parser.error("Outputs must be new and distinct; archived evidence is preserved")
    report = evaluate(args.archive, args.manifest, args.policy, args.be_reply)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write("\n")
    write_csv(args.csv, report)
    print(
        json.dumps(
            {
                k: v
                for k, v in report.items()
                if k not in ("results", "sourceHashes", "evaluatorHashes")
            }
        )
    )
    return 0 if report["completion"] == "COMPLETE" else 1


if __name__ == "__main__":
    raise SystemExit(main())
