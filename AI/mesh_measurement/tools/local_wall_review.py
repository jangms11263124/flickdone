"""Evaluation-only simulation of BE's proposed MIN_WALL rule, not runtime DFM."""

from decimal import Decimal
import math


def finite_positive(value):
    return type(value) in (int, float) and math.isfinite(value) and value > 0


def verdict(value, fail_below, warn_below):
    if not finite_positive(value):
        return "ANALYSIS_FAILED"
    actual = Decimal(str(value))
    if actual < Decimal(str(fail_below)):
        return "FAIL"
    if actual < Decimal(str(warn_below)):
        return "WARN"
    return "PASS"


def compare(row, result, policy):
    """Gold labels are used here only, after the file-only measurement finishes."""
    material = next(
        (m for m in policy["materials"] if m["code"] == row["recommended_material"]),
        None,
    )
    fail = policy["dfm_rules"]["min_wall_mm"]["fail_below"]
    if material is None or not finite_positive(material.get("min_wall_mm")):
        raise ValueError("Unknown material wall policy")
    warn = material["min_wall_mm"]
    if not finite_positive(fail) or warn < fail:
        raise ValueError("Invalid wall policy thresholds")
    p01 = result["wallThicknessP01Mm"]
    local = result["localWallInspection"]
    old = verdict(p01, fail, warn)
    measured = (
        result["wallThicknessMeasurement"]["state"] == "MEASURED"
        and local["state"] == "PROBED"
        and finite_positive(p01)
        and finite_positive(local["minimumObservedMm"])
    )
    combined = min(p01, local["minimumObservedMm"]) if measured else None
    proposed = verdict(combined, fail, warn)
    thin = row["category"] == "dfm_thin_wall"
    return {
        "p01OnlyVerdict": old,
        "proposedWallVerdict": proposed,
        "combinedObservedMm": combined,
        "failBelowMm": fail,
        "materialWarnBelowMm": warn,
        "newFail": proposed == "FAIL" and old != "FAIL",
        "newWarn": proposed == "WARN" and old == "PASS",
        "conflictsWithOverallPassLabel": proposed == "FAIL"
        and row["expected_dfm"] == "PASS",
        "thinWallReferenceMatched": proposed == row["expected_dfm"] if thin else None,
        "meaning": "Proposed wall-only rule simulation; not whole DFM or approval",
    }


def compare_provisional(row, result, policy):
    """Reference BE proposal: do not auto-upgrade a verdict by excluding evidence."""
    record = compare(row, result, policy)
    candidate = record["proposedWallVerdict"]
    record.update(
        candidateWallVerdict=candidate,
        unfilteredWallVerdict=None,
        requiresReview=False,
        reviewReason=None,
    )
    if candidate == "ANALYSIS_FAILED":
        return record
    local = result["localWallInspection"]
    raw = local.get("rawMinimumObservedMm")
    count = local.get("excludedProbeCount")
    observation = local.get("excludedObservation")
    valid_count = type(count) is int and count >= 0
    excluded_valid = (
        observation is None
        if count == 0
        else isinstance(observation, dict)
        and finite_positive(observation.get("minimumMm"))
    )
    excluded = (
        observation["minimumMm"]
        if isinstance(observation, dict)
        and finite_positive(observation.get("minimumMm"))
        else local["minimumObservedMm"]
    )
    if (
        not valid_count
        or "excludedObservation" not in local
        or not excluded_valid
        or not finite_positive(raw)
        or raw != min(local["minimumObservedMm"], excluded)
    ):
        record.update(
            proposedWallVerdict="ANALYSIS_FAILED",
            reviewReason="LOCAL_WALL_EXCLUSION_EVIDENCE_INVALID",
        )
        return record
    unfiltered = verdict(
        min(result["wallThicknessP01Mm"], raw),
        record["failBelowMm"],
        record["materialWarnBelowMm"],
    )
    record["unfilteredWallVerdict"] = unfiltered
    rank = {"PASS": 0, "WARN": 1, "FAIL": 2}
    if rank[unfiltered] > rank[candidate]:
        record.update(
            proposedWallVerdict="REVIEW_REQUIRED",
            requiresReview=True,
            reviewReason="EXCLUDED_OBSERVATION_IMPROVES_VERDICT",
        )
    record["thinWallReferenceMatched"] = (
        record["proposedWallVerdict"] == row["expected_dfm"]
        if row["category"] == "dfm_thin_wall"
        else None
    )
    return record


def summarize(report):
    rows = report["results"]
    complete = len(rows) == report["planned"] and not report.get("runError")
    thin = [r for r in rows if r["category"] == "dfm_thin_wall"]
    report.update(
        executed=len(rows),
        unexecuted=report["planned"] - len(rows),
        completion="COMPLETE" if complete else "INCOMPLETE",
        probed=sum(r["local"]["state"] == "PROBED" for r in rows),
        notRun=sum(r["local"]["state"] == "NOT_RUN" for r in rows),
        failed=sum(r["local"]["state"] == "FAILED" for r in rows),
        newFailCases=[r["file"] for r in rows if r["comparison"]["newFail"]],
        reviewRequiredCases=[
            r["file"] for r in rows if r["comparison"].get("requiresReview")
        ],
        overallPassContradictions=[
            r["file"] for r in rows if r["comparison"]["conflictsWithOverallPassLabel"]
        ],
        thinWallExecuted=len(thin),
        thinWallMatched=sum(
            r["comparison"]["thinWallReferenceMatched"] is True for r in thin
        ),
        globalDfmAccuracy=None,
        measurementAcceptedForProduction=False,
    )


def compare_be_reply(row, result, policy):
    """10/30 BE reply reference only; never mutates a quote or job state."""
    record = compare_provisional(row, result, policy)
    incomplete = record["proposedWallVerdict"] == "ANALYSIS_FAILED"
    candidate = record["candidateWallVerdict"]
    if incomplete:
        # A known failing P01 cannot become safe because the local probe failed.
        candidate = "FAIL" if record["p01OnlyVerdict"] == "FAIL" else None
    reasons = []
    if candidate == "FAIL":
        reasons.append("DFM_FAIL")
    if incomplete:
        reasons.append("ANALYSIS_FAILED")
    elif record["requiresReview"]:
        reasons.append("MIN_WALL_UNCERTAIN")
    record.update(
        candidateWallVerdict=candidate,
        proposedWallVerdict=candidate if candidate is not None else "ANALYSIS_FAILED",
        analysisIncomplete=incomplete,
        requiresReview=bool(reasons),
        reviewReasons=reasons,
        reviewReason="MIN_WALL_UNCERTAIN" if "MIN_WALL_UNCERTAIN" in reasons else None,
        quoteStateReference="IN_REVIEW" if reasons else "NORMAL_FLOW",
        workerOutcomeReference="SUCCEEDED_WITH_MEASUREMENT_STATUS",
        automaticRetryReference=False,
        meaning="10/30 BE reply wall-only reference; not BE/DB execution or whole DFM",
    )
    return record
