"""DB 스냅샷을 CPU 입력으로 바꾸고 산출물의 경로·해시를 검증한다."""

from dataclasses import dataclass
import hashlib
import math
from uuid import UUID

from analysis_worker.models import WorkerError
from analysis_worker.results import artifact_path
from nl3d_cpu import STAGE_VERSION


class ContractFailure(Exception):
    def __init__(self, failure):
        self.failure = failure


def unreadable():
    return ContractFailure(
        {
            "code": "SOURCE_UNREADABLE",
            "message": "원본 파일이나 형태 편집 배율을 확인할 수 없어요.",
            "retryable": False,
            "details": {},
        }
    )


def number(value, *, positive=True):
    try:
        return (
            type(value) in {int, float}
            and math.isfinite(value)
            and (value > 0 if positive else value >= 0)
        )
    except OverflowError:
        return False


@dataclass(frozen=True)
class ExecutionRequest:
    unit: str
    settings: dict
    analyzer_version: str = STAGE_VERSION


def policy_rules(snapshot):
    if snapshot is None:
        return {}  # 활성 정책이 없는 개발 환경만 CPU 모듈의 문서화된 기본값 사용
    try:
        settings = snapshot["settings"]
        rules = dict(settings["DFM"])
        if set(rules) != {
            "min_wall_fail_mm",
            "min_feature_warn_mm",
            "overhang_warn_ratio",
        }:
            raise ValueError()
        if (
            not all(
                number(v, positive=k != "overhang_warn_ratio") for k, v in rules.items()
            )
            or rules["overhang_warn_ratio"] > 1
        ):
            raise ValueError()
        code = settings["PRICING"]["default_machine_code"]
        machine = next(
            m for m in snapshot["machineProfiles"] if m["code"] == code and m["active"]
        )
        build = tuple(machine[k] for k in ("buildXMm", "buildYMm", "buildZMm"))
        if not all(number(v) for v in build):
            raise ValueError()
        return {**rules, "build_volume_mm": build}
    except (KeyError, TypeError, ValueError, StopIteration) as exc:
        raise WorkerError("CPU_POLICY_INVALID") from exc


def prepare(repository, claim):
    row = claim.row
    options = {
        "plan": row["plan"],
        "minWallMm": row["output"].get("minWallMm", 0.6),
        "rules": policy_rules(repository.policy()),
    }
    if not number(options["minWallMm"]):
        raise WorkerError("CPU_OUTPUT_INVALID")
    if row["kind"] == "PRECISE_EDIT" and row.get("source_job_id"):
        return job_source(repository, claim, options)
    if row["kind"] == "PRECISE_EDIT":
        return upload_source(repository, claim, options)
    return gpu_source(repository, claim, options)


def upload_source(repository, claim, options):
    """고객이 올린 파일을 정밀 편집한다."""
    source = repository.source(claim)
    if (
        source is None
        or source["format"] not in {"STL", "OBJ"}
        or source["unit"] not in {"MM", "INCH"}
        or not source["storage_key"]
    ):
        raise unreadable()
    options["sourceKind"] = "UPLOAD"
    return (
        source["storage_key"],
        source["size_bytes"],
        source["format"].lower(),
        ExecutionRequest(source["unit"], options),
        source["sha256"],
    )


def gpu_source(repository, claim, options):
    """GPU가 만든 이번 작업의 baked.glb를 정리한다(생성·형태 편집)."""
    row = claim.row
    gpu = row.get("gpu_output") or {}
    try:
        attempt = str(UUID(gpu["attemptId"]))
        baked = gpu["files"]["baked.glb"]
        key = f"model-jobs/{row['public_id']}/{attempt}/baked.glb"
        if baked["key"] != key:
            raise ValueError()
        options["sourceKind"] = "GPU_BAKED"
        if row["kind"] == "SHAPE_EDIT":
            if not number(gpu.get("mmPerUnit")):
                raise ValueError()
            options["mmPerUnit"] = gpu["mmPerUnit"]
            openings = repository.generated_openings(claim)
            if openings is not None:
                options["sourceOpenings"] = openings
        else:
            options["maxDimensionMm"] = row["output"].get("maxDimensionMm")
        return key, baked["sizeBytes"], "glb", ExecutionRequest("MM", options), None
    except (ValueError, TypeError, KeyError, AttributeError) as exc:
        raise unreadable() from exc


def job_source(repository, claim, options):
    """원본이 다 만든 작업이면 그 작업의 result.stl(mm, 수밀)을 업로드 파일처럼 정밀 편집한다(178, 계약 8.2).

    키는 그 작업의 시도별 키 규칙과 맞아야 하고, 저장된 sha256으로 내려받은 내용을 확인한다.
    """
    source = repository.source_job(claim)
    try:
        print_file = next(
            f for f in source["result"]["files"] if f.get("role") == "PRINT"
        )
        key, size, digest = (
            print_file["key"],
            print_file["sizeBytes"],
            print_file["sha256"],
        )
        prefix = f"model-jobs/{source['public_id']}/"
        if (
            not isinstance(key, str)
            or not key.startswith(prefix)
            or not key.endswith("/result.stl")
            or not isinstance(size, int)
            or size <= 0
            or not isinstance(digest, str)
            or len(digest) != 64
        ):
            raise ValueError()
    except (TypeError, KeyError, ValueError, StopIteration) as exc:
        raise unreadable() from exc
    options["sourceKind"] = "UPLOAD"
    return key, size, "stl", ExecutionRequest("MM", options), digest


def sanitized_failure(failure):
    # 모듈이 만든 계약 오류만 고객에게 노출. 예외 문자열·로컬 경로는 저장하지 않는다.
    messages = {
        "SOURCE_UNREADABLE": "입력 파일을 읽지 못했어요.",
        "PLAN_INVALID": "편집 계획을 확인해 주세요.",
        "OPERATION_FAILED": "요청한 정밀 편집을 적용하지 못했어요.",
        "NOT_REPAIRABLE": "출력 가능한 모델로 정리하지 못했어요.",
        "OUTPUT_TOO_LARGE": "결과 파일의 허용 크기를 넘었어요.",
        "OUT_OF_BUILD_VOLUME": "결과가 장비의 허용 크기를 넘었어요.",
    }
    if not isinstance(failure, dict) or failure.get("code") not in messages:
        raise WorkerError("INVALID_CPU_RESULT")
    code, details = failure["code"], {}
    raw = failure.get("details") or {}
    if code == "PLAN_INVALID":
        fields = raw.get("fields", [])
        if not isinstance(fields, list) or len(fields) > 100:
            raise WorkerError("INVALID_CPU_RESULT")
        details["fields"] = [
            {
                "path": str(f.get("path", "plan"))[:128],
                "reason": str(f.get("reason", "계획 조건을 확인해 주세요."))[:256],
            }
            for f in fields
            if isinstance(f, dict)
        ]
    if code == "OPERATION_FAILED":
        index = raw.get("operationIndex")
        if type(index) is int and 0 <= index < 5:
            details["operationIndex"] = index
    return {
        "code": code,
        "message": messages[code],
        "retryable": failure.get("retryable") is True,
        "details": details,
    }


ARTIFACTS = {
    "result.stl": ("PRINT", "model/stl"),
    "preview.glb": ("PREVIEW", "model/gltf-binary"),
}


def upload_result(bundle, directory, storage, claim, checkpoint):
    if not isinstance(bundle, dict) or set(bundle) != {"result"}:
        raise WorkerError("INVALID_CPU_RESULT")
    result = bundle["result"]
    if not isinstance(result, dict) or result.get("stageVersion") != STAGE_VERSION:
        raise WorkerError("INVALID_CPU_RESULT")
    files = result.get("files", [])
    if len(files) != 2 or {f.get("name") for f in files} != set(ARTIFACTS):
        raise WorkerError("INVALID_CPU_RESULT")
    uploaded = []
    for entry in files:
        role, content_type = ARTIFACTS[entry["name"]]
        path = artifact_path(directory, entry.get("path"))
        if (
            path is None
            or path.name != entry["name"]
            or entry.get("role") != role
            or entry.get("contentType") != content_type
        ):
            raise WorkerError("INVALID_CPU_RESULT")
        size = path.stat().st_size
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        if entry.get("sizeBytes") != size or entry.get("sha256") != digest:
            raise WorkerError("INVALID_CPU_RESULT")
        key = f"model-jobs/{claim.row['public_id']}/{claim.attempt_id}/{entry['name']}"
        storage.upload(key, path, checkpoint, content_type=content_type)
        uploaded.append(
            {
                "name": entry["name"],
                "role": role,
                "contentType": content_type,
                "key": key,
                "sizeBytes": size,
                "sha256": digest,
            }
        )
    return {**result, "files": uploaded}
