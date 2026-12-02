"""말로 만들기 CPU 워커 로그 줄 앞에 붙는 한국어 설명.

`INFO [말로 만들기 후처리 시작 · 1회차 · 남은 시간 600초] JOB_CLAIMED worker=nl3d …`처럼 사람이 읽는
문장을 대괄호로 앞에 둔다. 뒤의 `EVENT key=value`는 그대로라 이벤트 이름으로 찾는 조회·시험은 바뀌지 않는다.
형상 분석 워커와 같은 규칙(analysis_worker/korean.py)을 따른다: 고정 문구와 숫자로만 만들고, 표에 없는 값은
영문 코드로만 덧붙이며, `=`와 `"`는 쓰지 않는다.
"""

import re

from analysis_worker.korean import reason as analysis_reason

_CODE = re.compile(r"[A-Za-z0-9_.:]{1,64}")

STAGES = {
    "prepare": "작업 준비",
    "download": "원본 받기",
    "cpu_stage": "출력용 모델 정리",
    "upload": "결과 올리기",
}

SOURCES = {
    "GPU_BAKED": "GPU에서 만든 모델",
    "UPLOAD": "올린 파일",
}

VERDICTS = {
    "PASS": "출력 검사 통과",
    "WARN": "출력 검사 주의",
    "FAIL": "출력 검사 불가",
    "UNMEASURED": "출력 검사 못 함",
}

REASONS = {
    # 출력용 모델 정리 결과로 정해진 실패 (고객에게 저장, 다시 시도하지 않음)
    "SOURCE_UNREADABLE": "입력 파일을 읽지 못함",
    "PLAN_INVALID": "편집 계획이 조건에 맞지 않음",
    "OPERATION_FAILED": "요청한 정밀 편집을 적용하지 못함",
    "NOT_REPAIRABLE": "출력 가능한 모델로 정리하지 못함",
    "OUTPUT_TOO_LARGE": "결과 파일이 허용 크기를 넘음",
    "OUT_OF_BUILD_VOLUME": "결과가 장비 출력 영역을 넘음",
    # 워커 실행 오류 (다시 시도)
    "CPU_ATTEMPT_TIMEOUT": "시도 시간 상한을 넘음",
    "CPU_EXECUTION_FAILED": "후처리 중 알 수 없는 오류",
    "CPU_OUTPUT_INVALID": "결과 파일이 계약과 다름",
    "INVALID_CPU_RESULT": "후처리 결과 형식이 잘못됨",
    "SOURCE_HASH_MISMATCH": "받은 원본이 기록과 다름",
    "ANALYZER_MEMORY_LIMIT": "메모리 상한을 넘어 후처리를 멈춤",
    "ANALYZER_PROCESS_FAILED": "후처리 프로세스가 비정상 종료됨",
    "ANALYZER_EXECUTION_FAILED": "후처리 내부 오류",
    "ANALYSIS_TIME_EXHAUSTED": "남은 시간이 모자라 후처리를 시작하지 못함",
    "INVALID_ANALYZER_RESULT": "후처리 결과 형식이 잘못됨",
    "WORKER_LOST": "시도 횟수를 다 씀",
}

FENCED = {
    "LEASE_LOST": "작업 점유가 끊김(취소됐거나 시도 시간이 끝남)",
    "NOT_OWNER": "이 시도가 더 이상 작업 주인이 아님(취소·만료·다른 시도)",
}


def _code(value):
    """표에 없는 값은 영문·숫자 코드일 때만 그대로 쓴다."""
    return value if isinstance(value, str) and _CODE.fullmatch(value) else None


def _seconds(value):
    return f"{value:.1f}초" if type(value) in (int, float) else None


def _join(*parts):
    return " · ".join(p for p in parts if p)


def reason(code, exception=None):
    return REASONS.get(code) or analysis_reason(code, exception)


def stage(name):
    return STAGES.get(name) or _code(name) or "알 수 없는 단계"


def _attempt(values):
    attempt = values.get("attempt")
    return f"{attempt}회차" if type(attempt) is int else None


# 값과 상관없이 늘 같은 문장인 이벤트
_FIXED = {
    "WORKER_STOPPED": "말로 만들기 CPU 워커 종료",
    "JOB_MESSAGE_INVALID": "형식이 잘못된 작업 요청이라 버림",
    "JOB_RECEIVED": "말로 만들기 후처리 요청 받음",
    "JOB_SKIPPED": "이미 처리됐거나 지금 처리할 수 없는 요청이라 건너뜀",
}


def _why(values):
    return reason(values.get("code"), values.get("error"))


def _worker_started(values):
    limit, memory = values.get("attempt_limit_s"), values.get("rss_limit_mib")
    return _join(
        "말로 만들기 CPU 워커 시작",
        f"시도 시간 상한 {limit}초" if type(limit) is int else None,
        f"메모리 상한 {memory}MB" if type(memory) is int else None,
    )


def _cycle_failed(values):
    return _join("작업 요청 받기 실패 · 5초 뒤 다시 받음", _why(values))


def _claimed(values):
    attempt, limit = values.get("attempt"), values.get("limit_s")
    title = (
        "말로 만들기 후처리 재시도 중"
        if type(attempt) is int and attempt > 1
        else "말로 만들기 후처리 시작"
    )
    return _join(
        title,
        _attempt(values),
        f"남은 시간 {limit:.0f}초" if type(limit) in (int, float) else None,
    )


def _stage_started(values):
    source = values.get("source_kind")
    return _join(
        f"{stage(values.get('stage'))} 시작",
        SOURCES.get(source) or _code(source),
    )


def _stage_finished(values):
    return _join(f"{stage(values.get('stage'))} 통과", _seconds(values.get("seconds")))


def _stage_failed(values):
    return _join(f"{stage(values.get('stage'))} 실패", _seconds(values.get("seconds")))


def _completed(values):
    warnings = values.get("warnings")
    return _join(
        "말로 만들기 후처리 완료",
        _seconds(values.get("seconds")),
        VERDICTS.get(values.get("dfm")),
        f"경고 {warnings}개" if type(warnings) is int and warnings > 0 else None,
    )


def _retry(values):
    attempt = values.get("attempt")
    return _join(
        "말로 만들기 후처리 실패",
        _why(values),
        _seconds(values.get("seconds")),
        (f"다시 시도({attempt + 1}회차)" if type(attempt) is int else "다시 시도"),
    )


def _failed(values):
    return _join(
        "말로 만들기 후처리 최종 실패",
        _why(values),
        _attempt(values),
        _seconds(values.get("seconds")),
        "더 시도하지 않음",
    )


def _fenced(values):
    return _join(
        "이 시도 중단",
        FENCED.get(values.get("reason")) or _code(values.get("reason")),
        _seconds(values.get("seconds")),
    )


def _aborted(values):
    return _join("처리 중 오류로 중단 · 요청이 다시 배달됨", _why(values))


# 값에 따라 문장이 달라지는 이벤트
_DESCRIBERS = {
    "WORKER_STARTED": _worker_started,
    "WORKER_CYCLE_FAILED": _cycle_failed,
    "JOB_CLAIMED": _claimed,
    "STAGE_STARTED": _stage_started,
    "STAGE_FINISHED": _stage_finished,
    "STAGE_FAILED": _stage_failed,
    "JOB_COMPLETED": _completed,
    "JOB_RETRY": _retry,
    "JOB_FAILED": _failed,
    "JOB_FENCED": _fenced,
    "JOB_ABORTED": _aborted,
}


def describe(event, values, context=None):
    """로그 줄 앞에 붙일 한국어 문장. 말로 만들기 CPU 워커가 아니거나 표에 없는 이벤트면 None.

    context는 형상 분석 워커와 같은 호출 모양을 맞추려고 받는다(이 워커는 쓰지 않는다).
    """
    if values.get("worker") != "nl3d":
        return None
    if event in _FIXED:
        return _FIXED[event]
    describer = _DESCRIBERS.get(event)
    return describer(values) if describer else None
