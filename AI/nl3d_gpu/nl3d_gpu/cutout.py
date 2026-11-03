"""Client for cutout_sidecar.py: one BiRefNet_HR load for the worker's lifetime."""

import json
from pathlib import Path
import subprocess

from .failures import GpuFailure

SIDECAR = Path(__file__).with_name("cutout_sidecar.py")
MODELS_JSON = Path(__file__).resolve().parents[1] / "models.json"


class Cutout:
    def __init__(self, python, model_dir, log_path, env=None, script=SIDECAR):
        """Start the sidecar and wait for its ready line. `python` is BiRefNet's environment."""
        self.log = open(log_path, "w", encoding="utf-8")
        self.process = subprocess.Popen(
            [
                str(python),
                str(script),
                "--model-dir",
                str(model_dir),
                "--models",
                str(MODELS_JSON),
            ],
            text=True,
            encoding="utf-8",
            bufsize=1,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=self.log,
            env=env,
        )
        self.ready = self._read() or {}
        if not self.ready.get("ready"):
            self.close()
            raise RuntimeError(
                f"배경 제거 사이드카가 시작되지 않았습니다. 로그: {log_path}"
            )

    def _read(self):
        line = self.process.stdout.readline()
        return json.loads(line) if line.strip() else None

    def __call__(self, source, target):
        """Cut `source` out onto a transparent RGBA `target`. The source image is not changed."""
        if Path(source).resolve() == Path(target).resolve():
            raise ValueError("원본 그림을 덮어쓸 수 없습니다.")
        if self.process.poll() is not None:
            # the sidecar died (out of memory, killed): this worker cannot cut anything any more
            raise GpuFailure(
                "CUDA_ERROR", "배경 제거 사이드카가 종료되었습니다.", transient=True
            )
        self.process.stdin.write(
            json.dumps({"input": str(source), "output": str(target)}) + "\n"
        )
        self.process.stdin.flush()
        reply = self._read() or {"ok": False, "error": "sidecar closed"}
        if not reply.get("ok"):
            raise RuntimeError("배경 제거 실패: " + reply.get("error", "?"))
        return reply

    def close(self):
        if self.process.stdin and not self.process.stdin.closed:
            self.process.stdin.close()
        try:
            self.process.wait(timeout=60)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdout.close()
        self.log.close()
