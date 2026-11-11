"""S15P31D110-318: record the pinSplit summary BE uses for MIN_FEATURE.

Runs the real integrated analysis (the worker entry) on each file and keeps only
`analysisDiagnostics.pinSplit` plus the values a reviewer needs to read it. The
BE rule below is a reference copy of the rule proposed to BE (docs/ai/318,
finalised in the BE issue); the production rule lives in BE.

    python tools/pinsplit_cases.py <shapes dir> <shapes_metadata.csv> <out.json>
"""

import csv
import json
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mesh_measurement.analysis_budget import AnalysisBudget  # noqa: E402
from mesh_measurement.integrated_analysis import (  # noqa: E402
    ANALYZER_VERSION,
    analyze_file,
)

SETTINGS = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}

# Proposed to BE (S15P31D110-318). Anything outside this list, a missing key or
# null keeps today's WARN + customer acknowledgement.
NO_PIN_REMOVED = frozenset({"NOT_NEEDED", "NO_PIN", "ABANDONED", "NOT_APPLIED"})


def be_feature_class(summary, limit_mm):
    """Reference copy of the proposed BE MIN_FEATURE handling for one item."""
    if not isinstance(summary, dict):
        return "WARN_ACK_UNKNOWN"
    state, p01 = summary.get("state"), summary.get("p01State")
    if state in NO_PIN_REMOVED and p01 in NO_PIN_REMOVED:
        return "NOTICE_NO_ACK"
    if "APPLIED" in (state, p01):
        width = summary.get("minimumPinWidthMm")
        if isinstance(width, (int, float)) and width < limit_mm:
            return "WARN_ACK_PIN_BELOW_LIMIT"
        return "WARN_ACK_PIN_UNSIZED"
    return "WARN_ACK_UNKNOWN"


def analyze(path, unit="MM"):
    with tempfile.TemporaryDirectory() as folder:
        started = time.monotonic()
        result = analyze_file(
            Path(path),
            unit,
            SETTINGS,
            Path(folder),
            budget=AnalysisBudget(time.monotonic() + 600),
        )
        return result, time.monotonic() - started


def case(name, result, seconds, limit_mm, extra=None):
    split = result["analysisDiagnostics"]["pinSplit"]
    row = {
        "file": name,
        "pinSplit": split,
        "wallThicknessP01Mm": result["wallThicknessP01Mm"],
        "wallLocalMinMm": result["wallLocalMinMm"],
        "wallLocalState": result["measurementStatus"]["wallLocalMinMm"]["state"],
        "minFeatureState": result["measurementStatus"]["minFeatureMm"]["state"],
        "beFeatureClass": be_feature_class(split, limit_mm),
        "seconds": round(seconds, 2),
    }
    row.update(extra or {})
    return row


def main(shapes, metadata, out, limit_mm=0.3):
    rows = []
    with open(metadata, encoding="utf-8-sig") as handle:
        meta = list(csv.DictReader(handle))
    for item in meta:
        result, seconds = analyze(Path(shapes) / item["file_name"])
        rows.append(
            case(
                item["file_name"],
                result,
                seconds,
                limit_mm,
                {
                    "category": item["category"],
                    "expectedDfm": item["expected_dfm"],
                    "expectedReason": item["expected_dfm_reason"] or None,
                    "designMinFeatureMm": float(item["design_min_feature_mm"])
                    if item["design_min_feature_mm"]
                    else None,
                },
            )
        )
        print(rows[-1]["file"], rows[-1]["pinSplit"]["state"], flush=True)
    Path(out).write_text(
        json.dumps(
            {
                "analyzerVersion": ANALYZER_VERSION,
                "settings": SETTINGS,
                "featureLimitMm": limit_mm,
                "cases": rows,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main(*sys.argv[1:4])
