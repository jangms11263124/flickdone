"""The SHAPE_EDIT source becomes a +Y-up GLB; the uploaded file is never written."""

from pathlib import Path
import tempfile
import unittest

import numpy as np
import trimesh

import _paths  # noqa: F401
from fakes import box_stl
from nl3d_gpu.failures import GpuFailure
from nl3d_gpu.source import _check_written, prepare_edit_source

FAR = 900_000.0  # mm; float32 steps there are 0.0625 mm


class SourceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_obj_is_read_like_stl(self):
        source = self.dir / "part.obj"
        trimesh.creation.box(extents=(10.0, 30.0, 5.0)).export(source)
        info = prepare_edit_source(source, self.dir / "edit.glb", 0.99999)
        self.assertEqual(info["longestMm"], 30.0)
        self.assertEqual(info["faces"], 12)

    def test_a_thin_part_far_from_the_origin_keeps_its_thickness(self):
        # MR !151 review: written as is, a 0.405 mm wall at x = 900 m came back 0.375 mm
        source = self.dir / "far.obj"
        part = trimesh.creation.box(extents=(0.405, 10.0, 10.0))
        part.apply_translation((FAR, 0.0, 0.0))
        part.export(source)
        info = prepare_edit_source(source, self.dir / "edit.glb", 0.99999)
        written = trimesh.load(self.dir / "edit.glb", force="mesh", process=False)
        np.testing.assert_allclose(written.extents, [0.405, 10.0, 10.0], atol=1e-5)
        self.assertEqual(len(np.unique(written.vertices, axis=0)), 8)
        self.assertEqual(  # NOSONAR(S5906) mmPerUnit은 source.py가 round(..., 6)로 정한 결정적 계약값이라 정확히 같아야 한다(근사 비교는 반올림 누락을 못 잡음)
            info["mmPerUnit"], round(10.0 / 0.99999, 6)
        )
        self.assertAlmostEqual(info["originOffsetMm"][0], FAR, places=3)
        self.assertLess(info["glbMaxErrorMm"], 1e-4)

    def test_a_write_that_changes_the_shape_is_refused(self):
        part = trimesh.creation.box(extents=(0.405, 10.0, 10.0))
        part.apply_translation((FAR, 0.0, 0.0))
        glb = self.dir / "uncentred.glb"
        part.export(glb)
        with self.assertRaises(GpuFailure) as caught:
            _check_written(
                self.dir / "far.obj", glb, np.asarray(part.vertices), part.faces
            )
        self.assertEqual(caught.exception.code, "SOURCE_UNREADABLE")
        self.assertIn("far.obj", caught.exception.message)

    def test_the_source_cannot_be_the_output(self):
        source = box_stl(self.dir / "same.glb")
        with self.assertRaises(ValueError):
            prepare_edit_source(source, source, 0.99999)

    def test_an_empty_or_missing_file_is_unreadable(self):
        empty = self.dir / "empty.stl"
        empty.write_bytes(b"")
        for source in (empty, self.dir / "missing.stl"):
            with self.subTest(source=source.name):
                with self.assertRaises(GpuFailure) as caught:
                    prepare_edit_source(source, self.dir / "edit.glb", 0.99999)
                self.assertEqual(caught.exception.code, "SOURCE_UNREADABLE")
                self.assertFalse((self.dir / "edit.glb").exists())


if __name__ == "__main__":
    unittest.main()
