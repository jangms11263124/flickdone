"""214: sealed-cavity check on large binary STL up to the common 100 MiB limit.

Builds nested icospheres (outer solid, inward-facing inner shells = sealed voids),
writes them as binary STL in a temporary folder, and runs inspect_cavity_file with
the default settings. Records size, faces, state, reason, time and peak memory.
The STL is written by a child process so the peak RSS is the inspection's own.
Run each case in its own process:

    python -m tools.benchmark_cavity_large --case near-limit --output <new.json>
"""

import argparse
import json
from pathlib import Path
import resource
import subprocess
import sys
import tempfile
import time

import trimesh

from mesh_measurement.cavity_analysis import inspect_cavity_file
from mesh_measurement.cavity_settings import CAVITY_VERSION, CavitySettings
from mesh_measurement.measurement import Limits

# (outer subdivisions, inner subdivisions, inner centers along x)
CASES = {
    "goal-10mib": (0, None, ()),
    "medium": (7, 7, (0.0,)),
    "large-solid": (8, None, ()),
    "near-limit": (8, 7, (-12.0, 12.0)),
}


def build(case):
    if case == "goal-10mib":
        return trimesh.creation.torus(
            major_radius=20, minor_radius=5, major_sections=408, minor_sections=256
        ), 0
    outer_level, inner_level, centers = CASES[case]
    parts = [trimesh.creation.icosphere(subdivisions=outer_level, radius=30.0)]
    for x in centers:
        inner = trimesh.creation.icosphere(subdivisions=inner_level, radius=5.0)
        inner.apply_translation((x, 0.0, 0.0))
        inner.invert()
        parts.append(inner)
    return trimesh.util.concatenate(parts), len(centers)


def write(case, path):
    mesh, _ = build(case)
    mesh.export(path)


def run(case, fixed_timeout=False):
    centers = CASES[case][2]
    expected_cavities = len(centers)
    limits = Limits()
    settings = (
        CavitySettings(max_timeout_seconds=30.0) if fixed_timeout else CavitySettings()
    )
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / f"{case}.stl"
        subprocess.run(
            [sys.executable, "-m", "tools.benchmark_cavity_large", "--write", case],
            input=str(path),
            text=True,
            check=True,
        )
        size = path.stat().st_size
        faces = (size - 84) // 50
        started = time.monotonic()
        result = inspect_cavity_file(path, "MM", settings)
        seconds = time.monotonic() - started
    return {
        "case": case,
        "analyzerVersion": CAVITY_VERSION,
        "faces": faces,
        "fileBytes": size,
        "fileMiB": round(size / 2**20, 2),
        "withinCommonLimits": size <= limits.max_file_bytes
        and faces <= limits.max_triangles,
        "expectedCavityCount": expected_cavities,
        "state": result["state"],
        "reasonCode": result["reasonCode"],
        "hasEnclosedCavity": result["hasEnclosedCavity"],
        "cavityCount": result["cavityCount"],
        "seconds": round(seconds, 2),
        "softDeadlineSeconds": result["timeBudget"]["effectiveSeconds"],
        "timeBudget": result["timeBudget"],
        "fixedTimeoutControl": fixed_timeout,
        "passed": result["state"] == "MEASURED"
        and result["cavityCount"] == expected_cavities,
        "peakRssMiB": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--case", choices=sorted(CASES))
    parser.add_argument("--output", type=Path)
    parser.add_argument(
        "--fixed-timeout",
        action="store_true",
        help="Use the old 30-second budget as a comparison control",
    )
    parser.add_argument("--write", choices=sorted(CASES), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.write:
        # child process: path comes on stdin so nothing user-visible is created
        write(args.write, Path(sys.stdin.read().strip()))
        return
    if args.case is None or args.output is None:
        parser.error("--case and --output are required")
    if args.output.exists():
        parser.error(f"refusing to overwrite {args.output}")
    record = run(args.case, args.fixed_timeout)
    args.output.write_text(
        json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(record, ensure_ascii=False))


if __name__ == "__main__":
    main()
