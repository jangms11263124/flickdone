"""Real 20k-face phase timing in a resource-limited container, not production SLA."""

import argparse
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import platform
import time

import trimesh

from mesh_measurement.inspection import _inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.local_wall import inspect_local_wall
from mesh_measurement.measurement import Limits
from mesh_measurement.wall_settings import WALL_VERSION, WallSettings
from mesh_measurement.wall_thickness import measure_verified_wall


def timed(call):
    started = time.perf_counter()
    value = call()
    return value, time.perf_counter() - started


def run(fixture, settings):
    mesh = (
        trimesh.creation.cylinder(radius=10, height=5, sections=5000)
        if fixture == "high-valence-cylinder"
        else trimesh.creation.torus(
            major_radius=10, minor_radius=2, major_sections=100, minor_sections=100
        )
    )
    (inspection, target), diagnosis = timed(
        lambda: _inspect_geometry(mesh, "MM", InspectionSettings(), Limits())
    )
    print(json.dumps({"phase": "diagnostics", "seconds": diagnosis}), flush=True)
    (p01, wall), sampled = timed(
        lambda: measure_verified_wall(target, inspection, settings)
    )
    print(json.dumps({"phase": "p01", "seconds": sampled}), flush=True)
    local, duration = timed(lambda: inspect_local_wall(target, inspection, settings))
    print(json.dumps({"phase": "local", "seconds": duration}), flush=True)
    return {
        "scope": "Actual inspection + P01 + local calls, no BE child/PubSub/DB",
        "platform": platform.platform(),
        "analyzerVersion": WALL_VERSION,
        "settings": asdict(settings),
        "fixture": fixture,
        "triangleCount": len(target.faces),
        "geometrySha256": hashlib.sha256(
            mesh.vertices.tobytes() + mesh.faces.tobytes()
        ).hexdigest(),
        "diagnosticsComplete": inspection["diagnosticsComplete"],
        "diagnosisSeconds": diagnosis,
        "p01Seconds": sampled,
        "localSeconds": duration,
        "totalSeconds": diagnosis + sampled + duration,
        "p01State": wall["state"],
        "p01Mm": p01,
        "local": local,
        "partialResult": True,
        "quoteReady": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument(
        "--fixture", choices=("torus", "high-valence-cylinder"), default="torus"
    )
    parser.add_argument("--repeats", type=int, choices=(1, 2, 3), default=3)
    parser.add_argument(
        "--local-timeout-seconds",
        type=float,
        default=WallSettings().local_timeout_seconds,
        help="Resource soft limit, not the end-to-end performance target (30 for old-policy comparison)",
    )
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output must be new")
    try:
        settings = WallSettings(local_timeout_seconds=args.local_timeout_seconds)
    except ValueError as exc:
        parser.error(str(exc))
    results = [run(args.fixture, settings) for _ in range(args.repeats)]
    cgroup = Path("/sys/fs/cgroup")
    report = {
        "planned": args.repeats,
        "executed": len(results),
        "passed": sum(
            r["diagnosticsComplete"]
            and r["p01State"] == "MEASURED"
            and r["local"]["state"] == "PROBED"
            for r in results
        ),
        "results": results,
        "cgroup": {
            name: (cgroup / name).read_text().strip()
            for name in (
                "memory.peak",
                "memory.max",
                "memory.swap.max",
                "memory.events",
                "cpu.max",
            )
            if (cgroup / name).exists()
        },
        "sourceHashes": {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(
                (Path(__file__).resolve().parents[1] / "mesh_measurement").glob("*.py")
            )
        },
        "limits": "One repeated geometry, not worst-case, cloud or whole-service latency",
        "endToEndPerformanceTarget": {
            "seconds": 30,
            "scope": "upload-to-quote for files up to 10MiB",
            "status": "NOT_MEASURED",
            "controlsExecution": False,
        },
    }
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps(report, allow_nan=False))
    return 0 if report["passed"] == args.repeats else 1


if __name__ == "__main__":
    raise SystemExit(main())
