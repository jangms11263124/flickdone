"""112 real plug-in; activate with the matching BE request version."""

import time

from mesh_measurement.analysis_budget import AnalysisBudget
from mesh_measurement.integrated_analysis import ANALYZER_VERSION, analyze_file
from mesh_measurement.measurement import MeasurementError

from .models import ParseFailure

__all__ = ["ANALYZER_VERSION", "analyze"]


def analyze(
    source, unit, settings, directory, *, remaining_seconds=None, progress=None
):
    # child.py passes the attempt budget (minus the upload reserve) only to analyzers that
    # declare it; 112 splits its stage deadlines inside it and never measures unbounded.
    # progress는 단계 진행 알림(로그용)이다. 결과·분석 키에는 들어가지 않는다 (S15P31D110-436)
    if type(remaining_seconds) not in (int, float) or not remaining_seconds > 0:
        raise ValueError("Parent execution budget required")
    try:
        return analyze_file(
            source,
            unit,
            settings,
            directory,
            budget=AnalysisBudget(time.monotonic() + remaining_seconds),
            progress=progress,
        )
    except MeasurementError as exc:
        # Do not relabel limits/unsupported input or native execution errors as parsing.
        if exc.code == "PARSE_ERROR":
            raise ParseFailure("ANALYZER_PARSE_ERROR") from exc
        raise
