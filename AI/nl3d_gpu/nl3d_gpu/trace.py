"""Per-job stage timings (contract stage names), model moves and GPU memory; kept when a job fails."""

import time


class TorchProbe:
    """GPU peak and device use around one stage."""

    def begin(self):
        import torch

        torch.cuda.synchronize()
        torch.cuda.reset_peak_memory_stats()

    def end(self):
        import torch

        torch.cuda.synchronize()
        free, total = torch.cuda.mem_get_info()
        return {
            "peak_gib": round(torch.cuda.max_memory_allocated() / 2**30, 3),
            "device_used_gib": round((total - free) / 2**30, 3),
        }


class Trace:
    def __init__(self, probe=None, on_stage=None):
        """`on_stage(name)` is called as a stage starts (the worker sends it with its heartbeat)."""
        self.probe = TorchProbe() if probe is None else probe
        self.on_stage = on_stage
        self.stages, self.moves = [], []

    def stage(self, name, fn, gpu=True):
        if self.on_stage:
            self.on_stage(name)
        if gpu:
            self.probe.begin()
        clock = time.perf_counter()
        row = {"stage": name}
        self.stages.append(row)
        value = fn()
        if gpu:
            row.update(self.probe.end())
        row["seconds"] = round(time.perf_counter() - clock, 2)
        return value

    def move(self, what, seconds):
        if seconds:
            self.moves.append({"move": what, "seconds": seconds})
