"""DFM judgement of a stage result with the service's own analysis and rules.

The result STL is measured by the integrated analyzer that the analysis worker runs once the
customer accepts the result (mesh_measurement.integrated_analysis, with the settings the backend
sends for generated results: backend/src/files/analysis-request.ts DISPLAY_PREVIEW_SETTINGS), and
judged the way the backend judges a quote item (backend/src/dfm/evaluate-dfm.ts). The repair
decisions that read this judgement and the quote then see the same numbers.

The partial preview (dfm_preview.preview) measured the same parts one by one and differed from
the quote in four places: the fine-feature value of the integrated analyzer (a NOT_RUN feature is a
WARN in the quote, not unmeasured), the overhang of the build orientation the quote picks (not
the original one), the short excluded wall observation (a notice WARN in the quote) and the
build orientation check over the six measured orientations.

Where the backend holds a rule back (a missing or conflicting measurement) the check says
UNMEASURED, as the contract asks (docs/ai/213-nl3d-contract.md 7.1).
"""

from decimal import Decimal
import math
from pathlib import Path
import shutil
import time

from .dfm_preview import RANK, DfmRules

# backend/src/files/analysis-request.ts DISPLAY_PREVIEW_SETTINGS (a generated result is not a
# customer upload, so the backend asks for the display preview too). A test reads the backend
# file so the two cannot drift apart silently.
OFFICIAL_SETTINGS = {
    "repair": True,
    "wallPercentile": 1,
    "overhangAngleDeg": 45,
    "displayPreview": True,
}
ANALYSIS_DIR = "official-analysis"
# One analysis of a stage result. The analyzer splits its own stage limits inside this
# (measurement 90 s); the stage keeps the rest of the worker's 600 s for the cleanup.
ANALYSIS_SECONDS = 240.0
# Below this the integrated analysis is not started: the partial preview judges at once
# (fallbackReason TIME_BUDGET). The stage passes what is left before the job's deadline.
# The analyzer checks its budget only between its stages and gives every stage a minimum, so
# a short budget can run over: with 30-70 s it could finish late, and the partial preview after
# it (40.7 s at most on 801 results) would overrun the stage's 60 s reserve. 792 generated
# results took 70.8 s at most (MR !484 review P4).
MIN_ANALYSIS_SECONDS = 75.0

# backend/src/dfm/dfm.schema.ts orientationCodes (tie-break order) and build-orientation.ts axes
ORIENTATION_CODES = (
    "ORIGINAL",
    "ROT_X_180",
    "ROT_X_90",
    "ROT_X_270",
    "ROT_Y_90",
    "ROT_Y_270",
)
AXES = {
    "ORIGINAL": "ORIGINAL",
    "ROT_X_180": "ORIGINAL",
    "ROT_X_90": "Y_UP",
    "ROT_X_270": "Y_UP",
    "ROT_Y_90": "X_UP",
    "ROT_Y_270": "X_UP",
}
AXIS_RANK = ("ORIGINAL", "X_UP", "Y_UP")
NO_PIN_REMOVED = {"NOT_NEEDED", "NO_PIN", "ABANDONED", "NOT_APPLIED"}


def _d(value):
    """The backend compares decimal strings (String(number)); repr gives the same digits."""
    return Decimal(repr(value)) if isinstance(value, float) else Decimal(value)


def _positive(value):
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value > 0
    )


def _unmeasured(rule_code, note, **extra):
    return {"ruleCode": rule_code, "verdict": "UNMEASURED", "note": note, **extra}


def _mesh_check(a):
    """evaluate-dfm.ts meshCheck."""
    if a.get("repairStatus") == "FAILED":
        return {"ruleCode": "MESH_ERROR", "verdict": "FAIL"}
    known = all(
        a.get(name) is not None
        for name in ("isWatertight", "isManifold", "hasSelfIntersection")
    )
    if a.get("repairStatus") == "SUCCEEDED":
        if not known or a.get("measuredTarget") != "REPAIRED":
            return _unmeasured("MESH_ERROR", "수리 결과 확인 미완료")
        return {"ruleCode": "MESH_ERROR", "verdict": "WARN"}
    clean = (
        a.get("isWatertight") is True
        and a.get("isManifold") is True
        and a.get("hasSelfIntersection") is False
    )
    if not clean or a.get("measuredTarget") != "ORIGINAL":
        return _unmeasured("MESH_ERROR", "메시 검사 미완료")
    return {"ruleCode": "MESH_ERROR", "verdict": "PASS"}


def _dimensions_match(bbox, rows):
    expected = {
        "ORIGINAL": (bbox["x"], bbox["y"], bbox["z"]),
        "X_UP": (bbox["z"], bbox["y"], bbox["x"]),
        "Y_UP": (bbox["x"], bbox["z"], bbox["y"]),
    }
    for row in rows:
        x, y, z = (_d(v) for v in expected[AXES[row["code"]]])
        bx, by, bz = (_d(row["bboxMm"][k]) for k in "xyz")
        if bz != z or not ((bx == x and by == y) or (bx == y and by == x)):
            return False
    return True


def _fits(candidate, build):
    w, d, h = candidate["w"], candidate["d"], candidate["h"]
    bx, by, bz = (_d(v) for v in build)
    return h <= bz and ((w <= bx and d <= by) or (d <= bx and w <= by))


def _orientation(a, build):
    """evaluate-dfm.ts selectOrientation + build-orientation.ts chooseBuildOrientation.

    Returns (selection, note): selection None means the backend could not pick one.
    """
    bbox, rows, overhang = (
        a.get("bboxMm"),
        a.get("orientations"),
        a.get("overhangRatio"),
    )
    if not bbox or not rows or overhang is None:
        return None, "방향 측정 없음"
    try:
        original = next(r for r in rows if r["code"] == "ORIGINAL")
        same = all(_d(original["bboxMm"][k]) == _d(bbox[k]) for k in "xyz")
        if not same or _d(original["overhangRatio"]) != _d(overhang):
            return None, "원본 방향 값 불일치"
        if any(r["code"] not in AXES for r in rows) or not _dimensions_match(
            bbox, rows
        ):
            return None, "방향별 치수 불일치"
    except (KeyError, TypeError, ValueError, StopIteration):
        return None, "방향 측정 형식 오류"
    candidates = [
        {
            "axis": AXES[r["code"]],
            "code": r["code"],
            "w": _d(r["bboxMm"]["x"]),
            "d": _d(r["bboxMm"]["y"]),
            "h": _d(r["bboxMm"]["z"]),
            "overhangRatio": r["overhangRatio"],
        }
        for r in rows
    ]
    candidates.sort(
        key=lambda c: (
            c["h"],
            AXIS_RANK.index(c["axis"]),
            ORIENTATION_CODES.index(c["code"]),
        )
    )
    measured_original = next(c for c in candidates if c["code"] == "ORIGINAL")
    if _fits(measured_original, build):
        return {**measured_original, "buildVolume": "PASS"}, None
    rotated = next((c for c in candidates if _fits(c, build)), None)
    if rotated:
        return {**rotated, "buildVolume": "WARN"}, None
    return {**measured_original, "buildVolume": "FAIL"}, None


def _wall_local(a):
    """wall-local-measurement.ts assessWallLocal -> (value, excluded, complete, reason)."""
    value = a.get("wallLocalMinMm")
    status = a.get("measurementStatus")
    entry = None
    if isinstance(status, dict) and status.get("schemaVersion") == 2:
        entry = status.get("wallLocalMinMm")
    if not isinstance(entry, dict):
        if value is None:
            return None, None, True, None  # a v1 row: P01 alone
        return None, None, False, "STATE_VALUE_CONFLICT"
    if entry.get("state") != "PROBED":
        return None, None, False, entry.get("reasonCode") or entry.get("state")
    if not _positive(value):
        return None, None, False, "INVALID_MEASURED_VALUE"
    excluded = entry.get("excludedObservation") or {}
    return value, excluded.get("minimumMm"), True, None


def _wall_verdict(value, rules, min_wall_mm):
    if value < _d(rules.min_wall_fail_mm):
        return "FAIL"
    return "WARN" if value < _d(min_wall_mm) else "PASS"


def _wall_check(a, min_wall_mm, rules):
    """evaluate-dfm.ts minWallCheck + applyWallNotice."""
    p01 = a.get("wallThicknessP01Mm")
    local, excluded, complete, reason = _wall_local(a)
    values = [_d(v) for v in (p01, local) if v is not None]
    if not values:
        return _unmeasured(
            "MIN_WALL", f"벽 두께 측정 미완료({reason or 'NO_WALL'})", measured=None
        )
    value = min(values)
    verdict = _wall_verdict(value, rules, min_wall_mm)
    check = {
        "ruleCode": "MIN_WALL",
        "verdict": verdict,
        "measured": round(float(value), 3),
        "threshold": min_wall_mm,
    }
    if not (complete and p01 is not None) and verdict != "FAIL":
        # The service keeps only a FAIL that P01 already proves (108 BE reply).
        return {
            **check,
            "verdict": "UNMEASURED",
            "note": f"국소 벽 측정 미완료({reason or 'NO_P01'})",
        }
    if excluded is not None and verdict == "PASS":
        unfiltered = _wall_verdict(min(value, _d(excluded)), rules, min_wall_mm)
        if RANK[unfiltered] > RANK[verdict]:
            # A notice the customer does not have to accept (dfm-rules.ts waivesAck).
            return {
                **check,
                "verdict": "WARN",
                "wallNotice": "EXCLUDED_SHORT",
                "note": "제외한 짧은 관측(모서리·뾰족한 끝) 안내",
            }
    return check


def _pin_note(pin):
    """pin-split.ts assessPinSplit, as the reason of a NOT_RUN feature WARN."""
    if not isinstance(pin, dict):
        return None
    state, p01 = pin.get("state"), pin.get("p01State")
    if state in NO_PIN_REMOVED and p01 in NO_PIN_REMOVED:
        return "NO_PIN_REMOVED"
    if state != "APPLIED" and p01 != "APPLIED":
        return None
    return "PIN_MEASURED"


def _feature_pending(check, reason):
    """A MIN_FEATURE the backend holds back (no check in the quote)."""
    return {**check, "verdict": "UNMEASURED", "note": f"미세 피처({reason})"}


def _feature_not_run(check, a, entry):
    """NOT_RUN: the quote shows a WARN without a value (S15P31D110-243), not a pending rule."""
    diagnostics = a.get("analysisDiagnostics") or {}
    pin = _pin_note(diagnostics.get("pinSplit"))
    note = f"미세 피처 자동 검사 범위 밖({entry.get('reasonCode')})"
    return {**check, "verdict": "WARN", "note": note, **({"pin": pin} if pin else {})}


def _absence_reason(entry):
    """NONE_DETECTED: the backend approves no absence profile today
    (verified-feature-profiles.ts), so complete evidence is still held back."""
    evidence = entry.get("evidence") or {}
    complete = (
        evidence.get("inspectionCompleted") is True
        and evidence.get("scopeSupported") is True
        and evidence.get("detectedCount") == 0
    )
    return "UNAPPROVED_ABSENCE_PROFILE" if complete else "ABSENCE_EVIDENCE_INCOMPLETE"


def _feature_check(a, rules):
    """min-feature-measurement.ts assessMinFeature + evaluate-dfm.ts scalarChecks."""
    limit = rules.min_feature_warn_mm
    check = {"ruleCode": "MIN_FEATURE", "threshold": limit}
    status = a.get("measurementStatus")
    entry = status.get("minFeatureMm") if isinstance(status, dict) else None
    value = a.get("minFeatureMm")
    if not isinstance(entry, dict):
        return _feature_pending(
            check, "INVALID_STATUS_JSON" if status is not None else "NO_STATUS"
        )
    state = entry.get("state")
    if state == "MEASURED":
        if not _positive(value):
            return _feature_pending(check, "INVALID_MEASURED_VALUE")
        verdict = "WARN" if _d(value) < _d(limit) else "PASS"
        return {**check, "verdict": verdict, "measured": round(float(value), 3)}
    if value is not None:
        return _feature_pending(check, "STATE_VALUE_CONFLICT")
    if state == "NOT_RUN":
        return _feature_not_run(check, a, entry)
    if state == "FAILED":
        return _feature_pending(check, f"측정 실패 {entry.get('reasonCode')}")
    return _feature_pending(check, _absence_reason(entry))


def _cavity_check(cavity):
    """evaluate-dfm.ts checkCavity; null means the cavity check did not finish."""
    if cavity is None:
        return _unmeasured("ENCLOSED_CAVITY", "닫힌 빈 공간 측정 미완료")
    return {"ruleCode": "ENCLOSED_CAVITY", "verdict": "WARN" if cavity else "PASS"}


def judge(analysis, min_wall_mm, rules=DfmRules()):
    """Checks in contract 7.1 form (without autoFixed, which the stage adds)."""
    selection, orientation_note = _orientation(analysis, rules.build_volume_mm)
    if selection is None:
        build = _unmeasured("BUILD_VOLUME", orientation_note)
        overhang = _unmeasured("OVERHANG", orientation_note)
    else:
        build = {
            "ruleCode": "BUILD_VOLUME",
            "verdict": selection["buildVolume"],
            "measured": {k: analysis["bboxMm"][k] for k in "xyz"},
            "orientation": selection["code"],
        }
        ratio = selection["overhangRatio"]
        overhang = {
            "ruleCode": "OVERHANG",
            "verdict": "WARN" if _d(ratio) > _d(rules.overhang_warn_ratio) else "PASS",
            "measured": ratio,
            "threshold": rules.overhang_warn_ratio,
            "note": f"출력 방향 {selection['code']} 기준",
        }
    checks = [
        build,
        _mesh_check(analysis),
        _wall_check(analysis, min_wall_mm, rules),
        _feature_check(analysis, rules),
        _cavity_check(analysis.get("hasEnclosedCavity")),
        overhang,
    ]
    measured = [c["verdict"] for c in checks if c["verdict"] != "UNMEASURED"]
    return {
        "verdict": max(measured, key=RANK.get) if measured else "PASS",
        "unmeasured": [c["ruleCode"] for c in checks if c["verdict"] == "UNMEASURED"],
        "checks": checks,
    }


def analyze(stl, workdir, seconds=ANALYSIS_SECONDS):
    """Run the integrated analyzer on one STL in mm, as the analysis worker would."""
    from mesh_measurement.analysis_budget import AnalysisBudget
    from mesh_measurement.integrated_analysis import analyze_file

    directory = Path(workdir) / ANALYSIS_DIR
    if directory.exists():
        shutil.rmtree(directory)
    directory.mkdir(parents=True)
    return analyze_file(
        Path(stl),
        "MM",
        dict(OFFICIAL_SETTINGS),
        directory,
        budget=AnalysisBudget(time.monotonic() + seconds),
    )


def _partial(stl, min_wall_mm, rules, reason):
    """The partial preview (dfm_preview), marked as such."""
    from . import dfm_preview

    fallback = dfm_preview.preview(stl, min_wall_mm, rules)
    fallback["source"] = "partial"
    fallback["fallbackReason"] = reason
    return fallback


def preview(stl, min_wall_mm, rules=DfmRules(), workdir=None, seconds=ANALYSIS_SECONDS):
    """Measure one STL with the integrated analyzer and judge it like the quote.

    If the analyzer cannot finish at all (input limits, deadline), the stage falls back to the
    partial preview so a result is still judged; `source` says which one ran.
    """
    from mesh_measurement.integrated_analysis import ANALYZER_VERSION
    from mesh_measurement.measurement import MeasurementError

    clock = time.perf_counter()
    workdir = Path(workdir) if workdir is not None else Path(stl).parent
    if seconds < MIN_ANALYSIS_SECONDS:
        return _partial(stl, min_wall_mm, rules, "TIME_BUDGET")
    try:
        analysis = analyze(stl, workdir, seconds)
    except (MeasurementError, TimeoutError) as error:
        return _partial(
            stl, min_wall_mm, rules, getattr(error, "code", type(error).__name__)
        )
    result = judge(analysis, min_wall_mm, rules)
    result["source"] = "official"
    result["analyzers"] = {"integrated": ANALYZER_VERSION}
    # What a later registration needs to tell that this analysis measured the same file.
    result["analysis"] = {
        "analyzerVersion": analysis.get("analyzerVersion"),
        "settings": dict(OFFICIAL_SETTINGS),
        "sourceSha256": (analysis.get("analysisDiagnostics") or {}).get("sourceSha256"),
        # which measurement the fine-feature value came from (local wall, pin width or a
        # detected feature): the same value as MIN_WALL is expected when it is the wall
        "minFeatureSource": (
            (analysis.get("analysisDiagnostics") or {}).get("globalMinFeature") or {}
        ).get("source"),
    }
    result["seconds"] = round(time.perf_counter() - clock, 2)
    return result
