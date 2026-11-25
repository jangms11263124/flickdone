"""Reproducible complex-shape validation; not an overall DFM accuracy score."""

import argparse
from dataclasses import asdict
import hashlib
import json
from pathlib import Path
import time

import numpy as np
import trimesh

from mesh_measurement.feature_analysis import inspect_feature_geometry
from mesh_measurement.feature_settings import FEATURE_VERSION, FeatureSettings
from mesh_measurement.measurement import load_geometry_file, normalize_geometry_mm
from tools.feature_adversarial_cases import compound_prisms, curved_boss, star_gear


def _case(name, mesh, count=0, value=None, reason=None, tolerance=1e-6, settings=None):
    return {
        "name": name,
        "mesh": mesh,
        "expectedAttachedCount": count,
        "expectedAttachedMm": value,
        "expectedReason": reason,
        "toleranceMm": tolerance,
        "settings": settings or FeatureSettings(),
    }


def _refined_pair(prefix, mesh):
    """같은 모양의 원본(0단계)과 한 번 세분한 모양(1단계) 사례."""
    return [
        _case(f"{prefix}-refine-{level}", mesh if not level else mesh.subdivide())
        for level in (0, 1)
    ]


def _gear_and_curved_cases():
    planned = []
    for teeth in (8, 12, 24):
        planned.extend(_refined_pair(f"synthetic-gear-{teeth}", star_gear(teeth)))
    for kind in ("dome", "filleted", "cone"):
        planned.extend(_refined_pair(f"curved-{kind}", curved_boss(kind)))
    return planned


def _compound_cases():
    planned = []
    for tapered in (False, True):
        for turn in range(3):
            mesh = compound_prisms(tapered)
            mesh.apply_transform(
                trimesh.transformations.rotation_matrix(0.57 * turn, [1, 2, 3])
            )
            mesh.apply_translation([turn * 7, -turn * 3, turn * 2])
            planned.append(
                _case(
                    f"compound-taper-{tapered}-turn-{turn}",
                    mesh,
                    count=1 if tapered else 2,
                    value=0.6 if tapered else 0.1,
                )
            )
    return planned


def _torus_and_limit_cases():
    torus = trimesh.creation.torus(
        major_radius=2, minor_radius=0.2, major_sections=32, minor_sections=16
    )
    planned = _refined_pair("torus", torus)
    planned.append(
        _case(
            "actual-intersection-budget-unfinished",
            trimesh.creation.cylinder(radius=1, height=2, sections=2200),
            reason="FEATURE_DIAGNOSTICS_INCOMPLETE",
        )
    )
    for name, settings, reason in (
        (
            "actual-soft-timeout",
            FeatureSettings(timeout_seconds=1e-9),
            "FEATURE_TIMEOUT",
        ),
        (
            "actual-face-limit",
            FeatureSettings(max_triangles=1),
            "FEATURE_TRIANGLE_LIMIT_EXCEEDED",
        ),
    ):
        planned.append(_case(name, compound_prisms(), settings=settings, reason=reason))
    return planned


def _noise_cases():
    planned = []
    for seed in (110, 2026, 310, 29):
        mesh = compound_prisms()
        mesh.vertices += np.random.default_rng(seed).normal(
            0, 1e-7, mesh.vertices.shape
        )
        planned.append(
            _case(
                f"coordinate-noise-{seed}", mesh, count=None, value=0.1, tolerance=1e-4
            )
        )
    return planned


def _official_gear_cases(dataset):
    planned = []
    for number in range(54, 62):
        files = list((dataset / "shapes").glob(f"SHP-{number:03d}_*.stl"))
        if len(files) != 1:
            raise ValueError("Official gear fixture missing or ambiguous")
        geometry, metadata = load_geometry_file(files[0], "MM")
        mesh, _ = normalize_geometry_mm(geometry, "MM")
        for turn in range(3):
            target = mesh.copy()
            target.apply_transform(
                trimesh.transformations.rotation_matrix(0.47 * turn, [2, 3, 1])
            )
            target.apply_translation([turn * 2, turn * 3, -turn])
            case = _case(f"official-gear-{number:03d}-turn-{turn}", target)
            case["sourceSha256"] = metadata["sourceSha256"]
            planned.append(case)
    return planned


def cases(dataset):
    planned = _gear_and_curved_cases()
    planned.extend(_compound_cases())
    planned.extend(_torus_and_limit_cases())
    planned.extend(_noise_cases())
    planned.extend(_official_gear_cases(dataset))
    return planned


def check_case(case):
    mesh = case["mesh"]
    before = hashlib.sha256(mesh.vertices.tobytes() + mesh.faces.tobytes()).hexdigest()
    result = inspect_feature_geometry(case["mesh"], "MM", case["settings"])
    number = result["minimumAttachedFeatureMm"]
    count = case["expectedAttachedCount"]
    expected = case["expectedAttachedMm"]
    checks = {
        "inputGeometryPreserved": before
        == hashlib.sha256(mesh.vertices.tobytes() + mesh.faces.tobytes()).hexdigest(),
        "noFinalFeatureNumber": result["minFeatureMm"] is None,
        "noAutomaticQuote": result["quoteReady"] is False,
        "noGlobalCoverageClaim": result["globalFeatureCoverageVerified"] is False,
        "noAbsenceClaim": result["absenceProfileCandidate"] is None,
        "unfinishedStatusPreserved": result["measurementStatus"]["minFeatureMm"][
            "state"
        ]
        == "NOT_RUN",
        "expectedAttachmentCount": count is None
        or result["attachedObservationCount"] == count,
        "expectedObservedValue": (
            number is None and (expected is None or count is None)
        )
        or (
            number is not None
            and expected is not None
            and abs(number - expected) <= case["toleranceMm"]
        ),
        "expectedReason": case["expectedReason"] is None
        or result["reasonCode"] == case["expectedReason"],
    }
    json.dumps(result, allow_nan=False)
    return {
        "case": case["name"],
        "passed": all(checks.values()),
        "checks": checks,
        "expectedAttachedCount": count,
        "attachedCount": result["attachedObservationCount"],
        "expectedAttachedMm": expected,
        "observedAttachedMm": number,
        "toleranceMm": case["toleranceMm"],
        "observationState": result["observationState"],
        "reasonCode": result["reasonCode"],
        "triangleCount": len(case["mesh"].faces),
        "sourceSha256": case.get("sourceSha256"),
        "elapsedSeconds": result["elapsedSeconds"],
        "settings": asdict(case["settings"]),
        "settingsHash": result["settingsHash"],
    }


def evaluate(planned):
    rows = []
    interrupted = False
    for case in planned:
        try:
            rows.append(check_case(case))
        except KeyboardInterrupt:
            interrupted = True
            break
        except (ValueError, RuntimeError, IndexError, ArithmeticError) as exc:
            rows.append(
                {"case": case["name"], "passed": False, "errorType": type(exc).__name__}
            )
    complete = not interrupted and len(rows) == len(planned)
    return {
        "suite": "110-complex-and-failure-validation-v1",
        "analyzerVersion": FEATURE_VERSION,
        "planned": len(planned),
        "executed": len(rows),
        "unexecuted": len(planned) - len(rows),
        "passed": sum(row["passed"] for row in rows),
        "failed": sum(not row["passed"] for row in rows),
        "completion": "COMPLETE" if complete else "PARTIAL",
        "fullDfmAccuracy": None,
        "globalFeatureValidationComplete": False,
        "results": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("output must be new; preserve earlier evidence")
    start = time.monotonic()
    report = evaluate(cases(args.dataset))
    report["elapsedSeconds"] = time.monotonic() - start
    peak = Path("/sys/fs/cgroup/memory.peak")
    report["containerMemoryPeakBytes"] = (
        int(peak.read_text()) if peak.exists() else None
    )
    root = Path(__file__).resolve().parents[1]
    sources = list((root / "mesh_measurement").glob("feature_*.py")) + [
        Path(__file__),
        root / "tools/feature_adversarial_cases.py",
    ]
    report["sourceSha256"] = {
        p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(sources)
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    print(
        json.dumps(
            {
                key: report[key]
                for key in ("planned", "executed", "passed", "failed", "completion")
            }
        )
    )
    return 0 if report["completion"] == "COMPLETE" and report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
