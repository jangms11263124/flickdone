"""Run official shapes through the real analyzer and worker storage validator.

No database, policy mutation, or expected-label-based measurement is performed.
Use the same script with --repo-root pointing to each revision for comparison.
"""

import argparse
import csv
import json
from pathlib import Path
import sys
import tempfile
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--repo-root", type=Path, default=Path(__file__).resolve().parents[3]
    )
    args = parser.parse_args()
    if args.output.exists():
        parser.error("output must be a new file; historical reports are preserved")
    root = args.repo_root.resolve()
    sys.path[:0] = [str(root / "AI/mesh_measurement"), str(root / "backend/worker")]
    from analysis_worker.models import WorkerError
    from analysis_worker.results import validate_measurements
    from mesh_measurement.analysis_budget import AnalysisBudget
    from mesh_measurement.integrated_analysis import analyze_file

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with (
        (args.dataset_root / "shapes_metadata.csv").open(
            encoding="utf-8-sig"
        ) as metadata,
        args.output.open("x", encoding="utf-8") as stream,
    ):
        for row in csv.DictReader(metadata):
            started = time.monotonic()
            with tempfile.TemporaryDirectory() as folder:
                result = analyze_file(
                    args.dataset_root / "shapes" / row["file_name"],
                    "MM",
                    {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45},
                    Path(folder),
                    budget=AnalysisBudget(time.monotonic() + 180),
                )
                error = None
                try:
                    validate_measurements(result)
                except WorkerError as exc:
                    error = exc.code
                stream.write(
                    json.dumps(
                        {
                            "id": row["shape_id"],
                            "csv": row,
                            "result": result,
                            "workerError": error,
                            "seconds": time.monotonic() - started,
                        },
                        ensure_ascii=False,
                    )
                    + "\n"
                )
                stream.flush()
            print(row["shape_id"], error or "OK", flush=True)


if __name__ == "__main__":
    main()
