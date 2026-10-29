"""Real BE160 child inspection benchmark; partial results must remain rejected.

No DB/queue/cloud settings are loaded. Supply backend/worker on PYTHONPATH.
Run this tool inside an externally time/memory-bounded process or container.
"""

import argparse
from dataclasses import asdict
import hashlib
import importlib
import json
from pathlib import Path
import platform
import tempfile
import time
from types import SimpleNamespace

from mesh_measurement.inspection_settings import INSPECTOR_VERSION, InspectionSettings


def _cgroup_memory():
    root = Path("/sys/fs/cgroup")

    def number(name):
        path = root / name
        text = path.read_text().strip() if path.exists() else ""
        return int(text) if text.isdigit() else None

    events = root / "memory.events"
    return {
        "peakBytes": number("memory.peak"),
        "swapPeakBytes": number("memory.swap.peak"),
        "memoryLimitBytes": number("memory.max"),
        "swapLimitBytes": number("memory.swap.max"),
        "events": dict(line.split() for line in events.read_text().splitlines())
        if events.exists()
        else None,
    }


def benchmark(source, unit, deadline_seconds):
    process = importlib.import_module("analysis_worker.process")
    models = importlib.import_module("analysis_worker.models")
    results = importlib.import_module("analysis_worker.results")
    started = time.monotonic()

    class Lease:
        def check(self):
            if time.monotonic() - started >= deadline_seconds:
                raise models.LeaseLost()

    request = SimpleNamespace(
        unit=unit,
        settings={"inspection": asdict(InspectionSettings())},
        analyzer_version=INSPECTOR_VERSION,
    )
    record = {
        "analyzerVersion": INSPECTOR_VERSION,
        "platform": platform.platform(),
        "scope": "Actual BE child + real file inspection; not complete DFM or cloud integration",
    }
    try:
        with tempfile.TemporaryDirectory(prefix="spatial-worker-") as directory:
            result = process.run_analyzer(
                "tools.inspection_worker_probe:analyze",
                source,
                SimpleNamespace(request=request),
                Path(directory),
                Lease(),
            )
            rejected = _partial_result_rejected(result, results, models)
            record.update(
                completed=True,
                inputBytes=source.stat().st_size,
                inputSha256=_source_digest(source),
                triangleCount=result["triangleCount"],
                diagnosticsComplete=result["diagnosticsComplete"],
                quoteReady=result["quoteReady"],
                partialResultRejected=rejected,
                repairStatus=result["repairStatus"],
                selfIntersectionCheck=result["selectedDiagnostics"][
                    "selfIntersectionCheck"
                ],
            )
    except (models.WorkerError, OSError, ValueError) as exc:
        record.update(completed=False, errorType=type(exc).__name__)
    record.update(
        processSeconds=time.monotonic() - started, cgroupMemory=_cgroup_memory()
    )
    return record


def _partial_result_rejected(result, results, models):
    try:
        results.validate_measurements(result)
    except models.WorkerError:
        return True
    return False


def _source_digest(source):
    digest = hashlib.sha256()
    with source.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--unit", choices=("MM", "INCH"), default="MM")
    parser.add_argument("--deadline-seconds", type=int, default=300)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists() or not 1 <= args.deadline_seconds <= 900:
        parser.error("Output must be new and deadline must be 1..900 seconds")
    record = benchmark(args.source, args.unit, args.deadline_seconds)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(record, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps(record, allow_nan=False))
    return (
        0
        if record["completed"]
        and record["diagnosticsComplete"]
        and record["partialResultRejected"]
        else 1
    )


if __name__ == "__main__":
    raise SystemExit(main())
