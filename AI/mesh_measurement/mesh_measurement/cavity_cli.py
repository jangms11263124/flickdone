"""Print a local sealed-cavity inspection without changing the input file."""

import argparse
import json
from pathlib import Path

from .cavity_analysis import inspect_cavity_file


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, required=True)
    parser.add_argument("--unit", choices=("MM", "INCH"), required=True)
    args = parser.parse_args()
    print(json.dumps(inspect_cavity_file(args.file, args.unit), allow_nan=False))


if __name__ == "__main__":
    main()
