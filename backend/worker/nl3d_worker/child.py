"""기하 처리만 자식 프로세스에서 실행한다. DB·저장소 키는 전달하지 않는다."""

import time

from nl3d_cpu import STAGE_VERSION
from nl3d_cpu.dfm_preview import DfmRules
from nl3d_cpu.stage import StageRequest, run_stage

ANALYZER_VERSION = STAGE_VERSION


def analyze(source, unit, settings, directory, *, remaining_seconds=None):
    # 외부 문자열을 실행하지 않는다. 검증된 계획을 순수 CPU 함수에 넘긴다.
    # 남은 시간(remaining_seconds): 실행기가 부르기 직전에 잰 작업 마감(점유 마감 − 30초)까지의 초
    # (analysis_worker/child.py). 판정마다 정식 분석 기한을 여기에 맞춘다(nl3d_cpu stage.analysis_seconds)
    deadline = (
        None if remaining_seconds is None else time.monotonic() + remaining_seconds
    )
    request = StageRequest(
        source_path=source,
        source_kind=settings["sourceKind"],
        plan=settings["plan"],
        unit=unit,
        mm_per_unit=settings.get("mmPerUnit"),
        source_openings=(
            None
            if settings.get("sourceOpenings") is None
            else tuple(settings["sourceOpenings"])
        ),
        max_dimension_mm=settings.get("maxDimensionMm"),
        min_wall_mm=settings["minWallMm"],
        rules=DfmRules(**settings.get("rules", {})),
        deadline=deadline,
    )
    return {
        "analyzerVersion": ANALYZER_VERSION,
        "stage": run_stage(request, directory / "artifacts"),
    }
