"""Server paths come from the environment; failure codes match the contract."""

from pathlib import Path
import tempfile
import unittest

import _paths  # noqa: F401
from nl3d_gpu.failures import GPU_FAILURE_CODES, GpuFailure, classify
from nl3d_gpu.settings import (
    GpuNotChosen,
    GpuPaths,
    GpuSettings,
    MissingPaths,
    chosen_gpus,
)

NAMES = (
    "FLUX_DIR",
    "TRELLIS_DIR",
    "TRELLIS_SOURCE",
    "ALCHEMY_DIR",
    "ALCHEMY_SOURCE",
    "BIREFNET_DIR",
    "CUTOUT_PYTHON",
    "BLENDER",
)


class SettingsTests(unittest.TestCase):
    def test_paths_are_read_from_the_environment(self):
        with tempfile.TemporaryDirectory() as tmp:
            env = {f"NL3D_GPU_{name}": str(Path(tmp) / name.lower()) for name in NAMES}
            paths = GpuPaths.from_env(env)
            self.assertEqual(paths.blender, Path(tmp) / "blender")
            with self.assertRaises(MissingPaths) as caught:
                paths.check()
            self.assertIn("flux_dir", str(caught.exception))
            for name in NAMES:
                (Path(tmp) / name.lower()).mkdir()
            self.assertIs(paths.check(), paths)

    def test_every_missing_variable_is_named_at_once(self):
        with self.assertRaises(MissingPaths) as caught:
            GpuPaths.from_env({"NL3D_GPU_BLENDER": "/opt/blender"})
        for name in NAMES[:-1]:
            self.assertIn("NL3D_GPU_" + name, str(caught.exception))

    def test_the_gpu_must_be_chosen(self):
        self.assertEqual(chosen_gpus({"CUDA_VISIBLE_DEVICES": "1"}), "1")
        for env in ({}, {"CUDA_VISIBLE_DEVICES": " "}):
            with self.assertRaises(GpuNotChosen):
                chosen_gpus(env)

    def test_bundle_26_settings(self):
        settings = GpuSettings()
        self.assertEqual(
            (settings.decimation_target, settings.texture_size), (300_000, 2048)
        )
        # bundle 41: generation ran out of memory in the bake with FLUX left on the GPU
        self.assertEqual(settings.park_flux_for, ("SHAPE_EDIT", "GENERATE"))
        self.assertFalse(settings.export_raw)

    def test_failure_codes_are_the_contract_codes(self):
        self.assertEqual(
            GPU_FAILURE_CODES,
            ("GENERATION_FAILED", "SOURCE_UNREADABLE", "OUT_OF_MEMORY", "CUDA_ERROR"),
        )
        with self.assertRaises(ValueError):
            GpuFailure("TIMEOUT", "NestJS decides timeouts")
        kept = GpuFailure("SOURCE_UNREADABLE", "빈 메시")
        self.assertIs(classify(kept), kept)
        self.assertEqual(classify(KeyError("x")).code, "GENERATION_FAILED")
        long = classify(RuntimeError("x" * 5000))
        self.assertLessEqual(len(long.message), 2000)


if __name__ == "__main__":
    unittest.main()
