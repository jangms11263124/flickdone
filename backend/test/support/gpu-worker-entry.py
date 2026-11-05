"""GPU 모델만 대체하는 통합 시험 진입점. 운영 워커에 가짜 모드 옵션을 추가하지 않는다."""

from pathlib import Path
import sys

import trimesh

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "AI" / "nl3d_gpu" / "tests"))
from fakes import parts  # noqa: E402
from nl3d_gpu.settings import GpuSettings  # noqa: E402
import nl3d_gpu.__main__ as batch  # noqa: E402
from nl3d_gpu.worker import main  # noqa: E402


def bake(_mesh, folder, settings):
    # 형태 편집 가짜 모델은 원본을 그대로 돌려준다. 실제 GLB·단위 변환·CPU 처리는 검증한다.
    source = folder / "edit_source.glb"
    if source.is_file():
        mesh = trimesh.load(source, force="mesh")
        mesh.apply_scale(settings.normalised_longest / max(mesh.extents))
    else:
        mesh = trimesh.creation.box(extents=(settings.normalised_longest, 0.5, 0.5))
    mesh.export(folder / "baked.glb")
    return {"bake_stages": {}, "decoder_faces": len(mesh.faces)}


def startup(_directory):
    value = parts(bake=bake, settings=GpuSettings(flux_size=32))
    value.cutout.close = lambda: None
    return value, {}


batch.start_parts = startup
raise SystemExit(main(["--once"]))
