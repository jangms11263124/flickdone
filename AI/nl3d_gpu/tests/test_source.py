"""The SHAPE_EDIT source becomes a +Y-up GLB; the uploaded file is never written."""

from pathlib import Path
import tempfile
import unittest

import trimesh

import _paths  # noqa: F401
from fakes import box_stl
from nl3d_gpu.failures import GpuFailure
from nl3d_gpu.source import prepare_edit_source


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
