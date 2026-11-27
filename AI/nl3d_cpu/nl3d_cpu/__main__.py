"""Run one CPU stage locally: python -m nl3d_cpu --source X --kind GPU_BAKED --plan plan.json --out DIR

Writes DIR/result.stl, DIR/preview.glb and DIR/stage.json; exit code 0 on a result, 2 on a
contract failure. For demos and GPU-worker integration checks before the queue adapter exists.
"""

import argparse
import json
from pathlib import Path
import sys

from .printable import PrintableSettings
from .stage import CLEANUP_LONGEST_MM, SOURCE_KINDS, StageRequest, run_stage

WALL_RULES = ("CURRENT", "FINAL", "CELL_FLOOR")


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
    parser.add_argument(
        "--cleanup-longest-mm",
        type=float,
        default=CLEANUP_LONGEST_MM,
        help="새로 만들기를 이 크기에서 정리하고 키움. 0이면 목표 크기에서 정리(0.4.x 방식)",
    )
    parser.add_argument(
        "--wall-rule",
        default="CURRENT",
        choices=WALL_RULES,
        help="작게 정리한 뒤 키울 때 벽 목표(73번 후보 A=CURRENT, B·C=FINAL, D=CELL_FLOOR)",
    )
    parser.add_argument("--final-wall-mm", type=float, default=1.0)
    parser.add_argument("--wall-floor-cells", type=float, default=4.0)
    parser.add_argument(
        "--failing-full-ball",
        action="store_true",
        help="추가 회차 기준보다 얇은 점은 CURRENT 크기의 공으로 보강(73번 D')",
    )
    args = parser.parse_args(argv)
    request = StageRequest(
        source_path=args.source,
        source_kind=args.kind,
        plan=json.loads(args.plan.read_text(encoding="utf-8")),
        unit=args.unit,
        mm_per_unit=args.mm_per_unit,
        max_dimension_mm=args.max_dimension_mm,
        min_wall_mm=args.min_wall_mm,
        cleanup_longest_mm=args.cleanup_longest_mm or None,
        printable=PrintableSettings(
            wall_rule=args.wall_rule,
            final_wall_mm=args.final_wall_mm,
            wall_floor_cells=args.wall_floor_cells,
            failing_full_ball=args.failing_full_ball,
        ),
    )
    outcome = run_stage(request, args.out)
    text = json.dumps(outcome, ensure_ascii=False, indent=2)
    (args.out / "stage.json").write_text(text, encoding="utf-8")
    print(text)
    return 0 if "result" in outcome else 2


if __name__ == "__main__":
    sys.exit(main())
