"""108 large external meshes: resource-bounded file-only evidence, not wall gold.

Each source is pinned in a manifest. The parent launches one disposable offline
container at a time. The child measures full diagnostics/P01/local, preserving
all failures. Units are explicitly an MM interpretation, not inferred from STL.
"""

import argparse
from dataclasses import asdict
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import time
from uuid import uuid4


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def cgroup_memory():
    root = Path("/sys/fs/cgroup")
    result = {}
    for name in ("memory.peak", "memory.max", "memory.swap.max", "cpu.max"):
        path = root / name
        result[name] = path.read_text().strip() if path.exists() else None
    path = root / "memory.events"
    result["memory.events"] = (
        dict(map(str.split, path.read_text().splitlines())) if path.exists() else None
    )
    return result


def child(source, cap, batch_faces, policy_path):
    from mesh_measurement.inspection import _inspect_geometry
    from mesh_measurement.inspection_settings import InspectionSettings
    from mesh_measurement.local_wall import inspect_local_wall
    from mesh_measurement.measurement import Limits, load_geometry_file
    from mesh_measurement.wall_contract import wall_local_fields
    from mesh_measurement.wall_settings import (
        WALL_VERSION,
        WallSettings,
        wall_settings_hash,
    )
    from mesh_measurement.wall_thickness import measure_verified_wall
    from tools.local_wall_review import compare_be_reply

    started = time.perf_counter()
    settings = WallSettings(local_max_faces=cap, local_batch_faces=batch_faces)
    policy = json.loads(policy_path.read_text(encoding="utf-8"))
    geometry, metadata = load_geometry_file(source, "MM", Limits())
    loaded = time.perf_counter()
    inspection, mesh = _inspect_geometry(geometry, "MM", InspectionSettings(), Limits())
    diagnosed = time.perf_counter()
    p01, p01_record = measure_verified_wall(mesh, inspection, settings)
    sampled = time.perf_counter()
    local = inspect_local_wall(mesh, inspection, settings)
    finished = time.perf_counter()
    result = {
        "wallThicknessP01Mm": p01,
        "wallThicknessMeasurement": p01_record,
        "localWallInspection": local,
    }
    material_reviews = {}
    for material in policy["materials"]:
        row = {
            "category": "external-unlabelled-wall",
            "recommended_material": material["code"],
            "expected_dfm": "UNLABELLED",
        }
        material_reviews[material["code"]] = compare_be_reply(row, result, policy)
    mapped = wall_local_fields(result)
    old_local = inspect_local_wall(
        mesh, inspection, WallSettings(local_max_faces=20_000)
    )
    return {
        "completed": True,
        "analyzerVersion": WALL_VERSION,
        "settings": asdict(settings),
        "internalSettingsHash": wall_settings_hash(
            inspection["settingsHash"], settings
        ),
        "unitInterpretation": "MM_ASSUMED_FOR_STL_COORDINATES_NOT_INFERRED",
        "sourceSha256": metadata["sourceSha256"],
        "sourcePreserved": digest(source) == metadata["sourceSha256"],
        "inputTriangleCount": inspection["originalMeasurements"]["triangleCount"],
        "triangleCount": len(mesh.faces),
        "bboxMm": inspection["bboxMm"],
        "diagnosticsComplete": inspection["diagnosticsComplete"],
        "repairStatus": inspection["repairStatus"],
        "measuredTarget": inspection["measuredTarget"],
        "selectedDiagnostics": inspection["selectedDiagnostics"],
        "p01Mm": p01,
        "p01State": p01_record["state"],
        "p01Reason": p01_record["reasonCode"],
        "exceedsOld20000FaceLimit": len(mesh.faces) > 20_000,
        "oldLimitReference": {
            "state": old_local["state"],
            "reasonCode": old_local["reasonCode"],
        },
        "local": local,
        "wallContractFragment": mapped,
        "materialReviewReferences": material_reviews,
        "seconds": {
            "load": loaded - started,
            "diagnostics": diagnosed - loaded,
            "p01": sampled - diagnosed,
            "local": finished - sampled,
            "total": finished - started,
        },
        "cgroup": cgroup_memory(),
        "platform": platform.platform(),
        "productionIntegrationTested": False,
        "wallGroundTruthAvailable": False,
    }


def run_container(args, case, manifest):
    source = args.repo / manifest["sourceRoot"] / case["source"]
    if digest(source) != case["sha256"]:
        raise ValueError("Source hash mismatch")
    relative = source.resolve().relative_to(args.repo.resolve()).as_posix()
    name = "orinu-108-wall-" + uuid4().hex
    command = [
        str(args.docker),
        "run",
        "--rm",
        "--pull=never",
        "--name",
        name,
        "--network=none",
        "--cpus=2",
        "--memory=5g",
        "--memory-swap=5g",
        "-e",
        "OMP_NUM_THREADS=2",
        "-e",
        "OPENBLAS_NUM_THREADS=2",
        "-e",
        "PYTHONDONTWRITEBYTECODE=1",
        "--mount",
        f"type=bind,source={args.repo.resolve()},target=/workspace,readonly",
        "--tmpfs",
        "/tmp:rw,size=256m",
        "orinu-spatial-worker-check:170",
        "python",
        "tools/benchmark_large_wall.py",
        "--source",
        f"/workspace/{relative}",
        "--cap",
        str(args.cap),
        "--batch-faces",
        str(args.batch_faces),
        "--policy",
        "/workspace/AI/ai_mvp/assets/pricing-policy.json",
    ]
    started = time.perf_counter()
    try:
        run = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=240,
            check=False,
        )
        records = [line for line in run.stdout.splitlines() if line.startswith("{")]
        result = (
            json.loads(records[-1])
            if records
            else {"completed": False, "errorType": "NO_RESULT_RECORD"}
        )
        result.update(
            exitCode=run.returncode, dockerWallSeconds=time.perf_counter() - started
        )
    except subprocess.TimeoutExpired:
        subprocess.run(
            [str(args.docker), "rm", "-f", name],
            capture_output=True,
            timeout=20,
            check=False,
        )
        result = {
            "completed": False,
            "errorType": "CONTAINER_240_SECOND_DEADLINE",
            "dockerWallSeconds": time.perf_counter() - started,
        }
    return {"caseId": case["caseId"], "sourceSha256": case["sha256"], "result": result}


def summarize(report):
    rows = report["results"]
    completed = [
        r["result"]
        for r in rows
        if r["result"].get("completed") and r["result"].get("exitCode") == 0
    ]
    probed = [r for r in completed if r["local"]["state"] == "PROBED"]
    report.update(
        executed=len(rows),
        unexecuted=report["planned"] - len(rows),
        completion="COMPLETE"
        if len(rows) == report["planned"] and not report.get("runError")
        else "INCOMPLETE",
        processCompleted=len(completed),
        localProbed=len(probed),
        localNotRun=sum(r["local"]["state"] == "NOT_RUN" for r in completed),
        localFailed=sum(r["local"]["state"] == "FAILED" for r in completed),
        processFailures=len(rows) - len(completed),
        uncertainByMaterial={
            code: {
                "count": sum(
                    "MIN_WALL_UNCERTAIN"
                    in r["materialReviewReferences"][code]["reviewReasons"]
                    for r in completed
                ),
                "evaluated": len(completed),
                "probed": len(probed),
            }
            for code in (completed[0]["materialReviewReferences"] if completed else [])
        },
        reviewReasonsByMaterial={
            code: {
                reason: sum(
                    reason in r["materialReviewReferences"][code]["reviewReasons"]
                    for r in completed
                )
                for reason in ("DFM_FAIL", "ANALYSIS_FAILED", "MIN_WALL_UNCERTAIN")
            }
            for code in (completed[0]["materialReviewReferences"] if completed else [])
        },
        accuracy=None,
        productionReady=False,
    )


def _run_child(parser, args):
    """컨테이너 안 자식 모드: 한 파일을 측정해 결과 한 줄을 출력한다."""
    if not args.policy:
        parser.error("Child needs policy")
    try:
        result = child(args.source, args.cap, args.batch_faces, args.policy)
    except (OSError, ValueError, RuntimeError) as exc:
        result = {"completed": False, "errorType": type(exc).__name__}
    print(json.dumps(result, allow_nan=False), flush=True)
    return 0 if result["completed"] else 1


def _check_parent_args(parser, args):
    if not all((args.manifest, args.repo, args.docker, args.output)):
        parser.error("Parent needs manifest/repo/docker/output")
    if not args.docker.is_absolute() or not args.docker.is_file():
        parser.error("Docker executable must be an existing absolute path")
    if args.output.exists():
        parser.error("Evidence output must be new")


def _new_report(args, manifest):
    return {
        "suite": "108-large-wall-BE-reply-v1",
        "inputSuite": manifest["suite"],
        "runAt": datetime.now(timezone.utc).isoformat(),
        "manifestSha256": digest(args.manifest),
        "planned": len(manifest["cases"]),
        "cap": args.cap,
        "batchFaces": args.batch_faces,
        "resources": {
            "cpus": 2,
            "memoryBytes": 5 * 1024**3,
            "swap": 0,
            "network": "none",
            "concurrency": 1,
        },
        "results": [],
        "sourceHashes": {
            p.name: digest(p)
            for p in sorted(
                (Path(__file__).resolve().parents[1] / "mesh_measurement").glob("*.py")
            )
        },
        "toolSha256": digest(Path(__file__)),
        "limitations": [
            "Previously supplied external models; not independent wall-thickness gold",
            "STL units interpreted as MM; not inferred",
            "No cloud, PubSub, DB, production worker or concurrency test",
            "Each geometry measured once; no latency SLA or worst-case guarantee",
        ],
    }


def _run_cases(args, manifest, report):
    """사례를 하나씩 컨테이너로 실행한다. 중단·입출력 오류는 기록만 남긴다."""
    try:
        for case in manifest["cases"]:
            record = run_container(args, case, manifest)
            report["results"].append(record)
            print(
                json.dumps(
                    {
                        "caseId": record["caseId"],
                        "local": record["result"].get("local", {}).get("state"),
                        "seconds": record["result"].get("seconds"),
                        "error": record["result"].get("errorType"),
                    }
                ),
                flush=True,
            )
    except (OSError, ValueError, KeyboardInterrupt) as exc:
        report["runError"] = type(exc).__name__


def _run_parent(parser, args):
    _check_parent_args(parser, args)
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    report = _new_report(args, manifest)
    _run_cases(args, manifest, report)
    summarize(report)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
    return (
        0 if report["completion"] == "COMPLETE" and not report["processFailures"] else 1
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--policy", type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--repo", type=Path)
    parser.add_argument("--docker", type=Path)
    parser.add_argument("--cap", type=int, default=1_000_000)
    parser.add_argument("--batch-faces", type=int, default=2048)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not 1 <= args.cap <= 2_097_150 or not 1 <= args.batch_faces <= 4096:
        parser.error("Invalid experiment face/batch limit")
    if args.source:
        return _run_child(parser, args)
    return _run_parent(parser, args)


if __name__ == "__main__":
    raise SystemExit(main())
