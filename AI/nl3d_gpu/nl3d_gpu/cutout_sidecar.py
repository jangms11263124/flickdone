"""BiRefNet_HR background removal as a long-lived sidecar (REMOVING_BACKGROUND).

Runs in its own Python (transformers 4.57): BiRefNet cannot be imported next to FLUX, TRELLIS.2 and
Alchemy3D (transformers 5.19). The worker starts it once and talks over stdin/stdout, one JSON
object per line:

    python cutout_sidecar.py --model-dir <BiRefNet_HR snapshot> --models ../models.json
    -> {"input": "concept.png", "output": "reference.png"}
    <- {"ok": true, "seconds": 1.4, "opaque_fraction": 0.31, "reserved_gib": 0.43}
    <- {"ok": false, "code": "OUT_OF_MEMORY", "error": "OutOfMemoryError: CUDA out of memory..."}

The first line it prints is {"ready": true, "load_seconds": ...}. Diagnostics go to stderr so
stdout stays JSON. Only the standard library is imported at module level, so the script needs
nothing from this package. Same loading and preprocessing as bundles 13, 22 and 26.
"""

import argparse
import hashlib
import json
from pathlib import Path
import sys
import time
import traceback


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def error_code(error):
    """The failure code for the worker, chosen like failures.classify (this script imports nothing
    from the package): out of memory and CUDA errors keep their kind across the process boundary."""
    text = f"{type(error).__name__}: {error}"
    if type(error).__name__ == "OutOfMemoryError":
        return "OUT_OF_MEMORY"
    if "CUDA error" in text:
        return "CUDA_ERROR"
    return "GENERATION_FAILED"


def check_files(model_dir, spec):
    """The snapshot is the pinned revision: sizes and, where recorded, sha256 match."""
    for name, entry in spec["files"].items():
        path = Path(model_dir) / name
        if (
            not path.is_file()
            or path.stat().st_size != entry["bytes"]
            or ("sha256" in entry and sha256(path) != entry["sha256"])
        ):
            raise RuntimeError("BiRefNet_HR 파일 검증 실패: " + name)


def load(model_dir):
    import torch
    from torchvision import transforms
    from transformers import AutoModelForImageSegmentation

    model = (
        AutoModelForImageSegmentation.from_pretrained(
            str(model_dir),
            trust_remote_code=True,
            local_files_only=True,
            use_safetensors=True,
            dtype=torch.float32,
        )
        .eval()
        .to(device="cuda:0", dtype=torch.float16)
    )
    transform = transforms.Compose(
        [
            transforms.Resize((2048, 2048)),
            transforms.ToTensor(),
            transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
        ]
    )
    return model, transform


def cut(model, transform, source, target):
    import numpy as np
    from PIL import Image
    import torch
    from torchvision import transforms

    image = Image.open(source).convert("RGB")
    clock = time.perf_counter()
    with torch.inference_mode():
        batch = transform(image).unsqueeze(0).to(device="cuda:0", dtype=torch.float16)
        logits = model(batch)[-1]
    alpha = transforms.ToPILImage()(logits.sigmoid()[0].squeeze(0).float().cpu())
    alpha = alpha.resize(image.size, Image.Resampling.BILINEAR)
    opaque = np.asarray(alpha) > 204
    if not opaque.any():
        raise ValueError("전경이 검출되지 않았습니다.")
    cutout = image.convert("RGBA")
    cutout.putalpha(alpha)
    cutout.save(target)
    # The 2048 px pass caches ~6 GiB; give it back so the worker's models have room (bundle 26
    # run 1: this process kept 6.5 GiB and every Alchemy3D edit ran out of memory).
    del logits
    torch.cuda.empty_cache()
    return {
        "seconds": round(time.perf_counter() - clock, 2),
        "opaque_fraction": round(float(opaque.mean()), 4),
        "reserved_gib": round(torch.cuda.memory_reserved() / 2**30, 3),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument(
        "--models", required=True, help="models.json with birefnet_hr files"
    )
    args = parser.parse_args()
    clock = time.perf_counter()
    spec = json.loads(Path(args.models).read_text(encoding="utf-8"))["birefnet_hr"]
    check_files(args.model_dir, spec)
    model, transform = load(args.model_dir)
    import torch

    ready = {
        "ready": True,
        "load_seconds": round(time.perf_counter() - clock, 2),
        "reserved_gib": round(torch.cuda.memory_reserved() / 2**30, 3),
        "revision": spec["revision"],
    }
    print(json.dumps(ready), flush=True)
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
            reply = {
                "ok": True,
                **cut(model, transform, request["input"], request["output"]),
            }
        except Exception as error:  # one bad image must not stop the sidecar
            traceback.print_exc(file=sys.stderr)
            torch.cuda.empty_cache()
            reply = {
                "ok": False,
                "code": error_code(error),
                "error": f"{type(error).__name__}: {error}",
            }
        print(json.dumps(reply, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
