"""Test-only BE child transport for 108; never a production WORKER_ANALYZER.

Returns partial wall measurements. The BE completeness validator must reject them.
112 remains responsible for the final analyzer, artifacts and complete result.
"""

from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.wall_analysis import inspect_wall_file
from mesh_measurement.wall_settings import WALL_VERSION, WallSettings

ANALYZER_VERSION = WALL_VERSION


def analyze(source_path, unit, settings, workdir):
    return inspect_wall_file(
        source_path,
        unit,
        workdir / "wall-mm.obj",
        wall_settings=WallSettings(**settings.get("wall", {})),
        inspection_settings=InspectionSettings(**settings.get("inspection", {})),
    )
