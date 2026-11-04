"""Compare serial/parallel real BE children inside an externally bounded container.

This is a test controller, not a production queue or concurrency configuration.
No database, cloud, credentials or model endpoint are loaded.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import time

from tools.benchmark_spatial_worker import _cgroup_memory, benchmark


def passed(record):
    return (
        all(
            record.get(key) is True
            for key in ("completed", "diagnosticsComplete", "partialResultRejected")
        )
        and record.get("quoteReady") is False
    )


def run_batch(sources, workers, deadline_seconds):
    started = time.monotonic()
    # Threads only coordinate separate BE Python children, each with its own directory.
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [
            executor.submit(benchmark, source, "MM", deadline_seconds)
            for source in sources
        ]
        records = [future.result() for future in futures]
    return {
        "scope": "Geometry child capacity only; no queue, DB, cloud or full DFM",
        "workers": workers,
        "planned": len(sources),
        "executed": len(records),
        "passed": sum(passed(record) for record in records),
        "wallSeconds": time.monotonic() - started,
        "cgroupMemory": _cgroup_memory(),
        "jobs": records,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, action="append", required=True)
    parser.add_argument("--workers", type=int, choices=(1, 2), required=True)
    parser.add_argument("--deadline-seconds", type=int, default=300)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists() or not 1 <= args.deadline_seconds <= 900:
        parser.error("Output must be new and deadline must be 1..900 seconds")
    if len(args.source) != 2 or not all(path.is_file() for path in args.source):
        parser.error("Exactly two existing source files are required")
    result = run_batch(args.source, args.workers, args.deadline_seconds)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(result, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps(result, allow_nan=False))
    return 0 if result["passed"] == result["planned"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
