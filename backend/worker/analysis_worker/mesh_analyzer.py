"""112 real plug-in. Do not activate before BE219/220 and version agreement."""

from mesh_measurement.analysis_budget import AnalysisBudget
from mesh_measurement.integrated_analysis import ANALYZER_VERSION, analyze_file
from mesh_measurement.measurement import MeasurementError

from .execution_context import deadline
from .models import ParseFailure

__all__ = ["ANALYZER_VERSION", "analyze"]


def analyze(source, unit, settings, directory):
    limit = deadline.get()
    if limit is None:
        raise ValueError("Parent execution deadline required")
    try:
        return analyze_file(
            source, unit, settings, directory, budget=AnalysisBudget(limit)
        )
    except MeasurementError as exc:
        # Do not relabel limits/unsupported input or native execution errors as parsing.
        if exc.code == "PARSE_ERROR":
            raise ParseFailure("ANALYZER_PARSE_ERROR") from exc
        raise
