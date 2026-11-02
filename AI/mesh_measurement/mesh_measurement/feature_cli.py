"""Inspect provisional convex-cap feature observations without mutating input."""

import argparse
import json
from pathlib import Path

from .feature_analysis import inspect_feature_file


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, required=True)
    parser.add_argument("--unit", choices=("MM", "INCH"), required=True)
    args = parser.parse_args()
    print(json.dumps(inspect_feature_file(args.file, args.unit), allow_nan=False))


if __name__ == "__main__":
    main()
