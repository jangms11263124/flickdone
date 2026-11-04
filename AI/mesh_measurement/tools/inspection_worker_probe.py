"""Test-only real geometry probe for BE160 process transport, not a final analyzer.

Never configure this module as the production WORKER_ANALYZER: it deliberately
returns a partial inspection which the worker's completeness validator rejects.
"""

from mesh_measurement.inspection import inspect_file
from mesh_measurement.inspection_settings import INSPECTOR_VERSION, InspectionSettings

ANALYZER_VERSION = INSPECTOR_VERSION


def analyze(source_path, unit, settings, workdir):
    return inspect_file(
        source_path,
        unit,
        workdir / "inspection-mm.obj",
        InspectionSettings(**settings.get("inspection", {})),
    )
