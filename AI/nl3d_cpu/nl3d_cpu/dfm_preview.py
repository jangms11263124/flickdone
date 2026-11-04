"""DFM preview of a printable STL with the service's own measurement code and thresholds.

Measurement: AI/mesh_measurement (mesh inspection, wall thickness, enclosed cavity, fine
features), the same code whose results the service's DFM reads. Thresholds: pricing policy
`dfm_rules`. This is a preview: NestJS DFM stays the authority after the result is registered.
Where this module cannot reproduce a decision, the check says UNMEASURED and why.
"""

from dataclasses import dataclass
from pathlib import Path
import time

from .limits import BUILD_VOLUME_MM, build_volume_verdict

RANK = {"PASS": 0, "UNMEASURED": 1, "WARN": 2, "FAIL": 3}


@dataclass(frozen=True)
class DfmRules:
    """pricing-policy.json dfm_rules (warn_below of min_wall_mm comes from the material)."""

    min_wall_fail_mm: float = 0.4
    min_feature_warn_mm: float = 0.3
    overhang_warn_ratio: float = 0.3
    build_volume_mm: tuple = BUILD_VOLUME_MM


def _mesh_check(inspection):
    if inspection["repairStatus"] == "FAILED":
        return "FAIL", "서비스 검사가 메시를 수리하지 못합니다."
    if inspection["repairStatus"] == "SUCCEEDED":
        return "WARN", "서비스 검사가 메시를 수리해야 합니다."
    d = inspection["originalDiagnostics"]
    clean = d["isWatertight"] and d["isManifold"] and d["hasSelfIntersection"] is False
    return ("PASS", None) if clean else ("UNMEASURED", "메시 검사 미완료")


def _wall_check(wall, min_wall_mm, rules):
    p01 = wall.get("wallThicknessP01Mm")
    local = wall.get("localWallInspection") or {}
    local_min = (
        local.get("minimumObservedMm") if local.get("state") == "PROBED" else None
    )
    if local_min is None:
        # The service does not take a P01-only wall as complete (108 BE reply), but it keeps a
        # FAIL that P01 already proves (backend evaluate-dfm.ts minWallCheck); so do we.
        reason = local.get("reasonCode") or local.get("state") or "NO_LOCAL_WALL"
        proven_fail = p01 is not None and p01 < rules.min_wall_fail_mm
        return {
            "ruleCode": "MIN_WALL",
            "verdict": "FAIL" if proven_fail else "UNMEASURED",
            "measured": p01,
            "threshold": min_wall_mm,
            "note": f"국소 벽 측정 미완료({reason})",
        }
    value = min(v for v in (p01, local_min) if v is not None)
    verdict = "PASS"
    if value < rules.min_wall_fail_mm:
        verdict = "FAIL"
    elif value < min_wall_mm:
        verdict = "WARN"
    return {
        "ruleCode": "MIN_WALL",
        "verdict": verdict,
        "measured": round(value, 3),
        "threshold": min_wall_mm,
    }


def _feature_check(feature, rules):
    """MIN_FEATURE read like the service (backend min-feature-measurement.ts, evaluate-dfm.ts).

    Only a MEASURED value is judged (WARN below min_feature_warn_mm). NOT_RUN and FAILED stay
    unmeasured; so does NONE_DETECTED, whose absence profile only the service can approve. Like
    the service, absence evidence that is incomplete is told apart from an unapproved profile.
    """
    status = feature["measurementStatus"]["minFeatureMm"]
    state, value = status["state"], feature.get("minFeatureMm")
    check = {"ruleCode": "MIN_FEATURE", "threshold": rules.min_feature_warn_mm}
    if state == "MEASURED" and value is not None and value > 0:
        verdict = "WARN" if value < rules.min_feature_warn_mm else "PASS"
        return {**check, "verdict": verdict, "measured": round(value, 3)}
    if state == "MEASURED":
        reason = "INVALID_MEASURED_VALUE"
    elif value is not None:
        reason = "STATE_VALUE_CONFLICT"
    elif state == "NONE_DETECTED":
        evidence = status.get("evidence") or {}
        complete = (
            evidence.get("inspectionCompleted") is True
            and evidence.get("scopeSupported") is True
            and evidence.get("detectedCount") == 0
        )
        reason = (
            "UNAPPROVED_ABSENCE_PROFILE" if complete else "ABSENCE_EVIDENCE_INCOMPLETE"
        )
    else:
        reason = f"{state}: {status['reasonCode']}"
    return {
        **check,
        "verdict": "UNMEASURED",
        "note": f"미세 피처 측정 미완료({reason})",
    }


def judge(inspection, wall, cavity, feature, min_wall_mm, rules=DfmRules()):
    """Checks in contract 7.1 form (without autoFixed, which the stage adds)."""
    verdict, note = _mesh_check(inspection)
    bbox = inspection["bboxMm"]
    extents = [bbox["x"], bbox["y"], bbox["z"]]
    overhang = inspection.get("overhangRatio")
    has_cavity = cavity.get("hasEnclosedCavity")
    checks = [
        {
            "ruleCode": "BUILD_VOLUME",
            "verdict": build_volume_verdict(extents, rules.build_volume_mm),
            "measured": {k: round(float(v), 3) for k, v in bbox.items()},
        },
        {"ruleCode": "MESH_ERROR", "verdict": verdict, "note": note},
        _wall_check(wall, min_wall_mm, rules),
        _feature_check(feature, rules),
        {
            "ruleCode": "ENCLOSED_CAVITY",
            "verdict": "UNMEASURED"
            if has_cavity is None
            else "WARN"
            if has_cavity
            else "PASS",
            "note": cavity.get("reasonCode"),
        },
        {
            "ruleCode": "OVERHANG",
            "verdict": "UNMEASURED"
            if overhang is None
            else "WARN"
            if overhang > rules.overhang_warn_ratio
            else "PASS",
            "measured": overhang,
            "threshold": rules.overhang_warn_ratio,
            "note": "원본 방향 기준",
        },
    ]
    for check in checks:
        if check.get("note") is None:
            check.pop("note", None)
    # The overall verdict covers what was measured; unmeasured rules are listed, not guessed.
    measured = [c["verdict"] for c in checks if c["verdict"] != "UNMEASURED"]
    return {
        "verdict": max(measured, key=RANK.get),
        "unmeasured": [c["ruleCode"] for c in checks if c["verdict"] == "UNMEASURED"],
        "checks": checks,
    }


def preview(stl, work_dir, min_wall_mm, rules=DfmRules()):
    """Measure one STL in mm and judge it. work_dir receives the checker's side files."""
    from mesh_measurement.cavity_analysis import inspect_cavity_file
    from mesh_measurement.feature_analysis import inspect_feature_file
    from mesh_measurement.inspection import inspect_file
    from mesh_measurement.wall_analysis import inspect_wall_file

    stl, work_dir = Path(stl), Path(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    clock = time.perf_counter()
    inspection = inspect_file(stl, "MM", work_dir / "inspection.obj")
    wall = inspect_wall_file(stl, "MM", work_dir / "wall.obj")
    cavity = inspect_cavity_file(stl, "MM")
    feature = inspect_feature_file(stl, "MM")
    result = judge(inspection, wall, cavity, feature, min_wall_mm, rules)
    result["analyzers"] = {
        "inspection": inspection["analyzerVersion"],
        "wall": wall["analyzerVersion"],
        "cavity": cavity["analyzerVersion"],
        "feature": feature["analyzerVersion"],
    }
    result["seconds"] = round(time.perf_counter() - clock, 2)
    return result
