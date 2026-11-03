"""The command line writes every job's record and exits 75 whenever the worker must restart."""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

import _paths  # noqa: F401
from fakes import FakeRender, fake_host, write_baked
import nl3d_gpu.__main__ as cli

CUDA_FAULT = "CUDA error: an illegal memory access was encountered"


class FakeCutoutProcess:
    ready = {"ready": True}

    def __init__(self, *args, **kwargs):
        pass

    def __call__(self, source, target):
        from PIL import Image

        Image.open(source).convert("RGBA").save(target)
        return {"seconds": 0.0}

    def close(self):
        pass


class FakePaths:
    cutout_python = birefnet_dir = blender = Path("unused")

    def check(self):
        return self


class MainTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.job = self.dir / "g1.json"
        self.job.write_text(
            json.dumps(
                {"jobId": "g1", "kind": "GENERATE", "promptEn": "A cup.", "seed": 1}
            ),
            encoding="utf-8",
        )

    def tearDown(self):
        self.tmp.cleanup()

    def run_main(self, gpu_state, bake=write_baked):
        with (
            mock.patch.multiple(
                cli,
                chosen_gpus=lambda: "0",
                GpuPaths=mock.Mock(from_env=lambda: FakePaths()),
                Cutout=FakeCutoutProcess,
                ModelHost=lambda loaders: fake_host(),
                server_loaders=lambda paths: None,
                BlenderRenderer=lambda blender: FakeRender(),
                bake=bake,
                gpu_state=gpu_state,
            ),
            mock.patch("nl3d_gpu.pipeline.Trace.stage", _stage_without_probe),
            mock.patch.dict(os.environ),  # main() sets the runtime backends
        ):
            code = cli.main(["--job", str(self.job), "--out", str(self.dir / "out")])
        record_path = self.dir / "out" / "g1" / "job.json"
        return code, json.loads(record_path.read_text(encoding="utf-8"))

    def test_a_failing_gpu_state_after_a_job_still_writes_its_record(self):
        # MR !151 review: gpu_state() raised after the job and job.json was never written
        calls = []

        def gpu_state():
            calls.append(1)
            if len(calls) > 1:  # start-up passes, the check after the job fails
                raise RuntimeError(CUDA_FAULT)
            return {}

        code, record = self.run_main(gpu_state)
        self.assertEqual(record["status"], "SUCCEEDED")
        self.assertEqual(record["gpuAfterFailure"]["code"], "CUDA_ERROR")
        self.assertTrue(record["restartWorker"])
        self.assertEqual(code, cli.RESTART_EXIT_CODE)

    def test_after_a_cuda_error_no_gpu_state_is_read(self):
        calls = []

        def gpu_state():
            calls.append(1)
            if len(calls) > 1:
                raise AssertionError("no CUDA call after a CUDA error")
            return {}

        def broken_bake(mesh, folder, settings):
            raise RuntimeError(CUDA_FAULT)

        code, record = self.run_main(gpu_state, bake=broken_bake)
        self.assertEqual(record["failure"]["code"], "CUDA_ERROR")
        self.assertNotIn("gpuAfter", record)
        self.assertEqual(code, cli.RESTART_EXIT_CODE)

    def test_a_normal_job_exits_zero(self):
        code, record = self.run_main(lambda: {"free_gib": 1.0})
        self.assertEqual((code, record["gpuAfter"]), (0, {"free_gib": 1.0}))
        self.assertFalse(record["restartWorker"])


def _stage_without_probe(self, name, fn, gpu=True):
    """Trace.stage with the torch probe left out (the CLI builds parts without a fake probe)."""
    self.stages.append({"stage": name})
    return fn()


if __name__ == "__main__":
    unittest.main()
