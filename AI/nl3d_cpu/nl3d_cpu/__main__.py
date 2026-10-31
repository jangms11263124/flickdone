"""Run one CPU stage locally: python -m nl3d_cpu --source X --kind GPU_BAKED --plan plan.json --out DIR

Writes DIR/result.stl, DIR/preview.glb and DIR/stage.json; exit code 0 on a result, 2 on a
contract failure. For demos and GPU-worker integration checks before the queue adapter exists.
"""

import argparse
import json
from pathlib import Path
import sys

from .stage import SOURCE_KINDS, StageRequest, run_stage


def main(argv=None):
    parser = argparse.ArgumentParser(prog="nl3d_cpu")
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--kind", required=True, choices=SOURCE_KINDS)
    parser.add_argument(
        "--plan", required=True, type=Path, help="JSON file with the plan"
    )
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--unit", default="MM", choices=("MM", "INCH"))
    parser.add_argument("--mm-per-unit", type=float)
    parser.add_argument("--max-dimension-mm", type=float)
    parser.add_argument("--min-wall-mm", type=float, default=0.6)
    args = parser.parse_args(argv)
    request = StageRequest(
        source_path=args.source,
        source_kind=args.kind,
        plan=json.loads(args.plan.read_text(encoding="utf-8")),
        unit=args.unit,
        mm_per_unit=args.mm_per_unit,
        max_dimension_mm=args.max_dimension_mm,
        min_wall_mm=args.min_wall_mm,
    )
    outcome = run_stage(request, args.out)
    text = json.dumps(outcome, ensure_ascii=False, indent=2)
    (args.out / "stage.json").write_text(text, encoding="utf-8")
    print(text)
    return 0 if "result" in outcome else 2


if __name__ == "__main__":
    sys.exit(main())
