"""108 opt-in extension; preserve the archived 104/107 entry points and contracts."""

from .inspection import _inspect_geometry
from .inspection_settings import InspectionSettings
from .measurement import Limits, MeasurementError, load_geometry_file
from .output_files import validate_output, write_output
from .wall_settings import WALL_VERSION, WallSettings, wall_settings_hash
from .wall_thickness import measure_verified_wall
from .local_wall import inspect_local_wall
from .wall_pins import split_p01
from .wall_resolution import apply_report_resolution


def _inspect_wall(geometry, unit, wall_settings, inspection_settings, limits):
    inspection, target = _inspect_geometry(geometry, unit, inspection_settings, limits)
    samples, pin_out = {}, {}
    value, record = measure_verified_wall(
        target, inspection, wall_settings, samples_out=samples
    )
    local = inspect_local_wall(target, inspection, wall_settings, pin_out=pin_out)
    value, record = split_p01(
        value, record, samples, pin_out.get("splitter"), wall_settings
    )
    value, record, local = apply_report_resolution(
        value, record, local, wall_settings.report_resolution_mm
    )
    result = {
        **inspection,
        "schemaVersion": "mesh-wall-inspection-v2",
        "analyzerVersion": WALL_VERSION,
        "unit": "MM",
        "inspectionStatus": inspection["status"],
        "status": "MESH_WALL_MEASURED"
        if record["state"] == "MEASURED"
        else "MESH_WALL_INCOMPLETE",
        "wallMeasurementComplete": record["state"] == "MEASURED",
        "inspectionAnalyzerVersion": inspection["analyzerVersion"],
        "inspectionSettingsHash": inspection["settingsHash"],
        "settingsHash": wall_settings_hash(inspection["settingsHash"], wall_settings),
        "wallThicknessP01Mm": value,
        "wallThicknessMeasurement": record,
        "localWallInspection": local,
        "wallSafetyComplete": False,
        "quoteReady": False,
    }
    if record["state"] == "MEASURED":
        result["unchecked"] = [
            name for name in inspection["unchecked"] if name != "wallThickness"
        ]
    else:
        result["incompleteMeasurements"] = [
            *inspection["incompleteMeasurements"],
            "wallThicknessP01Mm",
        ]
    result["unchecked"] = [*result["unchecked"], "globalWallCoverage"]
    result["incompleteMeasurements"] = [
        *result["incompleteMeasurements"],
        "globalWallCoverage",
    ]
    return result, target


def inspect_wall_geometry(
    geometry,
    unit,
    wall_settings=WallSettings(),
    inspection_settings=InspectionSettings(),
    limits=Limits(),
):
    result, _ = _inspect_wall(
        geometry, unit, wall_settings, inspection_settings, limits
    )
    return result


def inspect_wall_file(
    path,
    unit,
    output_path=None,
    wall_settings=WallSettings(),
    inspection_settings=InspectionSettings(),
    limits=Limits(),
):
    validate_output(path, output_path)
    if unit == "INCH" and output_path is None:
        raise MeasurementError("OUTPUT_REQUIRED")
    geometry, metadata = load_geometry_file(path, unit, limits)
    result, target = _inspect_wall(
        geometry, unit, wall_settings, inspection_settings, limits
    )
    result["sourceSha256"] = metadata.pop("sourceSha256")
    result["normalization"].update(metadata)
    if result["outputRequired"]:
        if output_path is None:
            raise MeasurementError("OUTPUT_REQUIRED")
        result["outputArtifact"] = write_output(target, output_path)
    return result
