"""One GPU job, the steps the worker (S15P31D110-173) runs after claiming a model_job.

    GENERATE:   GENERATING_IMAGE (FLUX text-to-image) -> REMOVING_BACKGROUND (BiRefNet sidecar)
                -> BUILDING_3D (TRELLIS.2) -> BAKING
    SHAPE_EDIT: RENDERING_SOURCE (source -> +Y-up GLB, Blender view) -> EDITING_IMAGE (FLUX edit)
                -> REMOVING_BACKGROUND -> EDITING_3D (Alchemy3D) -> BAKING

Downloading the source and uploading the outputs are the worker's (DOWNLOADING_SOURCE,
UPLOADING_RESULT). Outputs, named as in contract 6.1: concept.png and baked.glb in `workdir`;
the cut-out reference, the edit source GLB and its view stay there too for diagnosis but are not
uploaded. The source file is only read. A generated model is not a printability verdict: the CPU
stage (AI/nl3d_cpu) makes it printable and judges DFM.
"""

from dataclasses import dataclass
from pathlib import Path
import time

from . import GPU_STAGE_VERSION
from .failures import GpuFailure, JobStopped, classify, failure_record
from .settings import EDIT_KEEP_SUFFIX, IMAGE_STYLE_SUFFIX, GpuSettings
from .source import prepare_edit_source
from .trace import Trace

GPU_KINDS = ("GENERATE", "SHAPE_EDIT")
OUTPUT_FILES = ("baked.glb", "concept.png")


@dataclass(frozen=True)
class GpuJob:
    job_id: str
    kind: str
    prompt_en: str
    seed: int  # NestJS picks a new one per claim
    # SHAPE_EDIT: the downloaded STL·OBJ, in mm unless source_unit says INCH
    source_path: Path | None = None
    source_unit: str = "MM"

    def __post_init__(self):
        if self.kind not in GPU_KINDS:
            raise ValueError(f"GPU 작업 종류가 아닙니다: {self.kind}")
        if not self.prompt_en.strip():
            raise ValueError("영어 문장이 비었습니다.")
        if (self.kind == "SHAPE_EDIT") != (self.source_path is not None):
            raise ValueError("형태 편집에만 원본 파일이 있습니다.")


@dataclass
class WorkerParts:
    """What a job uses from the running worker: models, the cutout sidecar, Blender and the bake."""

    host: object  # host.ModelHost
    cutout: object  # cutout.Cutout
    render: object  # render.BlenderRenderer
    bake: object  # bake.bake
    settings: GpuSettings = GpuSettings()
    probe: object = None  # trace.TorchProbe unless given


def _image(path, mode=None):
    """Read an image fully and close the file (the job folder is cleaned up or reused later)."""
    from PIL import Image

    with Image.open(path) as image:
        image.load()
        return image.convert(mode) if mode else image.copy()


def _steps(job, workdir, parts, trace):
    host, settings = parts.host, parts.settings
    size, steps = settings.flux_size, settings.flux_steps
    concept, reference = workdir / "concept.png", workdir / "reference.png"
    result = {}
    if job.kind == "SHAPE_EDIT":
        source_glb, view_png = workdir / "edit_source.glb", workdir / "source_view.png"

        def render_source():
            info = prepare_edit_source(
                job.source_path,
                source_glb,
                settings.normalised_longest,
                job.source_unit,
            )
            parts.render(
                source_glb,
                view_png,
                settings.edit_view,
                size,
                settings.edit_render_samples,
                workdir / "blender.log",
            )
            return info

        result["source"] = trace.stage("RENDERING_SOURCE", render_source, gpu=False)
    trace.move("flux -> gpu", host.flux_to("cuda"))
    if job.kind == "GENERATE":
        image = trace.stage(
            "GENERATING_IMAGE",
            lambda: host.flux(
                prompt=job.prompt_en + IMAGE_STYLE_SUFFIX,
                height=size,
                width=size,
                guidance_scale=1.0,
                num_inference_steps=steps,
                generator=host.generator(job.seed),
            ).images[0],
        )
    else:
        image = trace.stage(
            "EDITING_IMAGE",
            lambda: host.flux(
                prompt=job.prompt_en + EDIT_KEEP_SUFFIX,
                image=[_image(view_png, "RGB")],
                height=size,
                width=size,
                guidance_scale=1.0,
                num_inference_steps=steps,
                generator=host.generator(job.seed),
            ).images[0],
        )
    image.save(concept)
    result["cutout"] = trace.stage(
        "REMOVING_BACKGROUND", lambda: parts.cutout(concept, reference)
    )
    if (
        job.kind in settings.park_flux_for
    ):  # before the swap, so the 3D model has FLUX's room
        trace.move("flux -> cpu", host.flux_to("cpu"))
    if job.kind == "GENERATE":
        trace.move("swap -> trellis", host.use("trellis"))
        mesh = trace.stage(
            "BUILDING_3D",
            lambda: host.model("trellis").run(
                _image(reference),
                seed=job.seed,
                pipeline_type=settings.gen_pipeline_type,
            )[0],
        )
    else:
        trace.move("swap -> alchemy", host.use("alchemy"))
        mesh = trace.stage(
            "EDITING_3D",
            lambda: host.model("alchemy").run(
                source=str(source_glb), image=str(reference), seed=job.seed
            )[0],
        )
    host.cuda.release()  # sampler intermediates; CuMesh allocates outside PyTorch's cache
    result["bake"] = trace.stage("BAKING", lambda: parts.bake(mesh, workdir, settings))
    missing = [
        n
        for n in OUTPUT_FILES
        if not (workdir / n).is_file() or not (workdir / n).stat().st_size
    ]
    if missing:
        raise GpuFailure(
            "GENERATION_FAILED",
            "결과 파일이 만들어지지 않았습니다: " + ", ".join(missing),
        )
    gpu_output = {"seed": job.seed, "files": list(OUTPUT_FILES)}
    if job.kind == "SHAPE_EDIT":
        gpu_output["mmPerUnit"] = result["source"]["mmPerUnit"]
    result["gpuOutput"] = gpu_output
    return result


def run_job(job, workdir, parts, on_stage=None):
    """Run one job into `workdir`. Never raises for a job failure: the record says what happened.

    취소·점유 상실을 뜻하는 JobStopped만 호출자에게 다시 던진다.

    Returns {"status": SUCCEEDED|FAILED, "gpuOutput" | "failure", "stages", "moves",
    "restartWorker", ...}. `restartWorker` true means the caller must exit and be started again
    (CUDA context), whether the job itself failed with CUDA_ERROR or only the clean-up after it did.
    """
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    trace = Trace(parts.probe, on_stage)
    clock = time.perf_counter()
    record = {
        "jobId": job.job_id,
        "kind": job.kind,
        "seed": job.seed,
        "gpuStageVersion": GPU_STAGE_VERSION,
        "loadedBefore": parts.host.loaded,
    }
    restart = False
    try:
        record.update(status="SUCCEEDED", **_steps(job, workdir, parts, trace))
    except JobStopped:
        # 단계 시작 콜백의 취소를 일반 모델 실패로 덮지 않는다.
        try:
            parts.host.cuda.release()
        except Exception:
            pass
        raise
    except Exception as error:
        failure = classify(error)
        record.update(status="FAILED", failure=failure_record(failure, error))
        restart = failure.restart_worker
    if not restart:
        # After a CUDA error the context may be unusable, so no further CUDA call is made; and a
        # clean-up that fails must not replace the job's own record (MR !151 review).
        try:
            parts.host.cuda.release()
        except Exception as error:
            cleanup = classify(error)
            record["cleanupFailure"] = failure_record(cleanup, error)
            restart = cleanup.restart_worker
    record.update(
        stages=trace.stages,
        moves=trace.moves,
        totalSeconds=round(time.perf_counter() - clock, 2),
        loadedAfter=parts.host.loaded,
        restartWorker=restart,
    )
    return record
