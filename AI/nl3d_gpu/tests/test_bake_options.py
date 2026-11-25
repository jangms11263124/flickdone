"""굽기 설정 묶음(BakeOptions)이 bake.bake() → to_glb → 각 단계로 그대로 전달되는지 본다.

GPU 계산은 하지 않는다. torch가 없는 시험 환경이면 가짜 torch를 넣어 glb_bake를 불러오고,
CuMesh·래스터화·샘플링·조립 단계는 호출 인자만 기록하는 가짜로 바꾼다.
"""

import importlib
import importlib.util
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

import numpy as np

import _paths  # noqa: F401
from nl3d_gpu import bake as bake_module
from nl3d_gpu.settings import GpuSettings


class BakeOptionsTests(unittest.TestCase):
    def setUp(self):
        # torch와 glb_bake 두 항목만 바꾸고 시험 뒤 되돌린다(다른 모듈은 건드리지 않는다).
        saved = {name: sys.modules.get(name) for name in ("torch", "nl3d_gpu.glb_bake")}

        def restore():
            for name, module in saved.items():
                if module is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = module

        self.addCleanup(restore)
        if importlib.util.find_spec("torch") is None:
            sys.modules["torch"] = MagicMock()
        sys.modules.pop("nl3d_gpu.glb_bake", None)
        self.glb_bake = importlib.import_module("nl3d_gpu.glb_bake")
        self.calls = {}
        self.prepared = {"out_uvs": "uvs", "out_faces": MagicMock(), "remesh": True}
        self.glb = MagicMock()
        self.glb.vertices, self.glb.faces = [], []
        for name, result in (
            ("prepare_uv_mesh", self.prepared),
            ("rasterize_uv", ("face_id", "weights")),
            ("texel_positions", (MagicMock(), "positions")),
            ("bbox_candidates", 0),
            ("sample_maps", {"maps": 1}),
            ("assemble", self.glb),
        ):
            stub = patch.object(self.glb_bake, name, self.recorder(name, result))
            stub.start()
            self.addCleanup(stub.stop)

    def recorder(self, name, result):
        def record(*args, **kwargs):
            self.calls[name] = (args, kwargs)
            return result

        return record

    def test_defaults_match_upstream_to_glb(self):
        options = self.glb_bake.BakeOptions()
        self.assertEqual(
            (
                options.decimation_target,
                options.texture_size,
                options.remesh,
                options.remesh_band,
                options.remesh_project,
                options.fill,
                options.face_cap,
                options.mesh_cluster_refine_iterations,
                options.mesh_cluster_global_iterations,
                options.mesh_cluster_smooth_strength,
            ),
            (1000000, 2048, True, 1, 0, "inpaint", None, 0, 1, 1),
        )
        self.assertEqual(
            options.mesh_cluster_threshold_cone_half_angle_rad, np.radians(90.0)
        )

    def test_bake_passes_settings_through_every_step(self):
        settings = GpuSettings()
        mesh = SimpleNamespace(
            vertices="vertices",
            faces=MagicMock(shape=(1000, 3)),
            attrs=MagicMock(),
            coords=MagicMock(),
            layout={"base_color": slice(0, 3)},
            voxel_size=1 / 256,
        )
        with tempfile.TemporaryDirectory() as folder:
            result = bake_module.bake(mesh, Path(folder), settings)
        args, kwargs = self.calls["prepare_uv_mesh"]
        self.assertEqual(args[:4], ("vertices", mesh.faces, bake_module.AABB, 1 / 256))
        self.assertEqual(
            args[4],
            self.glb_bake.BakeOptions(
                decimation_target=settings.decimation_target,
                texture_size=settings.texture_size,
                remesh=True,
                remesh_band=1,
                remesh_project=0,
                fill=settings.fill,
                face_cap=settings.bake_face_cap,
            ),
        )
        self.assertIs(kwargs["info"], result["remesh"])
        self.assertIs(kwargs["timings"], result["bake_stages"])
        self.assertEqual(self.calls["rasterize_uv"][0][2], settings.texture_size)
        self.assertEqual(self.calls["bbox_candidates"][0][2], settings.texture_size)
        self.assertEqual(self.calls["sample_maps"][1]["fill"], settings.fill)
        self.assertEqual(result["remesh"], {"face_cap": settings.bake_face_cap})
        self.glb.export.assert_called_once()


if __name__ == "__main__":
    unittest.main()
