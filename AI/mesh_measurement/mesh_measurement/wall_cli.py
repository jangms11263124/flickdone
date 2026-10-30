"""Explicit-unit 108 CLI; JSON failures and no material-policy decisions."""

import argparse
import json
from pathlib import Path

from .measurement import MeasurementError
from .wall_analysis import inspect_wall_file
from .wall_settings import WallSettings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--unit", required=True, choices=("MM", "INCH"))
    parser.add_argument("--output", type=Path)
    parser.add_argument("--samples", type=int, default=4096)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()
    try:
        settings = WallSettings(sample_count=args.samples, seed=args.seed)
    except ValueError as exc:
        parser.error(str(exc))
    try:
        result = inspect_wall_file(args.path, args.unit, args.output, settings)
    except MeasurementError as exc:
        print(json.dumps({"error": {"code": exc.code}}))
        return 2
    print(json.dumps(result, allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
