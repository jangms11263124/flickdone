"""Plan C model placement for one L40S (44.4 GiB), bundle 23 E3 and bundle 26.

FLUX.2-klein is used by every job and starts each one on the GPU. TRELLIS.2 (generation)
and Alchemy3D (shape edit) do not fit next to it together (43.5 GiB failed), so one of them is on
the GPU and the other waits in host RAM; a job of the other kind swaps them (12-26 s in bundle 26).
All three load once when the worker starts (about 145 s). Both job kinds park FLUX in RAM for
their 3D and bake stages (`flux_to("cpu")`, settings.park_flux_for): the bake needs the room
(bundle 41) and FLUX comes back at the start of the next job.
"""

import contextlib
import gc
from pathlib import Path
import time

SWAPPED = ("trellis", "alchemy")
# claim's `loaded` value (contract 6.1) for the 3D model on the GPU
LOADED_NAMES = {"trellis": "TRELLIS", "alchemy": "ALCHEMY"}


class TorchCuda:
    def synchronize(self):
        import torch

        torch.cuda.synchronize()

    def release(self):
        import torch

        gc.collect()
        torch.cuda.empty_cache()

    def generator(self, seed):
        import torch

        return torch.Generator("cuda").manual_seed(seed)


def host_memory_gib():
    meminfo = Path("/proc/meminfo")
    if not meminfo.is_file():
        return {}
    info = {}
    for line in meminfo.read_text().splitlines():
        key, value = line.split(":", 1)
        if key in ("MemTotal", "MemAvailable"):
            info[key] = round(int(value.split()[0]) / 2**20, 2)
    return info


def gpu_state():
    import torch

    free, total = torch.cuda.mem_get_info()
    return {
        "allocated_gib": round(torch.cuda.memory_allocated() / 2**30, 3),
        "free_gib": round(free / 2**30, 3),
        "total_gib": round(total / 2**30, 3),
        "host": host_memory_gib(),
    }


class ModelHost:
    """Keeps the three models loaded and makes sure the one a stage needs is on the GPU.

    `loaders` maps flux, trellis and alchemy to functions that return a loaded pipeline; FLUX is
    returned on the GPU, the other two may come back anywhere and are parked in RAM here.
    """

    def __init__(self, loaders, cuda=None):
        self.cuda = TorchCuda() if cuda is None else cuda
        self.loads = {}
        self.flux = self._timed("flux", loaders["flux"])
        self.flux_device = "cuda"
        self.models = {name: self._timed(name, loaders[name]) for name in SWAPPED}
        for model in self.models.values():
            # Alchemy3D puts its DINOv3 on the GPU while loading; park both until needed.
            model.cpu()
        self.cuda.release()
        self.active = None

    def _timed(self, name, load):
        clock = time.perf_counter()
        model = load()
        self.loads[f"{name}_seconds"] = round(time.perf_counter() - clock, 2)
        return model

    @property
    def loaded(self):
        """What to send as claim's `loaded`, so NestJS prefers jobs that need no swap."""
        return LOADED_NAMES.get(self.active)

    def _park(self, move_to_cpu):
        """After a failed move: get a half-moved model off the GPU. Best effort: the move's own
        error is the one reported (a broken CUDA context fails here too and restarts the worker)."""
        with contextlib.suppress(Exception):
            move_to_cpu()
            self.cuda.release()

    def use(self, name):
        """Put `name` (trellis or alchemy) on the GPU. Returns the swap seconds (0 if already there).

        `active` is cleared for the whole swap and set only once the model is on the GPU: after a
        failed swap (out of memory) nothing is marked active, so the next use() moves its model
        back instead of trusting a placement that no longer exists (MR !151 review).
        """
        if name not in SWAPPED:
            raise ValueError(name)
        if self.active == name:
            return 0.0
        self.cuda.synchronize()
        clock = time.perf_counter()
        previous, self.active = self.active, None
        try:
            if previous:
                self.models[previous].cpu()
                self.cuda.release()
            self.models[name].cuda()
            self.cuda.synchronize()
        except Exception:
            self._park(self.models[name].cpu)
            raise
        self.active = name
        return round(time.perf_counter() - clock, 2)

    def flux_to(self, device):
        """Move FLUX to "cuda" or "cpu". Returns seconds (0 if already there).

        Like use(): while moving, and after a failed move, FLUX's place is unknown (None), so the
        next call moves it again.
        """
        if self.flux_device == device:
            return 0.0
        self.cuda.synchronize()
        clock = time.perf_counter()
        self.flux_device = None
        try:
            self.flux.to(device)
            if device == "cpu":
                self.cuda.release()
            self.cuda.synchronize()
        except Exception:
            if device == "cuda":
                self._park(lambda: self.flux.to("cpu"))
            raise
        self.flux_device = device
        return round(time.perf_counter() - clock, 2)

    def model(self, name):
        if self.active != name:
            raise RuntimeError(f"{name}이(가) GPU에 없습니다. use()를 먼저 부르세요.")
        return self.models[name]

    def generator(self, seed):
        return self.cuda.generator(seed)
