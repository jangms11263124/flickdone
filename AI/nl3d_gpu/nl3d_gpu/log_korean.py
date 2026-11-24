"""GPU 워커 로그 한 줄(JSON)의 맨 앞 `say` 필드: 운영자가 읽는 한국어 설명.

`{"say": "3D 만들기 시작 · 42.1초째", "time": …, "result": "RUNNING", …}`처럼 붙인다. 나머지 필드는 그대로라
`result`·`stage`로 찾는 조회·시험은 바뀌지 않는다. 문장은 이 표의 고정 문구와 숫자, 이미 걸러진 영문 코드로만
만든다(프롬프트·응답 본문·주소·예외 원문은 들어오지 않는다).
"""

import re

_CODE = re.compile(r"[A-Za-z0-9_.:-]{1,64}")

STAGES = {
    "DOWNLOADING_SOURCE": "원본 받기",
    "RENDERING_SOURCE": "원본 그리기",
    "GENERATING_IMAGE": "그림 만들기",
    "EDITING_IMAGE": "그림 고치기",
    "REMOVING_BACKGROUND": "배경 지우기",
    "BUILDING_3D": "3D 만들기",
    "EDITING_3D": "3D 고치기",
    "BAKING": "굽기",
    "UPLOADING_RESULT": "결과 올리기",
}

KINDS = {"GENERATE": "새로 만들기", "SHAPE_EDIT": "형태 편집"}

FAILURES = {
    "GENERATION_FAILED": "3D 처리 또는 결과 전송 실패",
    "SOURCE_UNREADABLE": "원본 파일을 읽을 수 없음",
    "OUT_OF_MEMORY": "GPU 메모리 부족",
    "CUDA_ERROR": "GPU 실행 환경 오류",
}

STOPS = {
    "LEASE_EXPIRED": "점유 기한이 지남",
    "CANCELED": "서버에서 작업이 취소됨",
    "CONFIGURATION": "워커 설정·인증 문제",
    "ATTEMPT_STALE": "이 시도가 더 이상 유효하지 않음",
    "HEARTBEAT_UNCERTAIN": "상태 보고를 제때 멈추지 못함",
}


def _code(value):
    return value if isinstance(value, str) and _CODE.fullmatch(value) else None


def _seconds(value, suffix="초"):
    if type(value) in (int, float) and value > 0:
        return f"{value:.1f}{suffix}"
    return None


def _join(*parts):
    return " · ".join(p for p in parts if p)


def _stage(name):
    return STAGES.get(name)


def _http(fields):
    status = fields.get("httpStatus")
    return f"HTTP {status}" if type(status) is int else None


def describe(stage, result, seconds, fields):
    """`log_event` 한 줄의 한국어 설명. 표에 없는 결과면 None(`say` 필드를 붙이지 않음)."""
    where = f"{_stage(stage)} 단계" if _stage(stage) else None
    elapsed = _seconds(seconds, "초째")
    # 결과 이름은 서로 겹치지 않아 묶음별로 나눠 찾아도 같은 문장이 나온다.
    text = _describe_worker(result, fields)
    if text is None:
        text = _describe_job(stage, result, seconds, fields, where, elapsed)
    if text is None:
        text = _describe_notice(result, where)
    return text


def _describe_worker(result, fields):
    """워커 시작·종료와 작업 받기."""
    if result == "WORKER_STARTED":
        return _join(
            "GPU 워커 시작", _seconds(fields.get("loadSeconds"), "초 걸려 모델 준비")
        )
    if result == "WORKER_STOPPED":
        code = fields.get("exitCode")
        return _join(
            "GPU 워커 종료", f"종료 코드 {code}" if type(code) is int else None
        )
    if result == "WORKER_FAILED":
        error = _code(fields.get("error"))
        return _join("GPU 워커 실행 실패", f"예외 {error}" if error else None)
    if result == "CLAIMED":
        return _join("말로 만들기 GPU 작업 받음", KINDS.get(fields.get("kind")))
    if result == "AUTH_REJECTED":
        return _join("서버가 워커 인증을 거절함 · 워커 종료", _http(fields))
    if result in ("CLAIM_REJECTED", "CLAIM_RETRY"):
        # 401·403만 AUTH_REJECTED로 끝나고, 그 밖의 거절(배포 중 404 등)·일시 오류는 잠시 뒤 다시 가져온다.
        count = fields.get("retry")
        return _join(
            "작업 가져오기 거절됨"
            if result == "CLAIM_REJECTED"
            else "작업 가져오기 실패",
            _http(fields),
            f"잠시 뒤 다시 시도({count}번째)"
            if type(count) is int
            else "잠시 뒤 다시 시도",
        )
    return None


def _describe_job(stage, result, seconds, fields, where, elapsed):
    """작업 단계 진행·성공·실패·중단."""
    if result == "RUNNING":
        return _join(f"{_stage(stage) or '다음 단계'} 시작", elapsed)
    if result == "SUCCEEDED":
        return _join(
            "말로 만들기 GPU 작업 성공",
            KINDS.get(fields.get("kind")),
            _seconds(seconds),
        )
    if result in ("FAILED", "RESTART"):
        transient = fields.get("transient")
        return _join(
            "말로 만들기 GPU 작업 실패",
            where,
            FAILURES.get(fields.get("code")),
            _seconds(seconds),
            "GPU 워커를 다시 시작함" if result == "RESTART" else None,
            "시도가 남았으면 서버가 다시 맡김" if transient is True else None,
        )
    if result == "STOPPED":
        reason = fields.get("reason")
        return _join("작업 중단", STOPS.get(reason) or _code(reason), where, elapsed)
    return None


def _describe_notice(result, where):
    """보고·기록·정리 경고."""
    if result == "INVALID_CLAIM":
        return "받은 작업 정보가 잘못돼 실패로 보고"
    if result == "REPORT_UNCERTAIN":
        return _join("실패 보고가 서버에 닿았는지 확인하지 못함", where)
    if result == "RECORD_WRITE_FAILED":
        return "작업 기록 파일 쓰기 실패"
    if result == "CLEANUP_FAILED":
        return "오래된 작업 폴더 정리 실패"
    if result == "CUTOUT_CLOSE_FAILED":
        return "배경 제거 보조 프로세스 종료 실패"
    if result == "BAKE_REMESH_WARNING":
        return "굽기 중 메시 다시 만들기 경고"
    return None
