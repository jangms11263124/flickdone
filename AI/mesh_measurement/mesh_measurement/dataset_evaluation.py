"""Pinned official dataset comparison, not DFM or manufacturing approval."""

import csv
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import io
import json
import math
from pathlib import Path
import tempfile
import zipfile

import numpy as np
import trimesh

from .measurement import ANALYZER_VERSION, MeasurementError, measure_file

PREFIX = "orinu_ssafy_dummy_data_v1/"
MEASUREMENT_ABSOLUTE_ALLOWANCE = 0.0001


def reference_tolerance(text, scale=1, maximum_step=None):
    """Half the last displayed decimal place, converted to measurement units."""
    value = Decimal(text)
    if not value.is_finite():
        raise ValueError("Non-finite reference")
    step = Decimal(10) ** value.as_tuple().exponent
    if maximum_step is not None:
        step = min(step, Decimal(maximum_step))
    return float(step / 2 * scale) + MEASUREMENT_ABSOLUTE_ALLOWANCE


def numeric_check(actual, reference, scale=1, maximum_step=None):
    expected = float(reference) * scale
    tolerance = reference_tolerance(reference, scale, maximum_step)
    passed = (
        isinstance(actual, (int, float))
        and not isinstance(actual, bool)
        and math.isfinite(actual)
        and abs(actual - expected) <= tolerance
    )
    return {
        "actual": str(actual)
        if isinstance(actual, float) and not math.isfinite(actual)
        else actual,
        "expected": expected,
        "tolerance": tolerance,
        "passed": passed,
    }


def compare_measurement(measured, row, expected_volume_status):
    checks = {
        "area": numeric_check(
            measured["surfaceAreaMm2"], row["surface_area_cm2"], 100, "0.001"
        ),
        "triangles": {
            "actual": measured["triangleCount"],
            "expected": int(row["triangle_count"]),
            "passed": measured["triangleCount"] == int(row["triangle_count"]),
        },
        "watertight": {
            "actual": measured["isWatertight"],
            "expected": row["is_watertight"] == "True",
            "passed": measured["isWatertight"] == (row["is_watertight"] == "True"),
        },
        "volumeStatus": {
            "actual": measured["volumeStatus"],
            "expected": expected_volume_status,
            "passed": measured["volumeStatus"] == expected_volume_status,
        },
    }
    for axis in "xyz":
        checks["bbox_" + axis] = numeric_check(
            measured["bboxMm"][axis], row["bbox_" + axis + "_mm"], maximum_step="0.01"
        )
    if expected_volume_status == "BASIC_CHECKS_ONLY":
        checks["volume"] = numeric_check(
            measured["volumeMm3"], row["volume_cm3"], 1000, "0.001"
        )
    else:
        checks["volumeWithheld"] = {
            "actual": measured["volumeMm3"],
            "expected": None,
            "passed": measured["volumeMm3"] is None,
        }
    checks["quoteReady"] = {
        "actual": measured["quoteReady"],
        "expected": False,
        "passed": measured["quoteReady"] is False,
    }
    return checks


def load_rows(archive, manifest):
    data = archive.read(PREFIX + "shapes_metadata.csv")
    if hashlib.sha256(data).hexdigest() != manifest["metadataSha256"]:
        raise ValueError("Metadata hash mismatch")
    rows = list(csv.DictReader(io.StringIO(data.decode("utf-8-sig"))))
    names = [row["file_name"] for row in rows]
    members = [n for n in archive.namelist() if n.endswith(".stl")]
    if len(rows) != manifest["caseCount"] or len(set(names)) != len(rows):
        raise ValueError("Dataset count or duplicate filename mismatch")
    if set(members) != {PREFIX + "shapes/" + n for n in names}:
        raise ValueError("STL and metadata correspondence mismatch")
    for name in names:
        if Path(name).name != name or "/" in name or "\\" in name:
            raise ValueError("Unsafe fixture filename")
    return rows


def summarize(report):
    report["executed"] = len(report["results"])
    report["passed"] = sum(r["passed"] for r in report["results"])
    report["failed"] = report["executed"] - report["passed"]
    report["unexecuted"] = report["planned"] - report["executed"]
    complete = report["unexecuted"] == 0 and not (
        report.get("runError") or report.get("inputError")
    )
    report["completion"] = "COMPLETE" if complete else "INCOMPLETE"
    report["referenceAgreementRate"] = (
        report["passed"] / report["planned"]
        if report["completion"] == "COMPLETE"
        else None
    )
    return report


def evaluate_archive(archive_path, manifest_path, measure=measure_file):
    manifest_bytes = Path(manifest_path).read_bytes()
    manifest = json.loads(manifest_bytes)
    report = {
        "suite": "official-basic-reference-v1",
        "planned": manifest["caseCount"],
        "results": [],
        "analyzerVersion": ANALYZER_VERSION,
        "runAt": datetime.now(timezone.utc).isoformat(),
        "dependencyVersions": {"trimesh": trimesh.__version__, "numpy": np.__version__},
        "sourceHashes": {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(Path(__file__).parent.glob("*.py"))
        },
        "archiveSha256": None,
        "manifestSha256": hashlib.sha256(manifest_bytes).hexdigest(),
        "tolerancePolicy": manifest["tolerancePolicy"],
        "dfmEvaluated": False,
        "manufacturingAccuracyEvaluated": False,
        "teamAcceptanceCriteriaAgreed": False,
    }
    try:
        report["archiveSha256"] = hashlib.sha256(
            Path(archive_path).read_bytes()
        ).hexdigest()
    except OSError:
        report["inputError"] = "ARCHIVE_READ_ERROR"
        return summarize(report)
    if report["archiveSha256"] != manifest["archiveSha256"]:
        report["inputError"] = "ARCHIVE_HASH_MISMATCH"
        return summarize(report)
    try:
        with zipfile.ZipFile(archive_path) as archive:
            rows = load_rows(archive, manifest)
            with tempfile.TemporaryDirectory() as directory:
                for row in rows:
                    entry = evaluate_row(
                        archive, row, Path(directory), manifest, measure
                    )
                    report["results"].append(entry)
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
        report["runError"] = "INPUT_OR_EXECUTION_ERROR"
    except KeyboardInterrupt:
        report["runError"] = "INTERRUPTED"
    return summarize(report)


def evaluate_row(archive, row, directory, manifest, measure):
    name = row["file_name"]
    target = directory / name
    target.write_bytes(archive.read(PREFIX + "shapes/" + name))
    try:
        result = measure(target, "MM")
        status = manifest["withheldVolumeStatuses"].get(
            row["shape_id"], "BASIC_CHECKS_ONLY"
        )
        checks = compare_measurement(result, row, status)
        return {
            "file": name,
            "shapeId": row["shape_id"],
            "sourceSha256": result["sourceSha256"],
            "checks": checks,
            "passed": all(c["passed"] for c in checks.values()),
        }
    except MeasurementError as exc:
        return {
            "file": name,
            "shapeId": row["shape_id"],
            "error": exc.code,
            "passed": False,
        }
    finally:
        target.unlink()
