"""시도별 로컬 폴더와 민감 원문을 제외한 진단 기록."""

import json
import os
from pathlib import Path
import re
import shutil
import time

MESSAGES = {
    "GENERATION_FAILED": "3D 모델 처리 또는 결과 전송에 실패했습니다.",
    "SOURCE_UNREADABLE": "원본 파일을 읽을 수 없습니다.",
    "OUT_OF_MEMORY": "GPU 메모리가 부족합니다.",
    "CUDA_ERROR": "GPU 실행 환경을 다시 시작해야 합니다.",
}
STAGES = {
    "DOWNLOADING_SOURCE",
    "RENDERING_SOURCE",
    "GENERATING_IMAGE",
    "EDITING_IMAGE",
    "REMOVING_BACKGROUND",
    "BUILDING_3D",
    "EDITING_3D",
    "BAKING",
    "UPLOADING_RESULT",
}


def safe_failure(value):
    code = value.get("code")
    code = code if code in MESSAGES else "GENERATION_FAILED"
    return {
        "code": code,
        "message": MESSAGES[code][:500],
        "transient": value.get("transient") is True,
    }


def safe_record(record):
    # 실패 원문·traceback에는 URL·경로·토큰이 섞일 수 있어 코드별 고정 문구와 프레임 위치만 남긴다.
    value = dict(record)
    for key in ("failure", "cleanupFailure", "gpuAfterFailure"):
        if isinstance(value.get(key), dict):
            raw = value[key]
            frames = re.findall(
                r"line (\d+), in ([A-Za-z_]\w*)", raw.get("traceback", "")
            )
            value[key] = {
                **safe_failure(raw),
                "frames": [{"line": int(n), "function": fn} for n, fn in frames],
            }
    return value


class WorkFolders:
    marker = ".nl3d-worker-attempt"

    def __init__(self, root, keep=20):
        self.root, self.keep = Path(root).resolve(), keep
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock_file = (self.root / ".worker.lock").open("a+b")
        try:
            self.lock_file.seek(0)
            if os.name == "nt":
                import msvcrt

                if not self.lock_file.read(1):
                    self.lock_file.write(b"0")
                    self.lock_file.flush()
                self.lock_file.seek(0)
                msvcrt.locking(self.lock_file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.lock_file.close()
            raise ValueError("WORK_DIRECTORY_ALREADY_USED") from None

    def close(self):
        self.lock_file.close()

    def create(self, claim):
        job = self.root / claim["jobId"]
        if job.is_symlink():
            raise ValueError("INVALID_WORK_FOLDER")
        job.mkdir(exist_ok=True)
        folder = job / claim["attemptId"]
        folder.mkdir(exist_ok=False)
        (folder / self.marker).touch(exist_ok=False)
        return folder

    def remove(self, folder):
        folder = Path(folder)
        if (
            folder.is_symlink()
            or folder.parent.is_symlink()
            or not folder.resolve().is_relative_to(self.root)
            or folder.parent.parent != self.root
            or not (folder / self.marker).is_file()
        ):
            raise ValueError("INVALID_WORK_FOLDER")
        shutil.rmtree(folder)
        try:
            folder.parent.rmdir()
        except OSError:
            pass

    def prune(self):
        candidates = []
        for marker in self.root.glob("mjb_*/*/" + self.marker):
            folder = marker.parent
            if not folder.is_symlink() and folder.resolve().is_relative_to(self.root):
                candidates.append(folder)
        for folder in sorted(candidates, key=lambda p: p.stat().st_mtime, reverse=True)[
            self.keep :
        ]:
            self.remove(folder)

    def write(self, folder, record):
        (folder / "job.json").write_text(
            json.dumps(
                safe_record(record), ensure_ascii=False, allow_nan=False, indent=2
            ),
            encoding="utf-8",
        )


def log_event(claim, stage, result, seconds=0):
    # 식별자는 검증한 값만 쓴다. 프롬프트·응답 본문·접속 정보·예외 문자열을 출력하지 않는다.
    print(
        json.dumps(
            {
                "time": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                "jobId": claim.get("jobId", ""),
                "attempt": claim.get("attemptId", "")[:8],
                "stage": stage if stage in STAGES else None,
                "result": result,
                "seconds": round(seconds, 3),
            },
            ensure_ascii=False,
        ),
        flush=True,
    )
