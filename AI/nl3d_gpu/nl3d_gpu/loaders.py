"""Load the three pipelines offline from local folders (server environment orinu_alchemy_c).

Two upstream patches, both applied at import time and neither edits the shared sources:
- Background removal inside TRELLIS.2 and Alchemy3D is replaced by PrecutAlpha: the worker hands
  them an RGBA image already cut out by BiRefNet_HR, so RMBG-2.0 is never loaded.
- TRELLIS.2 reads DINOv3 blocks at `model.layer` (transformers 4.x); transformers 5.19 moved them
  to `model.model.layer`, and every bundle 22 generation failed on it.
Alchemy3D's hub helpers are replaced so a missing local file fails instead of downloading, and
BLENDER_PATH is set from NL3D_GPU_BLENDER before Alchemy3D is imported.
"""

import os
from pathlib import Path
import sys


class PrecutAlpha:
    """Stands in for RMBG-2.0. References are RGBA already, so the pipelines never call this."""

    def __init__(self, **kwargs):
        # 불러올 모델이 없어 받은 설정을 버린다.
        pass

    def to(self, device):
        # 올릴 가중치가 없어 장치 이동은 할 일이 없다.
        pass

    def cuda(self):
        # 올릴 가중치가 없어 GPU 이동은 할 일이 없다.
        pass

    def cpu(self):
        # 올릴 가중치가 없어 CPU 이동은 할 일이 없다.
        pass

    def __call__(self, image):
        raise RuntimeError("배경이 제거된 RGBA 참고 이미지가 필요합니다.")


def dinov3_layers(model):
    """Encoder blocks of a transformers DINOv3ViTModel: `model.layer` in 4.x, `model.model.layer` in 5.x."""
    return model.layer if hasattr(model, "layer") else model.model.layer


def extract_features(self, image):
    """TRELLIS.2 DinoV3FeatureExtractor.extract_features with only the layer lookup changed."""
    import torch.nn.functional as F

    image = image.to(self.model.embeddings.patch_embeddings.weight.dtype)
    hidden_states = self.model.embeddings(image, bool_masked_pos=None)
    position_embeddings = self.model.rope_embeddings(image)
    for layer_module in dinov3_layers(self.model):
        hidden_states = layer_module(
            hidden_states, position_embeddings=position_embeddings
        )
    return F.layer_norm(hidden_states, hidden_states.shape[-1:])


def _source_on_path(folder):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))


def load_flux(paths):
    import torch
    from diffusers import Flux2KleinPipeline

    pipe = Flux2KleinPipeline.from_pretrained(
        str(paths.flux_dir), torch_dtype=torch.bfloat16, local_files_only=True
    )
    return pipe.to("cuda")


def load_trellis(paths):
    _source_on_path(paths.trellis_source)
    import trellis2.modules.image_feature_extractor as features
    import trellis2.pipelines.rembg as rembg

    rembg.PrecutAlpha = PrecutAlpha
    features.DinoV3FeatureExtractor.extract_features = extract_features
    from trellis2.pipelines import Trellis2ImageTo3DPipeline

    return Trellis2ImageTo3DPipeline.from_pretrained(str(paths.trellis_dir))


def load_alchemy(paths):
    # Alchemy3D's dump_pbr asserts BLENDER_PATH on import and runs Blender to read the source GLB
    # (the bundle notebooks exported it; without it the worker stopped while loading).
    os.environ["BLENDER_PATH"] = str(paths.blender)
    _source_on_path(paths.alchemy_source)
    import alchemy3d.pipelines.rembg as rembg
    import alchemy3d.utils.hub as hub

    rembg.PrecutAlpha = PrecutAlpha

    def hub_download(repo_id, filename, **kwargs):
        raise RuntimeError(f"오프라인 실행 중 원격 다운로드 요청: {repo_id}/{filename}")

    def from_pretrained(load_fn, model_name, **kwargs):
        if not Path(model_name).is_dir():
            raise RuntimeError(f"로컬 경로가 아닌 모델 요청: {model_name}")
        return load_fn(model_name, local_files_only=True, **kwargs)

    hub.hub_download = hub_download
    hub.from_pretrained = from_pretrained
    from alchemy3d.pipelines import Alchemy3DPipeline

    return Alchemy3DPipeline.from_pretrained(str(paths.alchemy_dir))


def server_loaders(paths):
    return {
        "flux": lambda: load_flux(paths),
        "trellis": lambda: load_trellis(paths),
        "alchemy": lambda: load_alchemy(paths),
    }
