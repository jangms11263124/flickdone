"""Local measurement CLI. JSON stdout, nonzero exit for invalid input."""

import argparse
import json

from .measurement import MeasurementError, measure_file


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file")
    parser.add_argument("--unit", required=True, choices=("MM", "INCH"))
    args = parser.parse_args()
    try:
        result = measure_file(args.file, args.unit)
    except MeasurementError as exc:
        print(json.dumps({"status": "INVALID", "error": {"code": exc.code}}))
        return 2
    print(json.dumps(result, allow_nan=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
