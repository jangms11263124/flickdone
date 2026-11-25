"""시도별 로컬 폴더와 민감 원문을 제외한 진단 기록."""

import json
import logging
from logging.handlers import RotatingFileHandler
import math
import os
from pathlib import Path
import re
import shutil
import time

from .log_korean import describe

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


LEVELS = {
    "INFO": {"WORKER_STARTED", "WORKER_STOPPED", "CLAIMED", "RUNNING", "SUCCEEDED"},
    "WARN": {
        "STOPPED",
        "RESTART",
        "CLAIM_RETRY",
        "REPORT_UNCERTAIN",
        "RECORD_WRITE_FAILED",
        "CLEANUP_FAILED",
        "CUTOUT_CLOSE_FAILED",
        "BAKE_REMESH_WARNING",
    },
    "ERROR": {
        "FAILED",
        "INVALID_CLAIM",
        "CLAIM_REJECTED",
        "AUTH_REJECTED",
        "WORKER_FAILED",
    },
}
LEVEL_OF = {result: level for level, results in LEVELS.items() for result in results}
LOG_FILE_BYTES, LOG_FILE_BACKUPS = 10 * 1024**2, 5
SAFE_TEXT = re.compile(r"[A-Za-z0-9_.:-]{1,64}")
_log_file = logging.getLogger("nl3d_gpu.events")
_log_file.propagate = False
_log_file.setLevel(logging.INFO)


def open_log_file(path):
    """`NL3D_GPU_LOG_FILE`: 구조화된 줄만 크기 교체 파일에 쓴다. 라이브러리 출력은 섞이지 않는다."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(
        path, maxBytes=LOG_FILE_BYTES, backupCount=LOG_FILE_BACKUPS, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter("%(message)s"))
    close_log_file()
    _log_file.addHandler(handler)


def close_log_file():
    # removeHandler는 _log_file.handlers 목록에서 바로 빼므로, 그 목록을 돌면서 떼면
    # 하나씩 건너뛴다. 목록이 빌 때까지 맨 앞 핸들러를 떼고 닫는다.
    while _log_file.handlers:
        handler = _log_file.handlers[0]
        _log_file.removeHandler(handler)
        handler.close()


def _safe(value):
    """추가 필드는 숫자·참거짓·짧은 영문 기호 값만 남긴다. 주소·공백·글은 버린다."""
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return round(value, 3) if math.isfinite(value) else None
    if isinstance(value, str):
        return value if SAFE_TEXT.fullmatch(value) else None
    if isinstance(value, (list, tuple)):
        return [item for item in map(_safe, value) if item is not None][:16]
    if isinstance(value, dict):
        return {
            key: _safe(item)
            for key, item in value.items()
            if isinstance(key, str)
            and SAFE_TEXT.fullmatch(key)
            and isinstance(item, (int, float))
            and not isinstance(item, bool)
        }
    return None


def failure_fields(value):
    """실패 줄의 코드는 허용 목록(safe_failure)만 쓴다. 서버 응답의 코드는 넣지 않는다."""
    failure = safe_failure(value if isinstance(value, dict) else {})
    return {"code": failure["code"], "transient": failure["transient"]}


def stage_timing(stages):
    return {
        row["stage"]: row["seconds"]
        for row in stages or []
        if isinstance(row, dict)
        and row.get("stage") in STAGES
        and type(row.get("seconds")) in {int, float}
        and math.isfinite(row["seconds"])
        and row["seconds"] >= 0
    }


def diagnosis_fields(record):
    """성공 줄에 붙이는 형상 진단(숫자만): 어느 방향에서 그렸는지, 원본을 격자에 얼마나 채웠는지,
    디코더 메시가 격자 벽에 눌렸는지, 구운 껍데기가 닫혔는지. 문장·경로는 넣지 않는다(11/16)."""
    fields = {}
    edit = record.get("edit") or {}
    if edit.get("view"):
        fields["editView"] = edit["view"]
        fields["editSide"] = edit.get("side") or "DEFAULT"
        fields["editRoute"] = edit.get("route")
        fields["normalisedLongest"] = edit.get("normalisedLongest")
        fields["solidHint"] = edit.get("solidHint")
    decoder = record.get("decoder") or {}
    if decoder.get("wallShare"):
        fields["decoderWallShare"] = decoder["wallShare"]
        fields["decoderLow"] = decoder.get("low")
        fields["decoderHigh"] = decoder.get("high")
    shell = (record.get("bake") or {}).get("shell") or {}
    if "parts" in shell:
        fields["bakedParts"] = shell["parts"]
        fields["bakedPartShares"] = shell.get("partShares")
        fields["bakedOpenEdges"] = shell.get("openEdges")
    return fields


def log_event(claim, stage, result, seconds=0, **fields):
    # 식별자는 검증한 값만 쓴다. 프롬프트·응답 본문·접속 정보·예외 문자열을 출력하지 않는다.
    # `seconds`는 작업 시작 뒤 누적 시간이다. 단계별 시간은 `timing`에 따로 둔다.
    line = {
        "time": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "level": LEVEL_OF.get(result, "WARN"),
        "jobId": claim.get("jobId", ""),
        "attempt": claim.get("attemptId", "")[:8],
        "stage": stage if stage in STAGES else None,
        "result": result if result in LEVEL_OF else "UNKNOWN",
        "seconds": round(seconds, 3),
    }
    for key, value in fields.items():
        if key not in line and key != "say" and SAFE_TEXT.fullmatch(key):
            value = _safe(value)
            if value is not None:
                line[key] = value
    try:
        # 걸러진 값으로만 만든 한국어 설명을 맨 앞에 둔다(log_korean.py). 못 만들어도 원래 줄은 남긴다.
        say = describe(line["stage"], line["result"], line["seconds"], line)
    except Exception:
        say = None
    if say:
        line = {"say": say, **line}
    text = json.dumps(line, ensure_ascii=False, allow_nan=False)
    try:
        print(text, flush=True)
    except (OSError, ValueError):
        pass  # 출력이 막혀도(디스크 가득·닫힌 출력) 실패 보고·종료 절차를 막지 않는다.
    _log_file.info(text)  # 파일 쓰기 오류는 logging이 삼킨다.
