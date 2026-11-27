"""One CPU stage run: input mesh + confirmed plan -> result.stl, preview.glb and a result dict.

Order: printable cleanup with the second wall pass -> precise operations -> DFM preview -> for
generated output that an edit spoiled or whose wall is still thin, one more grid pass and
preview (for a thin wall it is kept only if it helps). Contract 5.2 lists the
second wall pass after the operations; here it runs inside the cleanup, before them, so the
operations' exact numbers survive (docs/ai/212-nl3d-cpu-stage.md, differences). Leading RESIZE operations that keep proportions are folded into the target scale
and then applied again exactly (a factor close to 1) to meet the ±0.1 mm promise. A new
generation whose target is longer than CLEANUP_LONGEST_MM is cleaned up at that size and
scaled to the target uniformly before the operations, so holes and rings are cut at the real
size (F9). A cleanup that lost part of the shape is a failure (printable.shape_loss). No
database, storage or queue here: the worker adapter feeds this function and stores what it
returns.
"""

from dataclasses import dataclass, field
import gc
import hashlib
import math
from pathlib import Path
import time

import numpy as np
import trimesh

from . import STAGE_VERSION
from .dfm_preview import RANK, DfmRules
from .official_dfm import ANALYSIS_SECONDS, preview
from .limits import MAX_STL_BYTES, fit_factor, fits_build_volume
from .plan import validate_plan
from .keyring_hole import keep_holes_open
from .precise_ops import OperationError, apply_operations, resize, resize_factors
from .printable import (
    OutputTooLarge,
    PrintableSettings,
    land_in_build_volume,
    make_printable,
    scale_result,
    shape_loss,
)

SOURCE_KINDS = ("GPU_BAKED", "UPLOAD")
# 새로 만들기(GENERATE)의 목표 최장변이 이보다 크면 이 크기에서 출력용 정리를 하고 목표 크기로 균일하게
# 키운다. 감싸기 반경(0.4·0.8·1.2mm)과 벽 목표가 mm 고정이라, 크게 정리하면 칸 수가 모자라 몸통을 잃거나
# 칼날 벽이 남았다(F9, 59번: 100mm 48건 중 실패 8·몸통 없이 PASS 1 → 40mm에서 정리 후 확대 48 PASS).
# None이면 목표 크기에서 정리한다(0.4.x 방식). 다른 방식(감싸기 반경 칸 수 기준 확대)과 바꿔 시험할 때 쓴다
CLEANUP_LONGEST_MM = 40.0
# 계약 7.2 NOT_REPAIRABLE의 details.cause. 화면이 원인별 문구를 고른다
#   SHAPE_LOST: 정리하다 모양 일부를 잃음(속이 빔·몸통 깨짐·부품 사라짐, printable.shape_loss)
#   NOT_CLOSED: 닫힌 모양으로 만들지 못함
#   MIN_WALL·MESH_ERROR·BUILD_VOLUME: DFM 미리 판정에서 고치지 못한 항목
#   WALL_UNMEASURED: 업로드 정밀 편집이 벽 두께를 잴 수 없는 모양을 만듦
FAILURE_CAUSES = (
    "SHAPE_LOST",
    "NOT_CLOSED",
    "MIN_WALL",
    "MESH_ERROR",
    "BUILD_VOLUME",
    "WALL_UNMEASURED",
)
# 생성형 결과를 다시 만들면 seed가 새로 정해져 모양이 달라진다(자동으로 다시 만들지는 않는다)
RETRY_NEW_SHAPE = "다시 만들면 다른 모양으로 만들어져요."
# 형상 손실 신호별 실패 문구(docs/ui-rules.md 8장 해요체). 떨어진 부품은 경고 후 통과가 아니라 실패로 막는다
# (2026-11-25 사용자 결정, 60번: 40mm PASS 48 → 45를 알고 고름)
SHAPE_LOST_MESSAGES = {
    "PART_LOST": "만드는 중에 일부 부품이 몸에서 떨어져 빠졌어요.",
    "PART_DETACHED": "만든 모양에서 일부 부품이 몸과 떨어져 있어요.",
    "BODY_BROKEN": "만드는 중에 몸통 일부가 깨져 빠졌어요.",
    "HOLLOW": "만드는 중에 몸통 속이 비었어요.",
}
# KEYRING_HOLE result notes for the customer, by the kind the shape got (keyring_hole.py)
KEYRING_HOLE_NOTES = {
    "BLIND": "윗부분에 키링 아이핀을 붙일 수 있는 구멍(지름 1.2mm)을 뚫었어요.",
    "THROUGH": "납작한 모양이라 윗부분에 키링 고리를 끼울 수 있는 지름 3mm 구멍을 앞뒤로 뚫었어요.",
}
MM_PER_UNIT = {"MM": 1.0, "INCH": 25.4}
RESULT_STL = "result.stl"  # 출력용 결과 파일 이름


class StageFailure(Exception):
    """Contract 7.2 failure: code, Korean message, retryable, details."""

    def __init__(self, code, message, retryable=False, details=None):
        super().__init__(message)
        self.code, self.message = code, message
        self.retryable, self.details = retryable, details or {}

    def to_dict(self):
        return {
            "code": self.code,
            "message": self.message,
            "retryable": self.retryable,
            "details": self.details,
        }


@dataclass(frozen=True)
class StageRequest:
    """What the worker adapter reads from model_jobs for one run.

    GPU_BAKED: the GPU worker's baked.glb (glTF, +Y up). GENERATE output is normalised, so
    max_dimension_mm sets the size; SHAPE_EDIT keeps the source's scale through mm_per_unit.
    UPLOAD: the customer's STL/OBJ in `unit` (precise edits only).
    """

    source_path: Path
    source_kind: str
    plan: dict
    unit: str = "MM"
    mm_per_unit: float | None = None
    max_dimension_mm: float | None = None
    # SHAPE_EDIT: openings of the generation the edited shape comes from (plan.generative.openings
    # of the GENERATE job at the start of the sourceJob chain). None: not known (an upload, or a
    # generation before openings existed) and the default (LEGACY_OPENINGS) applies.
    source_openings: tuple | None = None
    min_wall_mm: float = 0.6
    # GENERATE output larger than this is cleaned up at this size and scaled (CLEANUP_LONGEST_MM)
    cleanup_longest_mm: float | None = CLEANUP_LONGEST_MM
    printable: PrintableSettings = field(default_factory=PrintableSettings)
    rules: DfmRules = field(default_factory=DfmRules)
    # time.monotonic() by which the stage must be done (the worker's job deadline less its own
    # margin); None: no deadline (local runs). It sets each DFM analysis's time budget
    deadline: float | None = None


# what a DFM judgement leaves after the integrated analysis for the partial preview it may fall
# back to and for writing the result (official_dfm)
JUDGE_RESERVE_SECONDS = 60.0


def analysis_seconds(request):
    """Time for one integrated analysis: ANALYSIS_SECONDS, or less when the job's deadline is
    nearer (a second grid pass judges two or three times)."""
    if request.deadline is None:
        return ANALYSIS_SECONDS
    left = request.deadline - time.monotonic() - JUDGE_RESERVE_SECONDS
    return max(0.0, min(ANALYSIS_SECONDS, left))


def _warn(code, message):
    return {"code": code, "message": message}


def load_source(request):
    path = Path(request.source_path)
    if request.source_kind not in SOURCE_KINDS:
        raise StageFailure("SOURCE_UNREADABLE", "알 수 없는 입력 종류입니다.")
    if not path.is_file() or path.stat().st_size > MAX_STL_BYTES:
        raise StageFailure("SOURCE_UNREADABLE", "입력 파일이 없거나 100MiB를 넘습니다.")
    try:
        mesh = trimesh.load(path, force="mesh")
    except (ValueError, KeyError, IndexError, OSError) as error:
        raise StageFailure("SOURCE_UNREADABLE", "입력 파일을 읽지 못했어요.") from error
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) == 0:
        raise StageFailure("SOURCE_UNREADABLE", "입력 파일에 삼각형이 없어요.")
    extents = np.asarray(mesh.extents, float)
    if not np.all(np.isfinite(extents)) or extents.max() <= 0:
        raise StageFailure(
            "SOURCE_UNREADABLE", "입력 파일의 크기가 0이거나 올바르지 않아요."
        )
    if request.source_kind == "GPU_BAKED":
        # glTF is +Y up; the contract (and face names) use +Z up.
        v = np.asarray(mesh.vertices)
        mesh = trimesh.Trimesh(
            np.column_stack([v[:, 0], -v[:, 2], v[:, 1]]), mesh.faces, process=False
        )
    return mesh


def base_scale(request, mesh):
    """mm per input unit before the plan's own RESIZE operations."""
    generative = request.plan.get("generative")
    if request.source_kind == "UPLOAD":
        if generative is not None or request.unit not in MM_PER_UNIT:
            raise StageFailure(
                "PLAN_INVALID", "업로드 파일에는 정밀 편집만 쓸 수 있어요."
            )
        return MM_PER_UNIT[request.unit]
    if generative is None:
        raise StageFailure("PLAN_INVALID", "생성형 결과에는 생성형 계획이 필요해요.")
    if generative["mode"] == "SHAPE_EDIT":
        scale = request.mm_per_unit
        if scale is None or not math.isfinite(scale) or scale <= 0:
            raise StageFailure("PLAN_INVALID", "형태 편집 결과의 원본 배율이 없어요.")
        return float(request.mm_per_unit)
    size = request.max_dimension_mm
    if size is None or not math.isfinite(size) or not 5 <= size <= 200:
        raise StageFailure("PLAN_INVALID", "생성 결과의 크기(5~200mm)가 필요해요.")
    return request.max_dimension_mm / float(mesh.extents.max())


def folded_scale(extents_mm, operations):
    """Extra uniform scale from the leading RESIZE operations that keep proportions."""
    factor, extents = 1.0, np.asarray(extents_mm, float)
    for index, op in enumerate(operations):
        if op["op"] != "RESIZE" or not op.get("keepProportions", True):
            break
        _, scale = resize_factors(extents, op, index)
        factor *= float(scale[0])
        extents = extents * scale
    return factor


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_outputs(mesh, workdir):
    """result.stl은 출력 형상 그대로, preview.glb는 화면용으로 면 수를 줄인다.

    preview.glb는 고객 브라우저로 가므로 출력 형상 그대로 두면 저장해 바로 출력할 수 있다. 분석 미리보기와 같은
    상한(mesh_measurement PREVIEW_FACES)으로 줄인다 (S15P31D110-452)
    """
    from mesh_measurement.analysis_artifacts import display_mesh

    stl, glb = workdir / RESULT_STL, workdir / "preview.glb"
    mesh.export(stl, file_type="stl")
    shown = display_mesh(mesh)
    v = np.asarray(shown.vertices)
    view = trimesh.Trimesh(
        np.column_stack([v[:, 0], v[:, 2], -v[:, 1]]), shown.faces, process=False
    )
    view.export(glb, file_type="glb")
    files = []
    for name, role, content_type, path in (
        (RESULT_STL, "PRINT", "model/stl", stl),
        ("preview.glb", "PREVIEW", "model/gltf-binary", glb),
    ):
        files.append(
            {
                "name": name,
                "role": role,
                "contentType": content_type,
                "path": str(path),
                "sizeBytes": path.stat().st_size,
                "sha256": sha256(path),
            }
        )
    return files


def mark_auto_fixed(dfm, report):
    fixed = {
        "BUILD_VOLUME": report.fit_factor < 1.0,
        "MESH_ERROR": report.path == "voxel" and not report.input_watertight,
        "MIN_WALL": report.thickened_mm3 > 0,
        "MIN_FEATURE": False,  # measured, but this stage never thickens fine features
        "ENCLOSED_CAVITY": report.cavity_filled_mm3 > 0,
        "OVERHANG": False,
    }
    for check in dfm["checks"]:
        check["autoFixed"] = fixed[check["ruleCode"]]
    return dfm


def _verdicts(dfm):
    return {c["ruleCode"]: c["verdict"] for c in dfm["checks"]}


def broken(dfm):
    """Not returned as a result: a FAIL, or a mesh the service inspection would not pass."""
    return dfm["verdict"] == "FAIL" or _verdicts(dfm)["MESH_ERROR"] != "PASS"


def needs_repair(dfm):
    """Broken, or the local wall check could not finish (the service would send it to review)."""
    return broken(dfm) or _verdicts(dfm)["MIN_WALL"] == "UNMEASURED"


def thin_only(dfm):
    """Printable but a wall under the material minimum: a WARN the customer must accept before
    ordering (orders.acknowledgedWarnRules), on a result we say we thickened.

    The notice for a short excluded observation (sharp tips, folded edges) is a WARN too, but
    the wall meets the minimum there and thickening does not reach those spots."""
    wall = next(c for c in dfm["checks"] if c["ruleCode"] == "MIN_WALL")
    return (
        not needs_repair(dfm)
        and wall["verdict"] == "WARN"
        and wall.get("wallNotice") is None
    )


def _wall_mm(dfm):
    return next(c for c in dfm["checks"] if c["ruleCode"] == "MIN_WALL").get("measured")


def improved(before, after):
    """The repair pass is kept for a thin wall only if it is no worse anywhere and thicker."""
    if broken(after) or RANK[after["verdict"]] > RANK[before["verdict"]]:
        return False
    return (_wall_mm(after) or 0) > (_wall_mm(before) or 0)


def judge(result, workdir, request, report, timing):
    files = write_outputs(result, workdir)
    clock = time.perf_counter()
    dfm = preview(
        workdir / RESULT_STL,
        request.min_wall_mm,
        request.rules,
        workdir=workdir,
        seconds=analysis_seconds(request),
    )
    timing["dfm"] = round(timing.get("dfm", 0) + time.perf_counter() - clock, 2)
    return files, mark_auto_fixed(dfm, report)


def baseline(mesh, workdir, request, report, timing):
    """The same judgement for the upload before its edits (only asked when an edit went bad)."""
    before = workdir / "before"
    before.mkdir(exist_ok=True)
    mesh.export(before / "before.stl", file_type="stl")
    clock = time.perf_counter()
    dfm = preview(
        before / "before.stl",
        request.min_wall_mm,
        request.rules,
        workdir=before,
        seconds=analysis_seconds(request),
    )
    timing["dfm"] = round(timing.get("dfm", 0) + time.perf_counter() - clock, 2)
    return mark_auto_fixed(dfm, report)


def _operation_failed(error):
    return StageFailure(
        "OPERATION_FAILED", str(error), details={"operationIndex": error.index}
    )


def _hollow_fill(request):
    """첫 정리 단계의 (fill_hollow, openings).

    A newly generated model's unseen sides are the generator's guess (bundles 41, 42): the
    inside of a shell left open where the object should be closed is filled, faces the plan
    declares open (openings) are kept. A shape edit is regenerated the same way (Alchemy3D
    output baked into a thin double shell): one opening in it left a 0.7 mm hollow shell,
    89.4 -> 19.8 cm3 (dev 11/16), so it is filled too, keeping the openings of the generation
    it comes from. Uploads keep their own shape.
    """
    generative = request.plan.get("generative") or {}
    mode = generative.get("mode")
    fill_hollow = request.source_kind == "GPU_BAKED" and mode in (
        "GENERATE",
        "SHAPE_EDIT",
    )
    if mode == "GENERATE":
        openings = generative.get("openings")
    elif request.source_openings is None:
        openings = None
    else:
        openings = list(request.source_openings)
    return fill_hollow, openings


def _first_printable(request, mesh, factor):
    """출력용 정리. 큰 새로 만들기는 작게 정리한 뒤 `factor`까지 균일하게 키운다(CLEANUP_LONGEST_MM)."""
    clean = _cleanup_factor(request, mesh, factor)
    upscale = 1.0
    if clean < factor:
        # as scale_result will apply it, build-volume fit included (73번: a 200 mm request
        # came out 146 mm)
        upscale = factor / clean * round(fit_factor(mesh.extents * factor), 4)
    printable, report = _clean(request, mesh, clean, upscale)
    if clean < factor:
        report.cleanup_longest_mm = request.cleanup_longest_mm
        printable = scale_result(
            printable, report, factor / clean, mesh.extents * factor
        )
    return printable, report


def _clean(request, mesh, factor, upscale=1.0):
    fill_hollow, openings = _hollow_fill(request)
    try:
        printable, report = make_printable(
            mesh,
            mm_per_unit=factor,
            min_wall_mm=request.min_wall_mm,
            force_remesh=request.source_kind == "GPU_BAKED",
            fill_hollow=fill_hollow,
            openings=openings,
            settings=request.printable,
            upscale=upscale,
        )
    except OutputTooLarge as error:
        raise StageFailure("OUTPUT_TOO_LARGE", str(error)) from error
    if not (report.watertight and report.winding_consistent):
        raise StageFailure(
            "NOT_REPAIRABLE",
            f"출력 가능한 형태로 고치지 못했어요. {RETRY_NEW_SHAPE}",
            retryable=request.source_kind == "GPU_BAKED",
            details={"cause": "NOT_CLOSED"},
        )
    _fail_if_shape_lost(request, report, openings)
    return printable, report


def _fail_if_shape_lost(request, report, openings):
    """새로 만들기 결과가 정리 중에 모양을 잃었으면 결과로 내보내지 않는다(printable.shape_loss).

    망가진 결과는 DFM을 통과할 수 있다(F9: 몸통 없는 100mm 용이 PASS). 형태 편집은 아직 같은 표본으로
    확인하지 않아 신호만 남긴다."""
    generative = request.plan.get("generative") or {}
    report.shape_loss = shape_loss(report, request.printable, closed=openings == [])
    if report.shape_loss and generative.get("mode") == "GENERATE":
        raise StageFailure(
            "NOT_REPAIRABLE",
            f"{SHAPE_LOST_MESSAGES[_main_signal(report.shape_loss)]} {RETRY_NEW_SHAPE}",
            retryable=True,
            details={"cause": "SHAPE_LOST", "signals": list(report.shape_loss)},
        )


def _main_signal(signals):
    """문구에 쓸 신호 하나: 몸통 문제(BODY_BROKEN·HOLLOW)가 부품 손실보다 앞선다."""
    return next(
        s
        for s in ("BODY_BROKEN", "HOLLOW", "PART_LOST", "PART_DETACHED")
        if s in signals
    )


def _cleanup_factor(request, mesh, factor):
    """출력용 정리를 할 배율. 큰 새로 만들기는 CLEANUP_LONGEST_MM에서 정리한다."""
    generative = request.plan.get("generative") or {}
    limit = request.cleanup_longest_mm
    longest = float(mesh.extents.max())
    if generative.get("mode") != "GENERATE" or limit is None:
        return factor
    return min(factor, limit / longest)


def _exact_size(request, printable, report, operations):
    """The grid moves the surface by a fraction of a voxel; land the size exactly. If that puts
    another side a fraction over the build volume, shrink by just that much (the longest side
    then misses the target by the same fraction)."""
    generative = request.plan.get("generative") or {}
    leading_resize = bool(operations) and operations[0]["op"] == "RESIZE"
    if (
        generative.get("mode") == "GENERATE"
        and not leading_resize
        and report.fit_factor == 1
    ):
        exact = {
            "op": "RESIZE",
            "axis": "LONGEST",
            "targetMm": request.max_dimension_mm,
        }
        printable, _ = resize(printable, exact)
        printable, extra = land_in_build_volume(printable)
        report.exact_fit_scale = round(extra, 6)
    return printable


def _repair_pass(ctx, result, dfm, warnings, thin, spoiled_edit):
    """편집이 망쳤거나 벽이 얇은 생성 결과의 두 번째 격자 처리.
    (result, files, dfm, warnings)를 돌려주고, 얇은 벽이면 나아질 때만 남긴다. 부품을 버린 후보는
    쓰지 않는다(printable.shape_loss)."""
    request, workdir = ctx["request"], ctx["workdir"]
    report, timing, details = ctx["report"], ctx["timing"], ctx["details"]
    # A hole on a curved surface leaves a knife-edge rim, and a boolean can leave faces
    # the inspection calls self-intersecting. Generated output is a remeshed surface
    # anyway, so it goes through the grid once more (verify -> repair -> verify again).
    before = (result, dfm, list(warnings), report.thickened_mm3)
    clock = time.perf_counter()
    # back to the edited size (body and ring together), not to maxDimensionMm: that
    # would shrink the ring and the walls with it
    edited_size = {
        "op": "RESIZE",
        "axis": "LONGEST",
        "targetMm": float(result.extents.max()),
    }
    # Open shells were filled in the first pass, before the operations. Filling here would
    # fill a blind HOLE back in: it is open one way only, like a shell (MR !317 review).
    result, again = make_printable(
        result,
        mm_per_unit=1.0,
        min_wall_mm=request.min_wall_mm,
        force_remesh=True,
        settings=request.printable,
    )
    # A repair that dropped a part is not a candidate: judge the result before it instead (the
    # final checks would otherwise pass a shape that lost a part, 61번 검토 P2)
    again.shape_loss = shape_loss(again, request.printable, closed=False)
    if again.shape_loss:
        report.repair_pass = {**again.to_dict(), "kept": False}
        timing["repair"] = round(time.perf_counter() - clock, 2)
        kept, dfm, warnings, _ = before
        return kept, write_outputs(kept, workdir), dfm, warnings
    result, _ = apply_operations(result, [edited_size])
    try:
        result = keep_holes_open(result, details)
    except OperationError as error:
        raise _operation_failed(error) from error
    report.thickened_mm3 = round(report.thickened_mm3 + again.thickened_mm3, 2)
    report.repair_pass = {**again.to_dict(), "kept": True}
    timing["repair"] = round(time.perf_counter() - clock, 2)
    warnings = [w for w in warnings if w["code"] != "REMESHED"]
    warnings.append(
        _warn(
            "REMESHED",
            "출력할 수 있게 격자로 다시 만들었어요. 작은 세부와 구멍·고리 치수가 0.1mm 정도 달라질 수 있어요.",
        )
    )
    files, dfm = judge(result, workdir, request, report, timing)
    if thin and not spoiled_edit and not improved(before[1], dfm):
        result, dfm, warnings, report.thickened_mm3 = before
        report.repair_pass["kept"] = False
        files = write_outputs(result, workdir)
    return result, files, dfm, warnings


def _fail_if_unprintable(ctx, printable, dfm, edited):
    request = ctx["request"]
    # The customer's own file measured fine but the edited one does not: the edit made it
    # unmeasurable (a knife-edge hole rim), which the service would send to manual review.
    spoiled = (
        request.source_kind == "UPLOAD"
        and edited
        and needs_repair(dfm)
        and not broken(dfm)
        and not needs_repair(
            baseline(printable, ctx["workdir"], request, ctx["report"], ctx["timing"])
        )
    )
    if broken(dfm) or spoiled:
        message = f"출력할 수 없는 부분을 고치지 못했어요. {RETRY_NEW_SHAPE}"
        if edited:
            message = "편집한 부분이 출력하기 어려운 모양이 됐어요. 위치나 크기를 바꿔 다시 시도해 주세요."
        raise StageFailure(
            "NOT_REPAIRABLE",
            message,
            retryable=request.source_kind == "GPU_BAKED",
            details={"cause": dfm_cause(dfm), "dfmPreview": dfm},
        )


def dfm_cause(dfm):
    """DFM 미리 판정에서 결과를 막은 항목(FAILURE_CAUSES). 메시 오류, 얇은 벽, 장비 크기 순서.
    FAIL이 될 수 있는 항목은 이 셋이다(dfm_preview.judge). 남는 경우는 업로드 정밀 편집이 벽을 잴 수
    없게 만든 경우(spoiled)다."""
    verdicts = _verdicts(dfm)
    if verdicts["MESH_ERROR"] != "PASS":
        return "MESH_ERROR"
    for rule in ("MIN_WALL", "BUILD_VOLUME"):
        if verdicts[rule] == "FAIL":
            return rule
    return "WALL_UNMEASURED"


def _closing_warnings(request, details, warnings, result):
    """완성 결과의 고객 안내 경고를 붙이고 조각 수를 돌려준다."""
    # A 1.2 mm hole is hard to spot in the preview: say where the keyring goes.
    for detail in details:
        if detail["op"] == "KEYRING_HOLE":
            warnings.append(_warn("KEYRING_HOLE", KEYRING_HOLE_NOTES[detail["kind"]]))
    if request.plan.get("generative") is not None:
        warnings.append(
            _warn(
                "DIMENSIONS_APPROXIMATE",
                "생성 모델의 세부 치수는 정확하지 않을 수 있어요. 전체 크기와 연산은 정확히 맞춥니다.",
            )
        )
    components = len(result.split(only_watertight=False))
    if components > 1:
        warnings.append(
            _warn(
                "MULTIPLE_PARTS",
                f"서로 떨어진 부분이 {components}개 있어 따로 출력돼요.",
            )
        )
    return components


def _run(request, workdir, timing):
    clock = time.perf_counter()
    errors = validate_plan(request.plan)
    if errors:
        raise StageFailure(
            "PLAN_INVALID", "계획이 허용 범위를 벗어났어요.", details={"fields": errors}
        )
    mesh = load_source(request)
    operations = request.plan.get("operations", [])
    factor = base_scale(request, mesh)
    try:
        factor *= folded_scale(mesh.extents * factor, operations)
    except OperationError as error:
        raise _operation_failed(error) from error
    printable, report = _first_printable(request, mesh, factor)
    # the source (a GPU mesh of up to 300k faces with its caches) is not needed again; a
    # second grid pass below builds a grid as large as the first on top of what is kept
    del mesh
    timing["printable"] = round(time.perf_counter() - clock, 2)
    clock = time.perf_counter()
    printable = _exact_size(request, printable, report, operations)
    try:
        result, details = apply_operations(printable, operations)
    except OperationError as error:
        raise _operation_failed(error) from error
    timing["operations"] = round(time.perf_counter() - clock, 2)
    if not fits_build_volume(result.extents):
        raise StageFailure(
            "OUT_OF_BUILD_VOLUME", "결과가 장비 크기(200×125×210mm)를 넘어요."
        )
    warnings = list(report.warnings)
    edited = any(op["op"] != "RESIZE" for op in operations)
    files, dfm = judge(result, workdir, request, report, timing)
    spoiled_edit = edited and needs_repair(dfm)
    # A wall the service still calls thin after the cleanup (the exact size shrinks it a
    # little, a ring adds new walls) gets the same second grid pass, kept only if it helps.
    thin = thin_only(dfm)
    # 단계 공통 값을 묶어 도우미에 넘긴다
    ctx = {
        "request": request,
        "workdir": workdir,
        "report": report,
        "timing": timing,
        "details": details,
    }
    if request.source_kind == "GPU_BAKED" and (spoiled_edit or thin):
        gc.collect()  # 첫 정리의 큰 배열을 돌려준 뒤 두 번째 격자를 만든다(D' 헬멧 100mm 최고 메모리)
        result, files, dfm, warnings = _repair_pass(
            ctx, result, dfm, warnings, thin, spoiled_edit
        )
    _fail_if_unprintable(ctx, printable, dfm, edited)
    components = _closing_warnings(request, details, warnings, result)
    return {
        "stageVersion": STAGE_VERSION,
        "files": files,
        "mesh": {
            "bboxMm": dict(zip("xyz", (round(float(v), 3) for v in result.extents))),
            "volumeMm3": round(float(result.volume), 2),
            "triangleCount": int(len(result.faces)),
            "isWatertight": bool(result.is_watertight),
            "components": components,
        },
        "appliedPlan": request.plan,
        "operations": details,
        "dfmPreview": dfm,
        "warnings": warnings,
        "printable": report.to_dict(),
    }


def run_stage(request, workdir):
    """Run one stage. Returns {"result": ...} or {"failure": ...}; never half of both.

    Only StageFailure becomes a contract failure. Anything else propagates so the worker treats
    it as a transient error and retries, as the analysis worker does (BE160).
    """
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    timing, clock = {}, time.perf_counter()
    try:
        result = _run(request, workdir, timing)
    except StageFailure as failure:
        return {"failure": failure.to_dict(), "timingSeconds": timing}
    timing["total"] = round(time.perf_counter() - clock, 2)
    result["timingSeconds"] = timing
    return {"result": result}
