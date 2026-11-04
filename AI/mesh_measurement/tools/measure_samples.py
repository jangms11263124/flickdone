"""Record parsing measurements, NOT an accuracy/DFM evaluation."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import time

from mesh_measurement import MeasurementError, measure_file
from mesh_measurement.measurement import ANALYZER_VERSION


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shapes", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not args.shapes.is_dir():
        parser.error("shapes must be a local directory")
    files = sorted(args.shapes.glob("*.stl")) + sorted(args.shapes.glob("*.obj"))
    if not files:
        parser.error("no STL/OBJ files")
    report = {
        "suite": "basic-measurement-input-smoke-v1",
        "runAt": datetime.now(timezone.utc).isoformat(),
        "analyzerVersion": ANALYZER_VERSION,
        "accuracyEvaluated": False,
        "dfmEvaluated": False,
        "planned": len(files),
        "executed": 0,
        "parsed": 0,
        "invalid": 0,
        "results": [],
        "sourceHashes": {},
    }
    for path in sorted(Path("mesh_measurement").glob("*.py")):
        report["sourceHashes"][path.as_posix()] = hashlib.sha256(
            path.read_bytes()
        ).hexdigest()
    try:
        for path in files:
            started = time.perf_counter()
            try:
                measured = measure_file(path, "MM")
                entry = {
                    key: measured[key]
                    for key in (
                        "sourceSha256",
                        "bboxMm",
                        "surfaceAreaMm2",
                        "triangleCount",
                        "isWatertight",
                        "volumeMm3",
                        "volumeStatus",
                    )
                }
                report["parsed"] += 1
            except MeasurementError as exc:
                entry = {"error": exc.code}
                report["invalid"] += 1
            entry["file"] = path.name
            entry["elapsedMs"] = round((time.perf_counter() - started) * 1000, 3)
            report["results"].append(entry)
            report["executed"] += 1
    finally:
        report["unexecuted"] = report["planned"] - report["executed"]
        report["completion"] = (
            "COMPLETE" if report["unexecuted"] == 0 else "INTERRUPTED"
        )
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(
            json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
    print(
        json.dumps(
            {
                key: report[key]
                for key in ("planned", "executed", "parsed", "invalid", "completion")
            }
        )
    )
    return 1 if report["invalid"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
