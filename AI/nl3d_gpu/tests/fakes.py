"""Stand-ins for the GPU parts: same calls the pipeline makes, no torch, models or Blender."""

from pathlib import Path

from PIL import Image
import trimesh

import _paths  # noqa: F401
from nl3d_gpu.host import ModelHost
from nl3d_gpu.pipeline import WorkerParts


class FakeCuda:
    def __init__(self):
        self.releases = 0
        self.release_error = None  # raised by release() when set

    def synchronize(self):
        pass

    def release(self):
        self.releases += 1
        if self.release_error:
            raise self.release_error

    def generator(self, seed):
        return ("generator", seed)


class OutOfMemoryError(RuntimeError):
    """Named like torch.OutOfMemoryError, which the worker matches by name."""


class FakeModel:
    def __init__(self, device="cuda"):
        self.device = device
        self.error = None  # raised by run() when set
        # raised by a move to the GPU when set, after a partial move
        self.move_error = None

    def cpu(self):
        self.device = "cpu"

    def cuda(self):
        self.to("cuda")

    def to(self, device):
        if device == "cuda" and self.move_error:
            self.device = "partly cuda"
            raise self.move_error
        self.device = device


class FakeResult:
    def __init__(self, image):
        self.images = [image]


class FakeFlux(FakeModel):
    def __init__(self):
        super().__init__()
        self.calls = []

    def __call__(self, **kwargs):
        if self.device != "cuda":
            raise RuntimeError("FLUX is not on the GPU")
        self.calls.append(kwargs)
        return FakeResult(Image.new("RGB", (kwargs["width"], kwargs["height"]), "gray"))


class FakeTrellis(FakeModel):
    def __init__(self):
        super().__init__()
        self.calls = []

    def run(self, image, seed, pipeline_type, **sampler):
        if self.error:
            raise self.error
        self.calls.append(
            {
                "mode": image.mode,
                "seed": seed,
                "pipeline_type": pipeline_type,
                "sampler": sampler,
            }
        )
        return ["trellis-mesh"]


class FakeAlchemy(FakeModel):
    def __init__(self):
        super().__init__()
        self.calls = []

    def run(self, source, image, seed):
        if self.error:
            raise self.error
        self.calls.append(
            {"source": source, "mesh": trimesh.load(source, force="mesh"), "seed": seed}
        )
        return ["alchemy-mesh"]


def fake_host():
    models = {"flux": FakeFlux(), "trellis": FakeTrellis(), "alchemy": FakeAlchemy()}
    host = ModelHost({k: (lambda m=m: m) for k, m in models.items()}, cuda=FakeCuda())
    return host


class FakeCutout:
    def __init__(self):
        self.calls = []

    def __call__(self, source, target):
        self.calls.append((Path(source), Path(target)))
        Image.open(source).convert("RGBA").save(target)
        return {"seconds": 0.0, "opaque_fraction": 0.3}


class FakeRender:
    def __init__(self):
        self.calls = []

    def __call__(self, glb, out_png, view, size, samples, log_path):
        self.calls.append({"glb": Path(glb), "view": view, "size": size})
        Image.new("RGB", (size, size), (128, 128, 128)).save(out_png)


class FakeProbe:
    def begin(self):
        pass

    def end(self):
        return {"peak_gib": 1.0}


def write_baked(mesh, folder, settings):
    (Path(folder) / "baked.glb").write_bytes(b"glTF" + str(mesh).encode())
    return {"bake_stages": {}, "decoder_faces": 1}


def parts(**changes):
    values = {
        "host": fake_host(),
        "cutout": FakeCutout(),
        "render": FakeRender(),
        "bake": write_baked,
        "probe": FakeProbe(),
        **changes,
    }
    return WorkerParts(**values)


def box_stl(path, extents=(40.0, 20.0, 10.0)):
    trimesh.creation.box(extents=extents).export(path)
    return Path(path)
