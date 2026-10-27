"""Bounded isolated-process timing of real generated STL files; no SLA claim."""

import argparse
from datetime import datetime, timezone
import hashlib
from importlib.metadata import version
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import trimesh

from mesh_measurement.inspection import inspect_file
from mesh_measurement.inspection_settings import INSPECTOR_VERSION, InspectionSettings


def run_case(subdivision):
    with tempfile.TemporaryDirectory() as folder:
        source = Path(folder) / "generated.stl"
        mesh = trimesh.creation.icosphere(subdivisions=subdivision, radius=10)
        source.write_bytes(mesh.export(file_type="stl"))
        triangles, size = len(mesh.faces), source.stat().st_size
        del mesh
        started = time.perf_counter()
        result = inspect_file(source, "MM")
        elapsed = time.perf_counter() - started
        return {
            "subdivision": subdivision,
            "fileBytes": size,
            "triangleCount": triangles,
            "analysisSeconds": elapsed,
            "status": result["status"],
            "hasSelfIntersection": result["hasSelfIntersection"],
            "selfIntersectionCheck": result["originalDiagnostics"][
                "selfIntersectionCheck"
            ],
            "repairStatus": result["repairStatus"],
            "volumeMm3": result["volumeMm3"],
            "orientationCount": len(result["orientations"]),
            "quoteReady": result["quoteReady"],
        }


def isolated_case(subdivision, timeout):
    try:
        completed = subprocess.run(
            [sys.executable, str(Path(__file__).resolve()), "--case", str(subdivision)],
            capture_output=True,
            check=False,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return {
            "subdivision": subdivision,
            "errorCode": "BENCHMARK_TIMEOUT",
            "timeoutSeconds": timeout,
        }
    if completed.returncode:
        return {
            "subdivision": subdivision,
            "errorCode": "BENCHMARK_PROCESS_FAILED",
            "exitCode": completed.returncode,
        }
    try:
        return json.loads(completed.stdout)
    except ValueError:
        return {"subdivision": subdivision, "errorCode": "BENCHMARK_INVALID_JSON"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--case", type=int, choices=range(9))
    parser.add_argument(
        "--subdivisions", type=int, nargs="+", choices=range(9), default=[4, 6, 7, 8]
    )
    parser.add_argument("--timeout", type=float, default=60)
    args = parser.parse_args()
    if args.case is not None:
        print(json.dumps(run_case(args.case), allow_nan=False))
        return 0
    if args.output is None or args.output.exists() or not 0 < args.timeout <= 60:
        parser.error("A new output path and timeout in (0,60] are required")
    results = []
    for subdivision in args.subdivisions:
        result = isolated_case(subdivision, args.timeout)
        results.append(result)
        print(json.dumps(result), flush=True)
    module = Path(__file__).resolve().parents[1] / "mesh_measurement"
    report = {
        "suite": "inspection-file-benchmark-v1",
        "runAt": datetime.now(timezone.utc).isoformat(),
        "analyzerVersion": INSPECTOR_VERSION,
        "planned": len(args.subdivisions),
        "executed": len(results),
        "completed": sum("errorCode" not in result for result in results),
        "results": results,
        "selfIntersectionTriangleLimit": InspectionSettings().self_intersection_max_triangles,
        "sourceHashes": {
            path.name: hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(module.glob("*.py"))
        },
        "dependencyVersions": {
            name: version(name) for name in ("numpy", "trimesh", "open3d")
        },
        "timingIncludes": "file loading, normalization, bounded diagnostics, measurements",
        "timingExcludes": "fixture creation, upload, queue, database, quote",
        "platform": sys.platform,
        "slaVerified": False,
    }
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, allow_nan=False, indent=2)
        stream.write("\n")
    return 0 if report["completed"] == report["planned"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
