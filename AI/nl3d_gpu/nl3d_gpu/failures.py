"""GPU failure codes as the worker reports them (contract 6.1 `fail`, docs/ai/213-nl3d-contract.md).

`transient` asks NestJS to queue the job again (up to three attempts, a new seed each time);
otherwise the job fails and the customer may submit it again. CUDA_ERROR also means this process
must restart: an error raised outside PyTorch (CuMesh) can leave the CUDA context unusable, and in
bundle 26 run 1 the next job failed in 0.17 s.
"""

import traceback

GPU_FAILURE_CODES = (
    "GENERATION_FAILED",
    "SOURCE_UNREADABLE",
    "OUT_OF_MEMORY",
    "CUDA_ERROR",
)
MESSAGE_LIMIT = 2000


class JobStopped(Exception):
    """취소·점유 상실. 모델 실패로 바꾸거나 서버에 실패 보고하지 않는다."""


class GpuFailure(Exception):
    def __init__(self, code, message, transient=False):
        if code not in GPU_FAILURE_CODES:
            raise ValueError(code)
        super().__init__(message)
        self.code, self.message, self.transient = code, message, transient

    @property
    def restart_worker(self):
        return self.code == "CUDA_ERROR"


def classify(error):
    """Any exception from a job -> GpuFailure. Matched by name so tests need no torch."""
    if isinstance(error, GpuFailure):
        return error
    text = f"{type(error).__name__}: {error}"[:MESSAGE_LIMIT]
    # torch.OutOfMemoryError (and its torch.cuda alias)
    if type(error).__name__ == "OutOfMemoryError":
        return GpuFailure("OUT_OF_MEMORY", text, transient=True)
    if "CUDA error" in text:
        return GpuFailure("CUDA_ERROR", text, transient=True)
    return GpuFailure("GENERATION_FAILED", text)


def failure_record(failure, error=None):
    """job.json form; the traceback stays on the server, the API gets code, message and transient."""
    record = {
        "code": failure.code,
        "message": failure.message,
        "transient": failure.transient,
        "restartWorker": failure.restart_worker,
    }
    if error is not None:
        record["traceback"] = "".join(traceback.format_exception(error))[-6000:]
    return record
