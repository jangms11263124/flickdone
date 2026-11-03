"""Local 107 CLI. Output artifact is new-only, distinct from the source file."""

import argparse
import json

from .inspection import inspect_file
from .inspection_settings import InspectionSettings
from .measurement import MeasurementError


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file")
    parser.add_argument("--unit", required=True, choices=("MM", "INCH"))
    parser.add_argument(
        "--output", help="New .obj or .stl path, required for INCH or successful repair"
    )
    parser.add_argument("--no-repair", action="store_true")
    args = parser.parse_args()
    try:
        result = inspect_file(
            args.file,
            args.unit,
            args.output,
            InspectionSettings(repair=not args.no_repair),
        )
    except MeasurementError as exc:
        print(json.dumps({"status": "INVALID", "error": {"code": exc.code}}))
        return 2
    print(json.dumps(result, allow_nan=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
