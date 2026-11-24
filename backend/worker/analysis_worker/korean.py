"""형상 분석 워커 로그 줄 앞에 붙는 한국어 설명 (S15P31D110-436).

`INFO [형상 분석 실패 · 결과 파일 만들기 단계 · …] JOB_RETRY worker=analysis …`처럼 사람이 읽는 문장을
대괄호로 앞에 둔다. 뒤의 `EVENT key=value`는 그대로라 Grafana 조회·경보는 바뀌지 않는다.

문장은 이 표의 고정 문구와 숫자로만 만든다. 받은 값이 표에 없으면 영문·숫자·`_`만 남겨 코드로 덧붙인다
(고객 글·주소·예외 원문이 섞이지 않게). `=`와 `"`는 쓰지 않는다(logfmt 해석이 깨지지 않게).
"""

import re

_CODE = re.compile(r"[A-Za-z0-9_.:]{1,64}")

# 여러 단계가 같은 문장을 쓰는 미측정 사유
_TOO_MANY_TRIANGLES = "삼각형이 너무 많아 건너뜀"
_TIMED_OUT = "시간 안에 끝나지 않아 건너뜀"
_COMPUTATION_ERROR = "계산 중 오류"

STAGES = {
    # 워커 단계
    "download": "원본 받기",
    "reuse": "기존 결과 재사용",
    "analyze": "형상 분석",
    "upload": "결과 저장",
    # 분석기 안 단계 (mesh_measurement.integrated_analysis)
    "load": "파일 불러오기",
    "inspection": "메시 검사·수리",
    "p01": "벽 두께",
    "localWall": "국소 벽 두께",
    "pinSplit": "핀 구분",
    "feature": "미세 형상",
    "cavity": "내부 빈 공간",
    "artifacts": "결과 파일 만들기",
}

REASONS = {
    # 파일 불러오기
    "PARSE_ERROR": "파일 형식을 읽을 수 없음",
    "ANALYZER_PARSE_ERROR": "파일 형식을 읽을 수 없음",
    "FILE_READ_ERROR": "원본 파일을 읽지 못함",
    "EMPTY_FILE": "파일이 비어 있음",
    "EMPTY_MESH": "삼각형이 하나도 없음",
    "FILE_LIMIT_EXCEEDED": "파일이 크기 상한을 넘음",
    "MESH_LIMIT_EXCEEDED": "삼각형 수가 상한을 넘음",
    "NON_FINITE_GEOMETRY": "좌표에 숫자가 아닌 값이 있음",
    "COORDINATE_LIMIT_EXCEEDED": "좌표가 허용 범위를 넘음",
    "UNSUPPORTED_FORMAT": "지원하지 않는 파일 형식",
    "UNSUPPORTED_OBJ_VERTEX": "지원하지 않는 OBJ 꼭짓점 형식",
    "UNSUPPORTED_OBJ_RECORD": "지원하지 않는 OBJ 줄이 있음",
    "OBJ_TRIANGULATION_REQUIRED": "OBJ 면이 삼각형이 아님",
    "INVALID_UNIT": "단위 값이 잘못됨",
    "UNSUPPORTED_GEOMETRY": "지원하지 않는 형상",
    "DUPLICATE_FACE": "같은 면이 겹쳐 있음",
    "DEGENERATE_FACE": "넓이가 0인 면이 있음",
    # 메시 검사·수리
    "DIAGNOSTICS_UNAVAILABLE": "형상 검사 라이브러리를 불러오지 못함",
    "SELF_INTERSECTION_CHECK_FAILED": "자기 교차 검사 중 오류",
    "REPAIR_DEPENDENCY_UNAVAILABLE": "수리 라이브러리를 불러오지 못함",
    "REPAIR_EXECUTION_FAILED": "메시 수리 중 오류",
    "OUTPUT_REQUIRED": "출력용 파일이 필요한데 만들 수 없음",
    "ORIENTATION_AREA_UNDEFINED": "면 넓이 합이 0이라 방향을 계산할 수 없음",
    "ANALYSIS_DIAGNOSTICS_INCOMPLETE": "메시 진단을 끝내지 못함",
    "SHELL_DIAGNOSTICS_INCOMPLETE": "껍데기의 닫힘·방향·교차 검사를 확정하지 못함",
    "MULTIPLE_MATERIAL_BODIES_UNSUPPORTED": "서로 떨어진 여러 몸체는 측정 지원 범위 밖임",
    "NON_POSITIVE_VOLUME": "껍데기로 계산한 재료 부피가 양수가 아님",
    "MATERIAL_SHELL_COMPUTATION_FAILED": "단일 몸체의 껍데기 검증 중 오류",
    "INVALID_MEASURED_TARGET": "측정 대상 값이 잘못됨",
    "SPATIAL_INTERSECTION_FAILED": "교차 계산 중 오류",
    "INTERSECTION_MEMORY_LIMIT": "교차 계산이 메모리 한도를 넘음",
    "TRIANGLE_LIMIT_EXCEEDED": _TOO_MANY_TRIANGLES,
    # 결과 파일 만들기
    "OUTPUT_PRECISION_LOSS": "출력용 STL로 바꾸면 좌표 정밀도가 너무 떨어짐",
    "OUTPUT_WRITE_ERROR": "결과 파일을 쓰지 못함",
    "OUTPUT_ALREADY_EXISTS": "결과 파일이 이미 있음",
    "OUTPUT_IS_SOURCE": "결과 파일 경로가 원본과 같음",
    "OUTPUT_FORMAT_UNSUPPORTED": "결과 파일 형식을 지원하지 않음",
    "OUTPUT_CLEANUP_ERROR": "임시 결과 파일을 지우지 못함",
    "ARTIFACT_LIMIT_EXCEEDED": "결과 파일이 크기 상한을 넘음",
    "PREVIEW_SIMPLIFICATION_FAILED": "미리보기용 모델을 줄이지 못함",
    "SELECTED_MESH_CHANGED": "분석 도중 대상 메시가 바뀜",
    # 단계별 미측정 사유 (분석은 계속된다)
    "CAVITY_TIMEOUT": _TIMED_OUT,
    "CAVITY_TRIANGLE_LIMIT_EXCEEDED": _TOO_MANY_TRIANGLES,
    "CAVITY_SHELL_LIMIT_EXCEEDED": "닫힌 껍데기가 너무 많아 건너뜀",
    "CAVITY_INVALID_MESH": "메시에 구멍·겹침이 있어 판정할 수 없음",
    "CAVITY_DIAGNOSTICS_INCOMPLETE": "자기 교차 여부를 몰라 건너뜀",
    "CAVITY_NUMERIC_AMBIGUOUS": "수치가 애매해 판정 보류",
    "CAVITY_NEAR_SURFACE_AMBIGUOUS": "면이 너무 가까워 판정 보류",
    "CAVITY_ORIENTATION_AMBIGUOUS": "면 방향이 애매해 판정 보류",
    "CAVITY_INCONSISTENT_CONTAINMENT": "껍데기 포함 관계가 맞지 않아 판정 보류",
    "CAVITY_INVALID_SIZE_METADATA": "파일 크기 정보가 잘못됨",
    "CAVITY_COMPUTATION_FAILED": _COMPUTATION_ERROR,
    "FEATURE_TIMEOUT": _TIMED_OUT,
    "FEATURE_TRIANGLE_LIMIT_EXCEEDED": _TOO_MANY_TRIANGLES,
    "FEATURE_INVALID_MESH": "메시에 구멍·겹침이 있어 판정할 수 없음",
    "FEATURE_DIAGNOSTICS_INCOMPLETE": "자기 교차 여부를 몰라 건너뜀",
    "FEATURE_COMPUTATION_FAILED": _COMPUTATION_ERROR,
    "NO_SUPPORTED_FEATURE_OBSERVATION": "잴 수 있는 미세 형상이 없음",
    "PIN_FEATURE_EVIDENCE_CONFLICT": "핀 구분 결과와 맞지 않아 보류",
    "LOCAL_WALL_TIME_LIMIT": _TIMED_OUT,
    "LOCAL_WALL_FACE_LIMIT": "면이 너무 많아 건너뜀",
    "LOCAL_WALL_PROBE_FAILED": _COMPUTATION_ERROR,
    "NO_OPPOSING_WALL_OBSERVATION": "마주 보는 벽을 찾지 못함",
    "WALL_RAYCAST_FAILED": "광선 계산 중 오류",
    "NO_WALL_LEFT": "핀을 빼면 남는 벽이 없음",
    "PARTIAL_FEATURE_SCOPE": "일부 형상만 잴 수 있어 판정 보류",
    "NON_OPPOSING_NORMAL": "마주 보는 면이 아님",
    "NON_PLANAR_PRISM_ROOT": "돌출부 밑면이 평면이 아님",
    "PRISM_ATTACHMENT_NOT_VERIFIED": "돌출부 연결을 확인하지 못함",
    "UNSUPPORTED_SIDE_STRIP": "지원하지 않는 옆면 모양",
    "SHARED_VERTEX_REQUIRED": "이웃 면이 꼭짓점을 공유하지 않음",
    "DEGENERATE_INTERSECTION_TRIANGLE": "교차 계산에 넓이 0인 삼각형이 있음",
    "PIN_CANDIDATE_LIMIT": "핀 후보가 너무 많음",
    "PIN_TIME_LIMIT": "핀 구분이 시간 안에 끝나지 않음",
    "PIN_WITNESS_MISMATCH": "핀 구분 근거가 맞지 않음",
    # 벽 두께 계산 근거
    "NUMERIC_RANGE_UNSUPPORTED": "모델이 커서 계산 정밀도 한도를 넘음",
    "WALL_BELOW_NUMERIC_RESOLUTION": "벽이 계산 정밀도보다 얇음",
    "FLOAT32_GEOMETRY_COLLAPSE": "좌표 정밀도가 모자라 면이 뭉개짐",
    "ILL_CONDITIONED_HIT_TRIANGLE": "광선이 맞은 면이 너무 가늘어 계산이 불안정함",
    "INCOMPLETE_RAY_COVERAGE": "광선이 표면을 다 덮지 못함",
    "RAY_ORIGINS_NOT_INSIDE": "광선 시작점이 모델 안에 있지 않음",
    "RAY_REFINEMENT_MISMATCH": "광선 정밀 계산 결과가 맞지 않음",
    "RAY_REFINEMENT_OUTSIDE_TRIANGLE": "정밀 계산 교차점이 면 밖에 있음",
    "INVALID_RAY_HIT": "광선 교차 결과가 잘못됨",
    "INVALID_SAMPLE_SURFACE": "표본을 뽑을 표면이 잘못됨",
    "INVALID_THICKNESS_SAMPLES": "두께 표본이 잘못됨",
    "INVALID_LOCAL_WALL_SAMPLES": "국소 벽 표본이 잘못됨",
    "INVALID_WALL_HIT_NORMAL": "광선이 맞은 면의 방향이 잘못됨",
    "INVALID_WALL_REPORT_VALUE": "벽 두께 보고값이 잘못됨",
    "INVALID_WALL_CONTRACT_EXCLUSION": "벽 두께 결과의 제외 정보가 맞지 않음",
    "INVALID_WALL_CONTRACT_INCOMPLETE": "벽 두께 결과가 다 채워지지 않음",
    "INVALID_WALL_CONTRACT_METHOD": "벽 두께 결과의 측정 방법이 맞지 않음",
    "INVALID_WALL_CONTRACT_STATE": "벽 두께 결과의 상태가 맞지 않음",
    "INVALID_WALL_CONTRACT_VALUE": "벽 두께 결과 값이 맞지 않음",
    "INVALID_WALL_CONTRACT_WITNESS": "벽 두께 결과의 근거 위치가 맞지 않음",
    "LOCAL_WALL_HIT_EVIDENCE_MISSING": "국소 벽 근거가 빠짐",
    "WALL_CONTRACT_EVIDENCE_MISSING": "벽 두께 근거가 빠짐",
    "WALL_HIT_EVIDENCE_MISMATCH": "벽 교차 근거가 맞지 않음",
    "WALL_HIT_EVIDENCE_UNRESOLVED": "벽 교차 근거를 확정하지 못함",
    "WALL_REFINEMENT_EVIDENCE_REQUIRED": "벽 정밀 계산 근거가 필요함",
    "WALL_SCENE_CONTEXT_MISMATCH": "벽 계산 장면이 메시와 맞지 않음",
    # 워커가 저장하는 코드
    "MODEL_TOO_COMPLEX": "모델이 복잡해 시간 안에 측정을 끝내지 못함(운영자 검토)",
    "ANALYZER_MEMORY_LIMIT": "메모리 상한을 넘어 분석을 멈춤",
    "ANALYZER_RESOURCE_CHECK_FAILED": "메모리 사용량을 확인하지 못함",
    "INVALID_SOURCE_SIZE": "원본 파일 크기가 잘못됨",
    "SOURCE_SIZE_MISMATCH": "원본 파일 크기가 기록과 다름",
    "STORAGE_UNAVAILABLE": "파일 저장소에 연결하지 못함",
    "INVALID_ARTIFACT_SIZE": "결과 파일 크기가 잘못됨",
    "INCOMPLETE_MEASUREMENTS": "측정값이 빠져 있음",
    "INVALID_MEASUREMENTS": "측정값이 잘못됨",
    "INVALID_MEASUREMENT_STATUS": "측정 상태 값이 잘못됨",
    "ANALYSIS_KEY_CONFLICT": "같은 분석 키에 다른 결과가 있음",
    "INVALID_ORIENTATIONS": "출력 방향 값이 잘못됨",
    "INVALID_ARTIFACT": "결과 파일이 잘못됨",
    "ANALYZER_PROCESS_FAILED": "분석 프로세스가 비정상 종료됨",
    "INVALID_ANALYZER_RESULT": "분석 결과를 읽지 못함",
    "ANALYZER_EXECUTION_FAILED": "분석기 내부 오류",
    "ANALYZER_VERSION_MISMATCH": "분석기 버전이 요청과 다름",
    "ANALYSIS_TIME_EXHAUSTED": "남은 시간이 모자라 분석을 시작하지 못함",
    "OUTPUT_ARTIFACT_REQUIRED": "출력용 파일이 없음",
    "PREVIEW_ARTIFACT_REQUIRED": "미리보기 파일이 없음",
    "WORKER_EXECUTION_FAILED": "워커 내부 오류",
    "LEASE_LOST": "작업 점유가 끊김",
    "WORKER_STOPPING": "워커가 종료되는 중",
    "SELF_INTERSECTION_UNVERIFIED": "자기 교차 여부를 확인하지 못함",
}

# 코드 없이 예외 종류만 온 경우
EXCEPTIONS = {
    "AnalysisDeadlineExceeded": "분석 시간이 다 됨",
    "MemoryError": "메모리 부족",
    "TimeoutError": "시간 초과",
}

_PASSED = {
    "PASSED",
    "MEASURED",
    "PROBED",
    "OBSERVED",
    "APPLIED",
    "NOT_NEEDED",
    "NOT_APPLIED",
    "NO_PIN",
}
_REPAIR = {
    "NOT_NEEDED": "수리 필요 없음",
    "SUCCEEDED": "수리함",
    "FAILED": "수리 실패",
}


def _code(value):
    """표에 없는 값은 영문·숫자 코드일 때만 그대로 쓴다."""
    return value if isinstance(value, str) and _CODE.fullmatch(value) else None


def reason(code, exception=None):
    if code in REASONS:
        return REASONS[code]
    if _code(code):
        return f"사유 코드 {code}"
    if exception in EXCEPTIONS:
        return EXCEPTIONS[exception]
    if _code(exception):
        return f"예외 {exception}"
    return None


def stage(name):
    return STAGES.get(name) or _code(name) or "알 수 없는 단계"


def _seconds(value):
    if type(value) in (int, float):
        return f"{value:.1f}초"
    return None


def _megabytes(value):
    if type(value) is int and value >= 1024 * 1024:
        return f"파일 {value / 1024 / 1024:.1f}MB"
    if type(value) is int and value >= 0:
        return f"파일 {value / 1024:.1f}KB"
    return None


def _round(values):
    attempt, maximum = values.get("attempt"), values.get("max_attempts")
    if type(attempt) is int and type(maximum) is int:
        return f"{attempt}/{maximum}회차"
    if type(attempt) is int:
        return f"{attempt}회차"
    return None


def _join(*parts):
    return " · ".join(p for p in parts if p)


def _analyzer_stage(values):
    name, state = values.get("stage"), values.get("state")
    label = stage(name)
    if state == "STARTED":
        return f"{label} 시작"
    seconds = _seconds(values.get("seconds"))
    why = values.get("reason")
    if name == "inspection":
        triangles = values.get("triangles")
        count = f"삼각형 {triangles:,}개" if type(triangles) is int else None
        # 수리 실패는 통과가 아니다(운영 검토로 간다). 검사만 끝났다고 쓴다
        title = f"{label} 완료" if why == "FAILED" else f"{label} 통과"
        return _join(title, _REPAIR.get(why) or _code(why), count, seconds)
    if state in _PASSED:
        note = "핀 구분함" if name == "pinSplit" and state == "APPLIED" else None
        return _join(f"{label} 통과", note, seconds)
    if state == "NOT_RUN":
        return _join(f"{label} 미측정", reason(why), seconds)
    if state == "ABANDONED":
        return _join(f"{label} 포기", reason(why), seconds)
    if state == "FAILED":
        return _join(f"{label} 측정 못함", reason(why), seconds)
    return _join(f"{label} {_code(state) or ''}".strip(), reason(why), seconds)


def _failure(values):
    """어느 단계에서 왜 멈췄는지. 분석기가 넘긴 세부(step·reason·exception)가 있으면 그것을 앞세운다."""
    step = values.get("step")
    why = reason(values.get("reason"), values.get("exception")) or reason(
        values.get("code")
    )
    library = _code(values.get("library"))
    where = _code(values.get("where"))
    return _join(
        f"{stage(step)} 단계" if step else None,
        why,
        f"{library} 라이브러리에서 오류" if library else None,
        f"위치 {where}" if where else None,
    )


# 값과 상관없이 늘 같은 문장인 이벤트
_FIXED = {
    "WORKER_STOPPED": "형상 분석 워커 종료",
    "JOB_MESSAGE_INVALID": "형식이 잘못된 분석 요청이라 버림",
    "JOB_RECEIVED": "분석 요청 받음",
    "JOB_SKIPPED": "이미 처리됐거나 지금 처리할 수 없는 요청이라 건너뜀",
    "JOB_MEMORY_FALLBACK": "동시 실행 메모리 상한(2GB)을 넘음 · 다음 시도는 단독으로 5GB까지",
    "LEASE_RENEW_FAILED": "작업 점유 연장 실패 · 이 시도는 곧 중단됨",
}


def _worker_started(values, _context):
    return f"형상 분석 워커 시작 · 동시 처리 {values.get('concurrency')}개"


def _cycle_failed(values, _context):
    return _join("분석 요청 받기 실패 · 5초 뒤 다시 받음", reason(values.get("code")))


def _slot_waiting(values, _context):
    if values.get("exclusive"):
        return "단독 실행 차례 기다리는 중 · 다른 분석이 끝나야 시작"
    return "동시 실행 자리 기다리는 중"


def _claimed(values, _context):
    attempt = values.get("attempt")
    title = (
        "형상 분석 재시도 중"
        if type(attempt) is int and attempt > 1
        else "형상 분석 시작"
    )
    return _join(title, _round(values), _megabytes(values.get("size_bytes")))


def _stage_started(values, _context):
    return f"{stage(values.get('stage'))} 시작"


def _stage_finished(values, _context):
    return _join(f"{stage(values.get('stage'))} 통과", _seconds(values.get("seconds")))


def _stage_failed(values, _context):
    return _join(f"{stage(values.get('stage'))} 실패", _seconds(values.get("seconds")))


def _completed(values, _context):
    seconds = _seconds(values.get("seconds"))
    if values.get("outcome") == "REUSED":
        return _join("기존 결과 재사용 완료", seconds)
    return _join("형상 분석 완료", seconds)


def _needs_review(_values, context):
    review = context.get("review") or []
    parts = [f"{stage(name)}({reason(code) or '사유 없음'})" for name, code in review]
    return _join("제작 검사 확인 필요", *parts, "운영자 검토로 넘김(가격은 계산)")


def _retry(values, context):
    attempt, maximum = values.get("attempt"), values.get("max_attempts")
    following = (
        f"약 1~2분 뒤 다시 시도({attempt + 1}/{maximum}회차)"
        if type(attempt) is int and type(maximum) is int
        else "약 1~2분 뒤 다시 시도"
    )
    return _join(
        "형상 분석 실패",
        _failure(values),
        following,
        "다음 시도는 단독 실행" if context.get("exclusive_next") else None,
    )


def _failed(values, _context):
    if values.get("code") == "ANALYZER_PARSE_ERROR":
        return "파일을 읽을 수 없어 분석 중단 · 다시 시도하지 않음"
    return _join(
        "형상 분석 최종 실패", _failure(values), _round(values), "더 시도하지 않음"
    )


def _fenced(values, _context):
    step = values.get("step")
    return _join(
        "작업 점유가 끊겨 이 시도 중단 · 시도 시간이 끝났거나 다른 워커가 가져감",
        f"{stage(step)} 단계" if step else None,
        _seconds(values.get("seconds")),
    )


def _aborted(values, _context):
    return _join("처리 중 오류로 중단 · 요청이 다시 배달됨", reason(values.get("code")))


# 값에 따라 문장이 달라지는 이벤트
_DESCRIBERS = {
    "WORKER_STARTED": _worker_started,
    "WORKER_CYCLE_FAILED": _cycle_failed,
    "SLOT_WAITING": _slot_waiting,
    "JOB_CLAIMED": _claimed,
    "STAGE_STARTED": _stage_started,
    "STAGE_FINISHED": _stage_finished,
    "STAGE_FAILED": _stage_failed,
    "ANALYZER_STAGE": lambda values, _context: _analyzer_stage(values),
    "JOB_COMPLETED": _completed,
    "JOB_NEEDS_REVIEW": _needs_review,
    "JOB_RETRY": _retry,
    "JOB_FAILED": _failed,
    "JOB_FENCED": _fenced,
    "JOB_ABORTED": _aborted,
}


def describe(event, values, context=None):
    """로그 줄 앞에 붙일 한국어 문장. 형상 분석 워커가 아니거나 표에 없는 이벤트면 None."""
    if values.get("worker") != "analysis":
        return None
    if event in _FIXED:
        return _FIXED[event]
    describer = _DESCRIBERS.get(event)
    return describer(values, context or {}) if describer else None
