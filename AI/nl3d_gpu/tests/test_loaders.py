"""Server loaders against a stand-in Alchemy3D source with the same import-time requirements."""

from dataclasses import fields
import os
from pathlib import Path
import sys
import tempfile
import unittest

import _paths  # noqa: F401
from nl3d_gpu.loaders import PrecutAlpha, load_alchemy
from nl3d_gpu.settings import GpuPaths

# alchemy3d/utils/dump_pbr.py asserts BLENDER_PATH when the package is imported (L40S, 2026-11-03).
STAND_IN = {
    "alchemy3d/__init__.py": (
        "import os\n"
        'assert os.environ.get("BLENDER_PATH"), "Please set environment variable BLENDER_PATH."\n'
        "from . import pipelines\n"
    ),
    "alchemy3d/pipelines/__init__.py": "from .base import Alchemy3DPipeline\n",
    "alchemy3d/pipelines/rembg.py": "PrecutAlpha = None\n",
    "alchemy3d/pipelines/base.py": (
        "from ..utils import hub\n"
        "class Alchemy3DPipeline:\n"
        "    @classmethod\n"
        "    def from_pretrained(cls, path):\n"
        "        return hub.from_pretrained(lambda name, **kw: (name, kw), path)\n"
    ),
    "alchemy3d/utils/__init__.py": "",
    "alchemy3d/utils/hub.py": "def from_pretrained(load_fn, model_name, **kwargs):\n    raise RuntimeError('online')\n",
}


class LoaderTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        for name, text in STAND_IN.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_text(text, encoding="utf-8")
        (root / "weights").mkdir()
        unused = {f.name: root / "unused" for f in fields(GpuPaths)}
        self.paths = GpuPaths(
            **{
                **unused,
                "alchemy_source": root,
                "alchemy_dir": root / "weights",
                "blender": root / "blender" / "blender",
            }
        )
        self.saved_env = os.environ.pop("BLENDER_PATH", None)

    def tearDown(self):
        for name in [m for m in sys.modules if m.split(".")[0] == "alchemy3d"]:
            del sys.modules[name]
        if str(self.paths.alchemy_source) in sys.path:
            sys.path.remove(str(self.paths.alchemy_source))
        os.environ.pop("BLENDER_PATH", None)
        if self.saved_env is not None:
            os.environ["BLENDER_PATH"] = self.saved_env
        self.tmp.cleanup()

    def test_alchemy_gets_blender_and_loads_only_local_weights(self):
        name, kwargs = load_alchemy(self.paths)
        self.assertEqual(os.environ["BLENDER_PATH"], str(self.paths.blender))
        self.assertEqual(name, str(self.paths.alchemy_dir))
        self.assertEqual(kwargs, {"local_files_only": True})
        self.assertIs(sys.modules["alchemy3d.pipelines.rembg"].PrecutAlpha, PrecutAlpha)


if __name__ == "__main__":
    unittest.main()
