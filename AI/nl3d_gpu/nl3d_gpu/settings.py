"""Generation settings (bundles 22-26) and the server paths the worker reads from the environment.

The settings are the values bundle 26 ran with on the L40S (runs 2 and 3, 12/12 jobs). Paths are
not in the code: every server keeps its models, sources and Blender somewhere else.
"""

from dataclasses import dataclass, fields
import os
from pathlib import Path

# FLUX draws one object the 3D models can read: bundle 22 fixed this suffix after cluttered scenes.
IMAGE_STYLE_SUFFIX = (
    " A single object, whole and fully visible, centered, three-quarter front view, on a plain"
    " uniform mid-gray background, soft even studio lighting, no ground shadow, no other objects,"
    " no text."
)
EDIT_KEEP_SUFFIX = (
    " Keep the camera view, lighting, background and every other part unchanged."
)
# REDRAW route (bundle 51): the picture is redrawn and TRELLIS.2 builds a new model from it, so
# the picture may change everything the request asks for, errors of the first model included.
REDRAW_KEEP_SUFFIX = " Keep the camera view, lighting and background unchanged."
# How a SHAPE_EDIT builds its 3D: ALCHEMY edits the source model (Alchemy3D keeps its structure,
# errors included); REDRAW builds a new model from the edited picture (TRELLIS.2, no source 3D).
EDIT_ROUTES = ("ALCHEMY", "REDRAW")

# 11/16 (nl3d_edit_broken): an added part seen from one view came out as a flat plate ("fins").
# Added after EDIT_KEEP_SUFFIX when GpuSettings.edit_solid_hint is on (bundle 50 compares).
EDIT_SOLID_HINT = (
    " Any added or changed part is a solid, rounded three-dimensional form with real thickness,"
    " not a flat plate."
)

# Where the edit source is drawn from for FLUX, [azimuth, elevation] (blender_render.py: azimuth 0
# looks at the glTF front +Z). The interpretation names the side being edited (editSide); the
# edit must be visible in the picture FLUX changes: a tail on the trunk was drawn on the hood
# from the front view (11/16). Bundle 50: from the back view 9 of 9 tails landed at the rear
# (front view 0 of 3). The front view already shows the top and the left side; a 60-degree top
# view drew the car differently and one head came out floating above the roof, and a side view
# was not tested, so SIDE and TOP keep the default view.
EDIT_SIDES = ("FRONT", "BACK", "SIDE", "TOP")
EDIT_VIEWS = {
    "FRONT": (30, 20),
    "BACK": (210, 20),
    "SIDE": (30, 20),
    "TOP": (30, 20),
}

# Set before torch loads (bundles 19-26): TRELLIS.2 and Alchemy3D pick their attention and sparse
# convolution backends from these, and expandable segments keep the model swaps from fragmenting.
RUNTIME_ENV = {
    "ATTN_BACKEND": "flash_attn",
    "SPARSE_ATTN_BACKEND": "flash_attn",
    "SPARSE_CONV_BACKEND": "flex_gemm",
    "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
    "HF_HUB_OFFLINE": "1",
    "TRANSFORMERS_OFFLINE": "1",
    "HF_HUB_DISABLE_TELEMETRY": "1",
}


@dataclass(frozen=True)
class GpuSettings:
    flux_size: int = 1024
    flux_steps: int = 4
    gen_pipeline_type: str = "1024_cascade"
    # TRELLIS.2 guidance for the sparse structure and shape samplers (GENERATE and REDRAW).
    # Bundle 53: the loaded default is 7.5; 11.25 (x1.5) rebuilt a cat that came out as a blob from
    # a front picture and made a lopsided airplane symmetric, with no extra time. Twice the steps
    # and the 1536 cascade were slower and fixed nothing. None keeps TRELLIS.2's own value.
    trellis_guidance: float | None = 11.25
    # bake setting v3 (bundle 22): 81 s -> 14 s median, shape within 0.02 mm of 1M faces
    decimation_target: int = 300_000
    texture_size: int = 2048
    # Decoder meshes over this many faces are remeshed on a coarser grid (bake.remesh_side), which
    # cuts the remesh's own memory before CuMesh simplifies. It is a decoder-face threshold, not a
    # bound on the remeshed faces: bundle 44 remeshed 25.0M-37.7M faces on grids 800-896.
    # Bundle 43 (FLUX parked): 25.7M faces baked, 29.1M and 32.3M ran out of memory in that
    # simplify. 20M is a margin below the largest success, not a measured limit.
    # Bundle 44 (same meshes): both baked with 11 GiB or more free, shape within about 0.1 mm.
    bake_face_cap: int = 20_000_000
    fill: str = "nearest"
    # [azimuth, elevation] the edit source is drawn from for FLUX when the job names no side
    edit_view: tuple = (30, 20)
    edit_render_samples: int = 32
    # Alchemy3D scales the source so its longest side is this; mmPerUnit = source longest mm / this.
    # Bundle 50 shrank the source to 0.8 to leave room for added parts: Alchemy3D filled the grid
    # again (output longest side 1.0 in 16 of 18 jobs), so the result came out 25% too large.
    normalised_longest: float = 0.99999
    # Bundle 50: with this sentence 3 of 3 tails came out smooth (without it 2 of 6 were a fur
    # noise cloud) and no added head was a flat plate (1 of 3 without it).
    edit_solid_hint: bool = True
    # FLUX waits in RAM during the 3D and bake stages. SHAPE_EDIT since bundle 26 run 1 ran out
    # of memory; GENERATE since bundle 41: with FLUX and TRELLIS.2 both on the GPU only 13.2-13.9
    # GiB were left for the bake, and 8 of 20 jobs ran out of memory (decoder meshes over about
    # 13M faces). It costs one move to RAM and one back per job (bundle 42 measures it).
    park_flux_for: tuple = ("SHAPE_EDIT", "GENERATE")
    # raw decoder mesh: about 7M faces and 30 s to write; diagnosis only
    export_raw: bool = False


class MissingPaths(RuntimeError):
    pass


class GpuNotChosen(RuntimeError):
    pass


def chosen_gpus(env=None):
    """The worker shares the L40S server, so it only runs on the GPUs CUDA_VISIBLE_DEVICES names.

    Without it torch and Blender see every GPU, including the ones other people's notebooks use.
    """
    env = os.environ if env is None else env
    value = env.get("CUDA_VISIBLE_DEVICES", "").strip()
    if not value:
        raise GpuNotChosen(
            "CUDA_VISIBLE_DEVICES를 정해 주세요(예: 1). 정하지 않으면 다른 사람이 쓰는 GPU까지 보입니다."
        )
    return value


@dataclass(frozen=True)
class GpuPaths:
    """Where the models and tools are on this server. Each field is read from NL3D_GPU_<NAME>."""

    flux_dir: Path  # FLUX.2-klein-4B snapshot (model_index.json)
    trellis_dir: Path  # TRELLIS.2-4B pipeline folder with local DINOv3
    trellis_source: Path  # TRELLIS.2 source checkout (trellis2 package)
    alchemy_dir: Path  # Alchemy3D weights (pipeline.json)
    alchemy_source: Path  # Alchemy3D source checkout (alchemy3d package)
    birefnet_dir: Path  # BiRefNet_HR snapshot (config.json)
    # Python that has BiRefNet's transformers 4.x (a separate environment)
    cutout_python: Path
    blender: Path  # Blender 4.3 executable

    @classmethod
    def from_env(cls, env=None):
        env = os.environ if env is None else env
        names = {f.name: "NL3D_GPU_" + f.name.upper() for f in fields(cls)}
        missing = [key for key in names.values() if not env.get(key)]
        if missing:
            raise MissingPaths("환경 변수가 없습니다: " + ", ".join(missing))
        return cls(**{name: Path(env[key]).expanduser() for name, key in names.items()})

    def check(self):
        """Every path exists; raises with all the missing ones at once."""
        missing = [
            f"{f.name}: {getattr(self, f.name)}"
            for f in fields(self)
            if not getattr(self, f.name).exists()
        ]
        if missing:
            raise MissingPaths("경로가 없습니다:\n" + "\n".join(missing))
        return self
