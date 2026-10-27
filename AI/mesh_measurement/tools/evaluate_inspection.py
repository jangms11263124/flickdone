"""Official-100 inspection consistency, not a DFM accuracy or repair-truth score."""

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import tempfile
import time
import zipfile

from mesh_measurement.dataset_evaluation import PREFIX, load_rows, numeric_check
from mesh_measurement.inspection import inspect_file
from mesh_measurement.inspection_settings import (
    INSPECTOR_VERSION,
    InspectionSettings,
    settings_hash,
)
from mesh_measurement.measurement import Limits, MeasurementError
from mesh_measurement.orientations import ORIENTATIONS


def check_result(result, row, source_sha, folder):
    checks = {
        "sourcePreserved": result["sourceSha256"] == source_sha,
        "originalWatertightMatchesCsv": result["isWatertight"]
        == (row["is_watertight"] == "True"),
        "noQuoteApproval": result["quoteReady"] is False,
        "diagnosticsComplete": result["diagnosticsComplete"] is True,
    }
    failed = result["repairStatus"] == "FAILED"
    if failed or not result["diagnosticsComplete"]:
        checks["failureWithholdsMeasurements"] = (
            result["volumeMm3"] is None
            and result["overhangRatio"] is None
            and result["orientations"] == []
        )
    else:
        directions = result["orientations"]
        checks["sixDirections"] = len(directions) == 6
        original = list(result["bboxMm"].values())
        checks["exactBboxPermutations"] = all(
            item["code"] == code
            and list(item["bboxMm"].values()) == [original[i] for i in axes]
            for item, (code, axes, _) in zip(directions, ORIENTATIONS)
        )
        checks["overhangRange"] = all(
            0 <= item["overhangRatio"] <= 1 for item in directions
        )
        checks["originalOverhangMatches"] = (
            result["overhangRatio"] == directions[0]["overhangRatio"]
        )
        checks["overhangMatchesCsvRounding"] = numeric_check(
            result["overhangRatio"], row["overhang_ratio"], maximum_step="0.001"
        )["passed"]
    if result["outputRequired"]:
        artifact = result["outputArtifact"]
        checks["outputMmHash"] = (
            artifact["unit"] == "MM"
            and hashlib.sha256((folder / artifact["fileName"]).read_bytes()).hexdigest()
            == artifact["sha256"]
        )
    return checks


def evaluate(archive_path, manifest_path):
    started = time.perf_counter()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    settings, limits = InspectionSettings(), Limits()
    module = Path(__file__).resolve().parents[1] / "mesh_measurement"
    report = {
        "suite": "official-100-inspection-consistency-v1",
        "runAt": datetime.now(timezone.utc).isoformat(),
        "analyzerVersion": INSPECTOR_VERSION,
        "settingsHash": settings_hash(settings, limits),
        "sourceHashes": {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(module.glob("*.py"))
        },
        "dependencyVersions": {
            name: version(name)
            for name in ("numpy", "trimesh", "open3d", "scipy", "networkx")
        },
        "archiveSha256": None,
        "manifestSha256": hashlib.sha256(manifest_path.read_bytes()).hexdigest(),
        "planned": manifest["caseCount"],
        "results": [],
        "dfmAccuracyEvaluated": False,
        "repairGroundTruthAvailable": False,
        "performanceSlaVerified": False,
        "outputArtifactsRetained": False,
    }
    try:
        report["archiveSha256"] = hashlib.sha256(archive_path.read_bytes()).hexdigest()
        if report["archiveSha256"] != manifest["archiveSha256"]:
            raise ValueError("Archive hash mismatch")
        with (
            zipfile.ZipFile(archive_path) as archive,
            tempfile.TemporaryDirectory() as temporary,
        ):
            folder = Path(temporary)
            rows = load_rows(archive, manifest)
            for row in rows:
                source = folder / row["file_name"]
                data = archive.read(PREFIX + "shapes/" + source.name)
                source.write_bytes(data)
                source_sha = hashlib.sha256(data).hexdigest()
                try:
                    result = inspect_file(source, "MM", folder / (source.stem + ".obj"))
                    checks = check_result(result, row, source_sha, folder)
                    checks["sourceBytesUnchanged"] = source.read_bytes() == data
                    report["results"].append(
                        {
                            "file": source.name,
                            "passed": all(checks.values()),
                            "checks": checks,
                            "repairStatus": result["repairStatus"],
                            "measuredTarget": result["measuredTarget"],
                            "originalProblems": result["originalProblems"],
                            "repairReasons": result["repairAttempt"]["reasonCodes"],
                            "volumeStatus": result["volumeStatus"],
                            "overhangRatio": result["overhangRatio"],
                        }
                    )
                except MeasurementError as exc:
                    report["results"].append(
                        {"file": source.name, "passed": False, "errorCode": exc.code}
                    )
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        report["runError"] = type(exc).__name__
    report.update(
        executed=len(report["results"]),
        passed=sum(r["passed"] for r in report["results"]),
    )
    report["failed"] = report["executed"] - report["passed"]
    report["unexecuted"] = report["planned"] - report["executed"]
    report["completion"] = (
        "COMPLETE"
        if report["unexecuted"] == 0 and not report.get("runError")
        else "INCOMPLETE"
    )
    report["consistencyPassRate"] = (
        report["passed"] / report["planned"]
        if report["completion"] == "COMPLETE"
        else None
    )
    report["repairStatusCounts"] = dict(
        Counter(
            r.get("repairStatus", "ERROR") or "INCOMPLETE" for r in report["results"]
        )
    )
    report["elapsedSeconds"] = time.perf_counter() - started
    return report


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
        parser.error("Output must be a new file")
    report = evaluate(args.archive, args.manifest)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, ensure_ascii=False, allow_nan=False, indent=2)
        stream.write("\n")
    print(
        json.dumps(
            {
                key: report[key]
                for key in (
                    "planned",
                    "executed",
                    "passed",
                    "failed",
                    "unexecuted",
                    "completion",
                    "repairStatusCounts",
                    "elapsedSeconds",
                )
            }
        )
    )
    return 0 if report["completion"] == "COMPLETE" and report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
