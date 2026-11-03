"""The sidecar protocol (one JSON line each way) against a stand-in sidecar, and its file check."""

import json
from pathlib import Path
import sys
import tempfile
import textwrap
import unittest

import _paths  # noqa: F401
from nl3d_gpu.cutout import MODELS_JSON, Cutout
from nl3d_gpu.cutout_sidecar import check_files, error_code, sha256
from nl3d_gpu.failures import GpuFailure, classify

# Speaks the sidecar protocol: ready line, then {"ok": true} unless the input name says otherwise.
STAND_IN = textwrap.dedent(
    """
    import json, sys
    if "--not-ready" in sys.argv:
        print(json.dumps({"ready": False}), flush=True)
        sys.exit(1)
    print(json.dumps({"ready": True, "load_seconds": 0.1}), flush=True)
    for line in sys.stdin:
        request = json.loads(line)
        if "exit" in request["input"]:
            sys.exit(3)
        if "bad" in request["input"]:
            print(json.dumps({"ok": False, "error": "ValueError: 전경 없음"}), flush=True)
        elif "code_" in request["input"]:
            code = request["input"].split("code_")[1].split(".")[0]
            print(json.dumps({"ok": False, "code": code, "error": "OutOfMemoryError: CUDA out of memory"}), flush=True)
        else:
            print(json.dumps({"ok": True, "seconds": 0.0}), flush=True)
    """
)


class CutoutTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.script = self.dir / "stand_in.py"
        self.script.write_text(STAND_IN, encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def start(self, script=None):
        return Cutout(
            sys.executable,
            self.dir,
            self.dir / "cutout.log",
            script=script or self.script,
        )

    def test_round_trip_and_errors(self):
        cutout = self.start()
        try:
            self.assertTrue(cutout.ready["ready"])
            self.assertTrue(cutout(self.dir / "a.png", self.dir / "a_cut.png")["ok"])
            with self.assertRaisesRegex(RuntimeError, "전경 없음"):
                cutout(self.dir / "bad.png", self.dir / "b_cut.png")
            with self.assertRaises(ValueError):
                cutout(self.dir / "a.png", self.dir / "a.png")
            with self.assertRaises(RuntimeError):
                cutout(self.dir / "exit.png", self.dir / "x.png")
            # once the sidecar is gone the worker must restart (it cannot cut any more)
            cutout.process.wait(timeout=10)
            with self.assertRaises(GpuFailure) as caught:
                cutout(self.dir / "a.png", self.dir / "a_cut.png")
            self.assertTrue(caught.exception.restart_worker)
        finally:
            cutout.close()

    def test_memory_and_cuda_errors_keep_their_code(self):
        # MR !151 review: an out-of-memory reply became a plain RuntimeError, so GENERATION_FAILED
        # (not retried) instead of OUT_OF_MEMORY (retried)
        cutout = self.start()
        try:
            expected = {
                "OUT_OF_MEMORY": (True, False),
                "CUDA_ERROR": (True, True),
                "GENERATION_FAILED": (False, False),
            }
            for code, (transient, restart) in expected.items():
                with self.subTest(code=code):
                    with self.assertRaises(GpuFailure) as caught:
                        cutout(self.dir / f"code_{code}.png", self.dir / "x.png")
                    failure = classify(caught.exception)
                    self.assertEqual(failure.code, code)
                    self.assertEqual(failure.transient, transient)
                    self.assertEqual(failure.restart_worker, restart)
                    self.assertIn("CUDA out of memory", failure.message)
            # a code the worker does not know is not trusted: a plain failure as before
            with self.assertRaises(RuntimeError) as caught:
                cutout(self.dir / "code_SOURCE_UNREADABLE.png", self.dir / "x.png")
            self.assertNotIsInstance(caught.exception, GpuFailure)
            self.assertEqual(classify(caught.exception).code, "GENERATION_FAILED")
        finally:
            cutout.close()

    def test_the_sidecar_names_errors_like_the_worker(self):
        class OutOfMemoryError(RuntimeError):
            pass

        self.assertEqual(
            error_code(OutOfMemoryError("CUDA out of memory")), "OUT_OF_MEMORY"
        )
        self.assertEqual(
            error_code(RuntimeError("CUDA error: device-side assert")), "CUDA_ERROR"
        )
        self.assertEqual(
            error_code(ValueError("전경이 검출되지 않았습니다.")), "GENERATION_FAILED"
        )

    def test_a_sidecar_that_does_not_start_is_reported(self):
        script = self.dir / "not_ready.py"
        script.write_text(
            STAND_IN.replace('"--not-ready" in sys.argv', "True"), encoding="utf-8"
        )
        with self.assertRaisesRegex(RuntimeError, "시작되지 않았습니다"):
            self.start(script)

    def test_birefnet_files_must_be_the_pinned_revision(self):
        spec = json.loads(MODELS_JSON.read_text(encoding="utf-8"))["birefnet_hr"]
        self.assertEqual(spec["repo_id"], "ZhengPeng7/BiRefNet_HR")
        small = self.dir / "config.json"
        small.write_text("{}", encoding="utf-8")
        check_files(
            self.dir, {"files": {"config.json": {"bytes": 2, "sha256": sha256(small)}}}
        )
        with self.assertRaisesRegex(RuntimeError, "config.json"):
            check_files(self.dir, {"files": {"config.json": {"bytes": 3}}})
        with self.assertRaisesRegex(RuntimeError, "model.safetensors"):
            check_files(self.dir, {"files": {"model.safetensors": {"bytes": 1}}})


if __name__ == "__main__":
    unittest.main()
