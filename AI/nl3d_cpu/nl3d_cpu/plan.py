"""Plan validation, contract 5.4. The same rules run before a job is created and again in the
CPU stage, which never trusts a stored plan blindly."""

import math

from .faces import FACES

MAX_OPERATIONS = 5
OPS = ("RESIZE", "HOLE", "KEYRING_LOOP", "KEYRING_HOLE")
# plan.generative.openings: faces of a generated object meant to be open (a bell's bottom,
# a cup's top). Absent before the interpretation sends it.
OPENINGS = ("TOP", "BOTTOM", "SIDE")
LIMITS = {
    "targetMm": (1.0, 210.0),
    "diameterMm": (0.8, 50.0),
    "depthMm": (0.5, 210.0),
    "holeDiameterMm": (2.0, 10.0),
    "bandThicknessMm": (1.0, 5.0),
}
REQUIRED = {
    "RESIZE": ("targetMm",),
    "HOLE": ("diameterMm",),
    "KEYRING_LOOP": (),
    "KEYRING_HOLE": (),
}
FIELDS = {
    "RESIZE": {"op", "axis", "targetMm", "keepProportions"},
    "HOLE": {"op", "face", "diameterMm", "depthMm", "through", "offsetMm"},
    "KEYRING_LOOP": {"op", "face", "holeDiameterMm", "bandThicknessMm"},
    # the CPU stage picks the place and the kind (eye pin or through hole): nothing to set
    "KEYRING_HOLE": {"op"},
}
PROMPT_WORDS = (4, 80)


def _number(value):
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _check_generative(generative):
    if generative is None:
        return []
    if not isinstance(generative, dict):
        return [("plan.generative", "객체여야 합니다.")]
    errors = []
    if generative.get("mode") not in ("GENERATE", "SHAPE_EDIT"):
        errors.append(
            ("plan.generative.mode", "GENERATE·SHAPE_EDIT 중 하나여야 합니다.")
        )
    prompt = generative.get("promptEn")
    words = len(prompt.split()) if isinstance(prompt, str) else 0
    if not PROMPT_WORDS[0] <= words <= PROMPT_WORDS[1]:
        errors.append(("plan.generative.promptEn", "영어 4~80단어여야 합니다."))
    openings = generative.get("openings")
    if openings is not None and not (
        isinstance(openings, list)
        and all(isinstance(face, str) and face in OPENINGS for face in openings)
        and len(set(openings)) == len(openings)
    ):
        errors.append(
            (
                "plan.generative.openings",
                "TOP·BOTTOM·SIDE를 겹치지 않게 고른 목록이어야 합니다.",
            )
        )
    return errors


def _check_resize(base, op, errors):
    if op.get("axis") not in ("X", "Y", "Z", "LONGEST"):
        errors.append((f"{base}.axis", "X·Y·Z·LONGEST 중 하나여야 합니다."))
    if not isinstance(op.get("keepProportions", True), bool):
        errors.append((f"{base}.keepProportions", "true·false여야 합니다."))


def _check_face(base, op, errors):
    if not isinstance(op.get("face", "TOP"), str) or op.get("face", "TOP") not in FACES:
        errors.append(
            (f"{base}.face", "TOP·BOTTOM·FRONT·BACK·LEFT·RIGHT 중 하나여야 합니다.")
        )


def _check_hole(base, op, errors):
    through = op.get("through", False)
    if not isinstance(through, bool):
        errors.append((f"{base}.through", "true·false여야 합니다."))
    elif through == ("depthMm" in op):
        errors.append((f"{base}.depthMm", "depthMm와 through 중 하나만 있어야 합니다."))
    offset = op.get("offsetMm", {})
    if (
        not isinstance(offset, dict)
        or set(offset) - {"u", "v"}
        or not all(_number(v) for v in offset.values())
    ):
        errors.append((f"{base}.offsetMm", "{ u, v } 숫자여야 합니다."))


def _check_limits(base, op, kind, errors):
    for name, (low, high) in LIMITS.items():
        if name not in FIELDS[kind]:
            continue
        value = op.get(name)
        if name not in op:
            if name in REQUIRED[kind]:
                errors.append((f"{base}.{name}", "값이 필요합니다."))
        elif not _number(value) or not low <= value <= high:
            errors.append((f"{base}.{name}", f"{low}~{high} 사이여야 합니다."))


def _check_operation(base, op):
    if not isinstance(op, dict) or op.get("op") not in OPS:
        return [
            (f"{base}.op", "RESIZE·HOLE·KEYRING_LOOP·KEYRING_HOLE 중 하나여야 합니다.")
        ]
    kind = op["op"]
    errors = [
        (f"{base}.{name}", "알 수 없는 필드입니다.")
        for name in op
        if name not in FIELDS[kind]
    ]
    # 오류 순서(필드·크기/면·구멍·범위)는 계약 응답 순서라 그대로 둔다
    if kind == "RESIZE":
        _check_resize(base, op, errors)
    elif kind != "KEYRING_HOLE":
        _check_face(base, op, errors)
    if kind == "HOLE":
        _check_hole(base, op, errors)
    _check_limits(base, op, kind, errors)
    return errors


def validate_plan(plan):
    """Field errors as [{"path", "reason"}] (contract PLAN_INVALID / VALIDATION_FAILED)."""
    if not isinstance(plan, dict):
        return [{"path": "plan", "reason": "객체여야 합니다."}]
    errors = _check_generative(plan.get("generative"))
    operations = plan.get("operations", [])
    if not isinstance(operations, list) or len(operations) > MAX_OPERATIONS:
        errors.append(("plan.operations", f"0~{MAX_OPERATIONS}개 목록이어야 합니다."))
    else:
        if plan.get("generative") is None and not operations:
            errors.append(
                ("plan.operations", "생성형 단계가 없으면 연산이 1개 이상 필요합니다.")
            )
        for i, op in enumerate(operations):
            errors += _check_operation(f"plan.operations.{i}", op)
    return [{"path": path, "reason": reason} for path, reason in errors]
