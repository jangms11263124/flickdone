"""Regression of MR !79: bounded diagnostics, fail-clean output, dependency errors."""

from contextlib import redirect_stdout
import hashlib
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import networkx
import numpy as np
from scipy.spatial import QhullError
import trimesh

from mesh_measurement import MeasurementError
from mesh_measurement.inspect_cli import main
from mesh_measurement.inspection import inspect_file, inspect_geometry
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.measurement import (
    MAX_BINARY_TRIANGLES,
    MAX_FILE_BYTES,
    load_geometry_file,
    normalize_geometry_mm,
)
from mesh_measurement.mesh_diagnostics import _intersection_check
from mesh_measurement.output_files import write_output, _publish_new


class ReviewRegressionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.folder = Path(self.directory.name)
        self.box = trimesh.creation.box(extents=[10, 20, 30])
        self.source = self.folder / "source.stl"
        self.source.write_bytes(self.box.export(file_type="stl"))
        self.output = self.folder / "output.obj"

    def assert_error(self, code, operation):
        with self.assertRaises(MeasurementError) as caught:
            operation()
        self.assertEqual(caught.exception.code, code)

    def test_triangle_limit_is_inclusive_and_does_not_call_backend_above_limit(self):
        native = SimpleNamespace(is_self_intersecting=Mock(return_value=False))
        settings = InspectionSettings(
            self_intersection_max_triangles=12, self_intersection_backend="native"
        )
        result, check = _intersection_check(native, 12, settings)
        self.assertIs(result, False)
        self.assertEqual(check["state"], "MEASURED")
        native.is_self_intersecting.assert_called_once()
        native.is_self_intersecting.reset_mock()
        result, check = _intersection_check(native, 13, settings)
        self.assertIsNone(result)
        self.assertEqual(check["state"], "NOT_RUN")
        self.assertEqual(check["reasonCode"], "TRIANGLE_LIMIT_EXCEEDED")
        native.is_self_intersecting.assert_not_called()

    def test_unchecked_original_never_looks_like_no_repair_needed(self):
        settings = InspectionSettings(self_intersection_max_triangles=11)
        with patch("mesh_measurement.mesh_repair._repair_operations") as repair:
            result = inspect_geometry(self.box, "MM", settings)
        self.assertEqual(result["status"], "MESH_INCOMPLETE")
        self.assertIsNone(result["repairStatus"])
        self.assertIsNone(result["hasSelfIntersection"])
        self.assertFalse(result["diagnosticsComplete"])
        self.assertIsNone(result["volumeMm3"])
        self.assertIsNone(result["overhangRatio"])
        self.assertEqual(result["orientations"], [])
        self.assertEqual(result["repairAttempt"]["operations"], [])
        self.assertIn("hasSelfIntersection", result["incompleteMeasurements"])
        repair.assert_not_called()

    def test_unchecked_repair_candidate_is_not_selected_or_approved(self):
        opened = self.box.copy()
        opened.update_faces(np.arange(12) != 3)
        result = inspect_geometry(
            opened, "MM", InspectionSettings(self_intersection_max_triangles=11)
        )
        self.assertFalse(result["hasSelfIntersection"])
        self.assertIsNone(
            result["repairAttempt"]["candidateDiagnostics"]["hasSelfIntersection"]
        )
        self.assertIsNone(result["repairStatus"])
        self.assertEqual(result["measuredTarget"], "ORIGINAL")
        self.assertFalse(result["normalization"]["repairApplied"])
        self.assertIn("repaired.hasSelfIntersection", result["incompleteMeasurements"])
        self.assertIsNone(result["volumeMm3"])

    def test_bad_output_is_rejected_before_expensive_analysis(self):
        self.output.write_bytes(b"existing")
        cases = [
            (self.folder / "wrong.ply", "OUTPUT_FORMAT_UNSUPPORTED"),
            (self.source, "OUTPUT_IS_SOURCE"),
            (self.output, "OUTPUT_ALREADY_EXISTS"),
            (self.folder / "missing/out.obj", "OUTPUT_WRITE_ERROR"),
        ]
        with patch("mesh_measurement.inspection.load_geometry_file") as load:
            for destination, code in cases:
                with self.subTest(code=code):
                    self.assert_error(
                        code, lambda: inspect_file(self.source, "INCH", destination)
                    )
            self.assert_error(
                "OUTPUT_REQUIRED", lambda: inspect_file(self.source, "INCH")
            )
        load.assert_not_called()
        self.assertEqual(self.output.read_bytes(), b"existing")

    def test_mid_write_failure_cleans_temporary_and_allows_retry(self):
        def broken_lines(mesh):
            yield "# partial\n"
            raise OSError("simulated full disk")

        with patch("mesh_measurement.output_files._obj_lines", broken_lines):
            self.assert_error(
                "OUTPUT_WRITE_ERROR", lambda: write_output(self.box, self.output)
            )
        self.assertFalse(self.output.exists())
        self.assertEqual(list(self.folder.glob(".*.tmp")), [])
        artifact = write_output(self.box, self.output)
        self.assertEqual(artifact["unit"], "MM")

    def test_binary_stl_output_has_fixed_size_and_same_geometry(self):
        output = self.folder / "output.stl"
        artifact = write_output(self.box, output)
        data = output.read_bytes()
        self.assertEqual(artifact["format"], "STL")
        self.assertEqual(len(data), 84 + 50 * len(self.box.faces))
        self.assertEqual(int.from_bytes(data[80:84], "little"), len(self.box.faces))
        self.assertEqual(artifact["sha256"], hashlib.sha256(data).hexdigest())
        loaded, _ = load_geometry_file(output, "MM")
        loaded, _ = normalize_geometry_mm(loaded, "MM")
        self.assertEqual(len(loaded.faces), len(self.box.faces))
        np.testing.assert_array_equal(loaded.extents, [10, 20, 30])
        self.assertAlmostEqual(loaded.volume, 6000)
        # Largest parser-accepted mesh still fits the common upload limit.
        self.assertLessEqual(84 + 50 * MAX_BINARY_TRIANGLES, MAX_FILE_BYTES)

    def test_binary_stl_degenerate_face_gets_zero_normal_not_nan(self):
        mesh = trimesh.Trimesh(
            vertices=[[0, 0, 0], [1, 0, 0], [2, 0, 0]], faces=[[0, 1, 2]], process=False
        )
        output = self.folder / "flat.stl"
        write_output(mesh, output)
        normal = np.frombuffer(output.read_bytes()[84:96], dtype="<f4")
        np.testing.assert_array_equal(normal, [0, 0, 0])

    def test_far_thin_wall_keeps_its_size_in_stl(self):
        # MR !133 review: 0.405 mm wall at x = 900,000 mm became 0.375 mm in float32
        plate = trimesh.creation.box(extents=[0.405, 10, 20])
        plate.apply_translation([900_000, 0, 0])
        far = np.float32(900_000 + 0.2025) - np.float32(900_000 - 0.2025)
        self.assertEqual(float(far), 0.375)  # what storing in place would do
        output = self.folder / "far.stl"
        artifact = write_output(plate, output)
        np.testing.assert_allclose(artifact["translationMm"], [-900_000, 0, 0])
        self.assertLessEqual(artifact["maxCoordinateErrorMm"], 1e-6)
        loaded, _ = load_geometry_file(output, "MM")
        loaded, _ = normalize_geometry_mm(loaded, "MM")
        np.testing.assert_allclose(loaded.extents, [0.405, 10, 20], atol=1e-6)
        np.testing.assert_allclose(loaded.bounds.mean(axis=0), [0, 0, 0], atol=1e-6)
        self.assertAlmostEqual(loaded.volume, plate.volume, places=4)

    def test_stl_refuses_output_that_float32_cannot_hold(self):
        # ends at +-750,000.15 mm: float32 steps there are 0.0625 mm
        long_bar = trimesh.creation.box(extents=[1_500_000.3, 1, 1])
        merged = trimesh.Trimesh(
            vertices=[[-100, 0, 0], [100, 0, 0], [0, 1, 0], [100 + 1e-7, 0, 0]],
            faces=[[0, 1, 2], [0, 2, 3]],
            process=False,
        )
        for name, mesh in (("span", long_bar), ("merge", merged)):
            with self.subTest(case=name):
                output = self.folder / f"{name}.stl"
                self.assert_error(
                    "OUTPUT_PRECISION_LOSS", lambda: write_output(mesh, output)
                )
                self.assertFalse(output.exists())
                self.assertEqual(list(self.folder.glob(".*.tmp")), [])

    def test_fsync_and_publish_failure_do_not_leave_final_files(self):
        for name in ("os.fsync", "_publish_new"):
            with self.subTest(operation=name):
                with patch(
                    "mesh_measurement.output_files." + name,
                    side_effect=OSError("simulated failure"),
                ):
                    self.assert_error(
                        "OUTPUT_WRITE_ERROR",
                        lambda: write_output(self.box, self.output),
                    )
                self.assertFalse(self.output.exists())
                self.assertEqual(list(self.folder.glob(".*.tmp")), [])

    def test_competing_writer_is_not_overwritten_at_publication(self):
        def competitor(source, destination):
            Path(destination).write_bytes(b"another writer")
            return _publish_new(source, destination)

        with patch("mesh_measurement.output_files._publish_new", competitor):
            self.assert_error(
                "OUTPUT_ALREADY_EXISTS", lambda: write_output(self.box, self.output)
            )
        self.assertEqual(self.output.read_bytes(), b"another writer")
        self.assertEqual(list(self.folder.glob(".*.tmp")), [])

    def test_known_dependency_and_library_errors_have_json_exit_two(self):
        self.box.update_faces(np.arange(12) != 3)
        self.source.write_bytes(self.box.export(file_type="stl"))
        exceptions = [
            (ImportError("missing"), "REPAIR_DEPENDENCY_UNAVAILABLE"),
            (networkx.NetworkXError("graph failed"), "REPAIR_EXECUTION_FAILED"),
            (QhullError("qhull failed"), "REPAIR_EXECUTION_FAILED"),
        ]
        for exception, code in exceptions:
            with self.subTest(exception=type(exception).__name__):
                stream = io.StringIO()
                with (
                    patch(
                        "mesh_measurement.mesh_repair._repair_operations",
                        side_effect=exception,
                    ),
                    patch(
                        "sys.argv",
                        [
                            "inspect_cli",
                            str(self.source),
                            "--unit",
                            "MM",
                            "--output",
                            str(self.output),
                        ],
                    ),
                    redirect_stdout(stream),
                ):
                    result = main()
                self.assertEqual(result, 2)
                self.assertEqual(json.loads(stream.getvalue())["error"]["code"], code)
        self.assertFalse(self.output.exists())
