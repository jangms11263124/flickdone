"""Compare all official STL fixtures against their rounded CSV references."""

import argparse
import json
from pathlib import Path

from mesh_measurement.dataset_evaluation import evaluate_archive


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
        parser.error("output must be a new file; historical reports are preserved")
    report = evaluate_archive(args.archive, args.manifest)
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
                    "passed",
                    "failed",
                    "unexecuted",
                    "completion",
                )
            }
        )
    )
    return 0 if report["completion"] == "COMPLETE" and report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
