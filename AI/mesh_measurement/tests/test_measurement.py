"""Known shapes and counterexamples, independent of manufacturing policies."""

import json
import hashlib
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement import Limits, MeasurementError, measure_file, measure_geometry


class MeasurementTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.folder = Path(self.directory.name)
        self.box = trimesh.creation.box(extents=[10, 20, 30])

    def save(self, contents, name="shape.stl"):
        target = self.folder / name
        if isinstance(contents, str):
            contents = contents.encode("utf-8")
        target.write_bytes(contents)
        return target

    def assert_error(self, code, operation):
        with self.assertRaises(MeasurementError) as caught:
            operation()
        self.assertEqual(caught.exception.code, code)

    def test_box_binary_stl_known_answer(self):
        result = measure_file(self.save(self.box.export(file_type="stl")), "MM")
        self.assertEqual(result["bboxMm"], {"x": 10, "y": 20, "z": 30})
        self.assertAlmostEqual(result["volumeMm3"], 6000, places=7)
        self.assertAlmostEqual(result["surfaceAreaMm2"], 2200, places=7)
        self.assertEqual(result["triangleCount"], 12)
        self.assertTrue(result["isWatertight"])
        self.assertGreater(result["normalization"]["exactVertexMergeCount"], 0)
        self.assertFalse(result["quoteReady"])
        self.assertEqual(result["volumeStatus"], "BASIC_CHECKS_ONLY")
        json.dumps(result, allow_nan=False)

    def test_measurement_never_overwrites_original_stl(self):
        original = self.box.export(file_type="stl")
        path = self.save(original)
        measure_file(path, "INCH")
        self.assertEqual(path.read_bytes(), original)

    def test_ascii_stl_and_obj_match_binary(self):
        for file_type, name in (("stl_ascii", "a.stl"), ("obj", "a.obj")):
            with self.subTest(file_type=file_type):
                result = measure_file(
                    self.save(self.box.export(file_type=file_type), name), "MM"
                )
                self.assertAlmostEqual(result["volumeMm3"], 6000, places=7)
                self.assertAlmostEqual(result["surfaceAreaMm2"], 2200, places=7)

    def test_inch_scale_is_applied_once_to_each_dimension(self):
        box = trimesh.creation.box(extents=[1, 2, 3])
        path = self.save(box.export(file_type="obj"), "inch.obj")
        mm, inch = measure_file(path, "MM"), measure_file(path, "INCH")
        self.assertEqual(mm["volumeMm3"], 6)
        for axis, length in zip("xyz", (25.4, 50.8, 76.2)):
            self.assertAlmostEqual(inch["bboxMm"][axis], length, places=9)
        self.assertAlmostEqual(inch["surfaceAreaMm2"], 14193.52, places=7)
        self.assertAlmostEqual(inch["volumeMm3"], 98322.384, places=7)
        self.assertEqual(mm["sourceSha256"], inch["sourceSha256"])

    def test_open_box_retains_measurements_without_volume(self):
        mesh = trimesh.Trimesh(self.box.vertices, self.box.faces[:-1], process=False)
        result = measure_file(self.save(mesh.export(file_type="stl")), "MM")
        self.assertFalse(result["isWatertight"])
        self.assertIsNone(result["volumeMm3"])
        self.assertEqual(result["volumeStatus"], "OPEN_MESH")
        self.assertGreater(result["surfaceAreaMm2"], 0)

    def test_reversed_mesh_is_not_repaired_or_abs_volume(self):
        mesh = self.box.copy()
        mesh.invert()
        result = measure_geometry(mesh, "MM")
        self.assertTrue(result["isWatertight"])
        self.assertIsNone(result["volumeMm3"])
        self.assertEqual(result["volumeStatus"], "NON_POSITIVE_VOLUME")
        self.assertFalse(result["normalization"]["repairApplied"])

    def test_inconsistent_winding(self):
        mesh = self.box.copy()
        mesh.faces[0] = mesh.faces[0][::-1]
        result = measure_geometry(mesh, "MM")
        self.assertEqual(result["volumeStatus"], "INCONSISTENT_WINDING")
        self.assertIsNone(result["volumeMm3"])

    def test_scene_repeated_instance_and_transform(self):
        scene = trimesh.Scene()
        scene.add_geometry(self.box, geom_name="box", node_name="first")
        transform = np.eye(4)
        transform[0, 3] = 50
        scene.graph.update(frame_to="second", geometry="box", matrix=transform)
        result = measure_geometry(scene, "MM")
        self.assertEqual(result["bboxMm"], {"x": 60, "y": 20, "z": 30})
        self.assertEqual(result["triangleCount"], 24)
        self.assertAlmostEqual(result["surfaceAreaMm2"], 4400)
        self.assertEqual(result["volumeStatus"], "MULTIPLE_SHELLS_UNVERIFIED")

    def test_scene_reflection_does_not_become_valid_volume(self):
        scene = trimesh.Scene(self.box)
        scene.apply_transform(np.diag([-1, 1, 1, 1]))
        result = measure_geometry(scene, "MM")
        self.assertEqual(result["bboxMm"]["x"], 10)
        self.assertFalse(result["quoteReady"])

    def test_sphere_tessellation_within_one_percent(self):
        sphere = trimesh.creation.icosphere(subdivisions=3, radius=10)
        result = measure_geometry(sphere, "MM")
        expected_volume, expected_area = 4 / 3 * np.pi * 1000, 4 * np.pi * 100
        self.assertLess(abs(result["volumeMm3"] / expected_volume - 1), 0.01)
        self.assertLess(abs(result["surfaceAreaMm2"] / expected_area - 1), 0.01)

    def test_cylinder_tessellation_within_one_percent(self):
        cylinder = trimesh.creation.cylinder(radius=10, height=20, sections=64)
        result = measure_geometry(cylinder, "MM")
        self.assertLess(abs(result["volumeMm3"] / (2000 * np.pi) - 1), 0.01)
        self.assertLess(abs(result["surfaceAreaMm2"] / (600 * np.pi) - 1), 0.01)

    def test_obj_negative_indices(self):
        path = self.save("v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\n", "negative.obj")
        self.assertAlmostEqual(measure_file(path, "MM")["surfaceAreaMm2"], 0.5)

    def test_interleaved_obj_negative_indices_use_own_line_vertex_count(self):
        path = self.save(
            "v 0 0 0\nv 1 0 0\nv 0 1 0\nf -3 -2 -1\n"
            "v 100 0 0\nv 102 0 0\nv 100 2 0\nf -3 -2 -1\n",
            "interleaved.obj",
        )
        result = measure_file(path, "MM")
        self.assertAlmostEqual(result["surfaceAreaMm2"], 2.5)
        self.assertEqual(result["bboxMm"], {"x": 102, "y": 2, "z": 0})
        self.assertEqual(result["triangleCount"], 2)

    def test_obj_external_material_is_never_read(self):
        path = self.save(
            "mtllib https://invalid.example/secret.mtl\n"
            + self.box.export(file_type="obj"),
            "material.obj",
        )
        with (
            patch(
                "trimesh.resolvers.FilePathResolver.get",
                side_effect=AssertionError("External read"),
            ),
            patch(
                "trimesh.resolvers.WebResolver.get",
                side_effect=AssertionError("Network read"),
            ),
        ):
            self.assertEqual(measure_file(path, "MM")["triangleCount"], 12)

    def test_bad_obj_indices(self):
        for index in ("0", "4", "-4", "bad"):
            path = self.save(f"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 {index}\n", "bad.obj")
            self.assert_error("PARSE_ERROR", lambda: measure_file(path, "MM"))

    def test_concave_obj_is_explicitly_rejected(self):
        path = self.save(
            "v 0 0 0\nv 2 0 0\nv 0.5 0.5 0\nv 0 2 0\nf 1 2 3 4\n", "concave.obj"
        )
        self.assert_error(
            "OBJ_TRIANGULATION_REQUIRED", lambda: measure_file(path, "MM")
        )

    def test_empty_and_corrupt_files(self):
        for data, code in (
            (b"", "EMPTY_FILE"),
            (b"solid x\nendsolid x", "EMPTY_MESH"),
            (b"garbage", "PARSE_ERROR"),
            (self.box.export(file_type="stl")[:-1], "PARSE_ERROR"),
        ):
            path = self.save(data)
            self.assert_error(code, lambda: measure_file(path, "MM"))

    def test_ascii_stl_truncation(self):
        data = self.box.export(file_type="stl_ascii").replace("endfacet", "", 1)
        self.assert_error("PARSE_ERROR", lambda: measure_file(self.save(data), "MM"))

    def test_ascii_stl_cp949_names_are_opaque_and_original_is_preserved(self):
        rows = self.box.export(file_type="stl_ascii").splitlines()
        body = "\n".join(rows[1:-1]).encode("ascii")
        name = "부품 이름 facet vertex".encode("cp949")
        data = b"solid " + name + b"\n" + body + b"\nendsolid " + name + b"\n"
        path = self.save(data)
        result = measure_file(path, "MM")
        self.assertAlmostEqual(result["volumeMm3"], 6000)
        self.assertAlmostEqual(result["surfaceAreaMm2"], 2200)
        self.assertEqual(result["sourceSha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(path.read_bytes(), data)

    def test_ascii_stl_non_ascii_geometry_is_not_silently_ignored(self):
        data = self.box.export(file_type="stl_ascii").encode("ascii")
        for contents in (
            data.replace(b"vertex ", b"vertex \xff", 1),
            data.replace(b"facet normal", b"facet \xffnormal", 1),
            data.replace(b"solid", b"sol\xffid", 1),
        ):
            with self.subTest(contents=contents[:30]):
                self.assert_error(
                    "PARSE_ERROR", lambda: measure_file(self.save(contents), "MM")
                )

    def test_binary_header_starting_solid(self):
        data = bytearray(self.box.export(file_type="stl"))
        data[:5] = b"solid"
        self.assertAlmostEqual(measure_file(self.save(data), "MM")["volumeMm3"], 6000)

    def test_nonfinite_coordinates(self):
        for number in ("nan", "inf", "-inf"):
            path = self.save(f"v {number} 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3", "nan.obj")
            self.assert_error("NON_FINITE_GEOMETRY", lambda: measure_file(path, "MM"))
        data = bytearray(self.box.export(file_type="stl"))
        struct.pack_into("<f", data, 96, float("nan"))
        self.assert_error(
            "NON_FINITE_GEOMETRY", lambda: measure_file(self.save(data), "MM")
        )

    def test_duplicate_and_degenerate_faces(self):
        duplicate = trimesh.Trimesh(
            self.box.vertices,
            np.vstack((self.box.faces, self.box.faces[0])),
            process=False,
        )
        self.assert_error("DUPLICATE_FACE", lambda: measure_geometry(duplicate, "MM"))
        degenerate = trimesh.Trimesh(
            [[0, 0, 0], [1, 0, 0], [2, 0, 0]], [[0, 1, 2]], process=False
        )
        self.assert_error("DEGENERATE_FACE", lambda: measure_geometry(degenerate, "MM"))

    def test_one_degenerate_face_preserves_basic_measurements(self):
        mesh = trimesh.Trimesh(
            self.box.vertices, np.vstack((self.box.faces, [0, 0, 0])), process=False
        )
        result = measure_geometry(mesh, "MM")
        self.assertEqual(result["bboxMm"], {"x": 10, "y": 20, "z": 30})
        self.assertEqual(result["triangleCount"], 13)
        self.assertAlmostEqual(result["surfaceAreaMm2"], 2200)
        self.assertEqual(result["diagnostics"]["degenerateFaceCount"], 1)
        self.assertEqual(result["volumeStatus"], "DEGENERATE_FACES")
        self.assertIsNone(result["volumeMm3"])
        self.assertFalse(result["quoteReady"])
        self.assertFalse(result["normalization"]["repairApplied"])

    def test_utf8_ascii_stl_name_and_binary_trailing_bytes(self):
        lines = self.box.export(file_type="stl_ascii").splitlines()
        lines[0], lines[-1] = "solid 부품1", "endsolid 부품1"
        path = self.save("\n".join(lines), "unicode.stl")
        self.assertAlmostEqual(measure_file(path, "MM")["volumeMm3"], 6000)
        original = self.box.export(file_type="stl")
        path = self.save(original + b"\x00\x01\n")
        result = measure_file(path, "MM")
        self.assertEqual(result["normalization"]["stlTrailingBytes"], 3)
        self.assertAlmostEqual(result["volumeMm3"], 6000)
        self.assertEqual(path.read_bytes(), original + b"\x00\x01\n")

    def test_file_byte_limit_includes_trailing_bytes(self):
        original = self.box.export(file_type="stl")
        path = self.save(original)
        limit = Limits(max_file_bytes=len(original))
        self.assertEqual(measure_file(path, "MM", limit)["triangleCount"], 12)
        path.write_bytes(original + b"x")
        self.assert_error(
            "FILE_LIMIT_EXCEEDED", lambda: measure_file(path, "MM", limit)
        )

    def test_limits(self):
        path = self.save(self.box.export(file_type="stl"))
        self.assert_error(
            "FILE_LIMIT_EXCEEDED",
            lambda: measure_file(path, "MM", Limits(max_file_bytes=10)),
        )
        self.assert_error(
            "MESH_LIMIT_EXCEEDED",
            lambda: measure_file(path, "MM", Limits(max_triangles=10)),
        )
        self.assert_error(
            "COORDINATE_LIMIT_EXCEEDED",
            lambda: measure_file(path, "MM", Limits(max_coordinate_mm=1)),
        )
        scene = trimesh.Scene(self.box)
        self.assert_error(
            "MESH_LIMIT_EXCEEDED",
            lambda: measure_geometry(scene, "MM", Limits(max_vertices=4)),
        )

    def test_invalid_unit_format_or_file(self):
        self.assert_error("INVALID_UNIT", lambda: measure_file("missing.stl", "cm"))
        self.assert_error(
            "UNSUPPORTED_FORMAT",
            lambda: measure_file("https://example.com/a.glb", "MM"),
        )
        self.assert_error(
            "FILE_READ_ERROR", lambda: measure_file(self.folder / "missing.stl", "MM")
        )
        self.assert_error("EMPTY_MESH", lambda: measure_geometry(trimesh.Scene(), "MM"))

    def test_cli_json_and_error_exit(self):
        path = self.save(self.box.export(file_type="stl"))
        good = subprocess.run(
            [sys.executable, "-m", "mesh_measurement", str(path), "--unit", "MM"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(good.returncode, 0, good.stderr)
        self.assertEqual(json.loads(good.stdout)["triangleCount"], 12)
        path.write_bytes(b"bad")
        bad = subprocess.run(
            [sys.executable, "-m", "mesh_measurement", str(path), "--unit", "MM"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(bad.returncode, 2)
        self.assertEqual(json.loads(bad.stdout)["error"]["code"], "PARSE_ERROR")


if __name__ == "__main__":
    unittest.main()
