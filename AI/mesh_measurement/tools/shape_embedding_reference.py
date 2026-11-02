"""114: rebuild the shape-feature-v1 standardization constants and the RAG check.

backend/src/ai/shape-embedding.ts fixes MEAN/STD from the official shape table.
When the feature definition changes (for example the 107 overhang rule), rerun
this tool on the dummy data folder, copy the printed constants into the TS file
and bump SHAPE_EMBEDDING_VERSION.

Constants: population mean/std of the 8 raw components over every shape in
shapes_metadata.csv that has a volume (96 of 100; broken meshes have none).
Leave-one-out: hide each print_history_dummy.csv row and predict its time and
material ratio from the same-material top 5 by cosine, the way the BE does it
(drop defects and similarity <= 0, similarity-weighted mean, clamp 0.8-1.5).
"""

import argparse
import csv
import json
import math
from pathlib import Path
import re
import statistics

VERSION = "shape-feature-v1"
COMPONENTS = (
    "logBboxZ",
    "logBboxXYMax",
    "logBboxXYMin",
    "logVolume",
    "logSurfaceArea",
    "overhangRatio",
    "bboxFill",
    "compactness",
)
TOP_K = 5
CLAMP = (0.8, 1.5)


def table_features(row):
    """shapes_metadata.csv row -> the BE feature keys in mm (same as db:import-history)."""
    return {
        "bboxXMm": float(row["bbox_x_mm"]),
        "bboxYMm": float(row["bbox_y_mm"]),
        "bboxZMm": float(row["bbox_z_mm"]),
        "volumeMm3": float(row["volume_cm3"]) * 1000,
        "surfaceAreaMm2": float(row["surface_area_cm2"]) * 100,
        "overhangRatio": float(row["overhang_ratio"]),
    }


def raw_components(f):
    """Same order and formulas as shapeVector() in shape-embedding.ts."""
    x, y, z = f["bboxXMm"], f["bboxYMm"], f["bboxZMm"]
    v, a, o = f["volumeMm3"], f["surfaceAreaMm2"], f["overhangRatio"]
    return [
        math.log(z),
        math.log(max(x, y)),
        math.log(min(x, y)),
        math.log(v),
        math.log(a),
        o,
        v / (x * y * z),
        36 * math.pi * v * v / a**3,
    ]


def constants(shape_rows):
    """Population mean/std, rounded to 6 significant digits as stored in TS."""
    raws = [raw_components(table_features(r)) for r in shape_rows if r["volume_cm3"]]
    columns = list(zip(*raws))
    mean = [float(f"{statistics.fmean(c):.6g}") for c in columns]
    std = [float(f"{statistics.pstdev(c):.6g}") for c in columns]
    flat = [name for name, s in zip(COMPONENTS, std) if s == 0]
    if flat:
        raise ValueError(f"no spread to standardize: {', '.join(flat)}")
    return len(raws), mean, std


def standardize(raw, mean, std):
    return [(r - m) / s for r, m, s in zip(raw, mean, std)]


def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    return dot / math.sqrt(sum(x * x for x in a) * sum(y * y for y in b))


def _clamp(value):
    return max(CLAMP[0], min(CLAMP[1], value))


def _history(shapes, history_rows, mean, std):
    rows = []
    for r in history_rows:
        raw = raw_components(table_features(shapes[r["shape_id"]]))
        rows.append(
            {
                "id": r["history_id"],
                "shape": r["shape_id"],
                "material": r["material_code"],
                "defect": r["defect"] == "1",
                "vector": standardize(raw, mean, std),
                "time": float(r["actual_print_min"]) / float(r["predicted_print_min"]),
                "material_ratio": float(r["actual_material_ml"])
                / float(r["predicted_material_ml"]),
            }
        )
    return rows


def _rag_run(rows, exclude_same_shape):
    errors = {"time": [], "material_ratio": []}
    sims = []
    no_match = 0
    boundary = 0
    for r in rows:
        candidates = [
            (cosine(r["vector"], o["vector"]), o)
            for o in rows
            if o["material"] == r["material"]
            and o["id"] != r["id"]
            and not (exclude_same_shape and o["shape"] == r["shape"])
        ]
        top = sorted(candidates, key=lambda t: -t[0])[:TOP_K]
        sims += [s for s, _ in top]
        used = [(s, o) for s, o in top if not o["defect"] and s > 0]
        if not used:
            no_match += 1
        for key in errors:
            factor = (
                sum(s * o[key] for s, o in used) / sum(s for s, _ in used)
                if used
                else 1.0
            )
            if factor <= CLAMP[0] or factor >= CLAMP[1]:
                boundary += 1
            errors[key].append(abs(_clamp(factor) - r[key]))
    return {
        "timeMae": round(statistics.fmean(errors["time"]), 4),
        "materialMae": round(statistics.fmean(errors["material_ratio"]), 4),
        "meanTop5Similarity": round(statistics.fmean(sims), 3),
        "noPositiveMatch": no_match,
        "clampBoundaryHits": boundary,
    }


def _baseline(rows, material_mean):
    errors = {"time": [], "material_ratio": []}
    for r in rows:
        for key in errors:
            if material_mean:
                peers = [
                    o[key]
                    for o in rows
                    if o["material"] == r["material"]
                    and o["id"] != r["id"]
                    and not o["defect"]
                ]
                factor = _clamp(statistics.fmean(peers))
            else:
                factor = 1.0
            errors[key].append(abs(factor - r[key]))
    return {
        "timeMae": round(statistics.fmean(errors["time"]), 4),
        "materialMae": round(statistics.fmean(errors["material_ratio"]), 4),
    }


def leave_one_out(shapes, history_rows, mean, std):
    rows = _history(shapes, history_rows, mean, std)
    return {
        "suite": "114-rag-leave-one-out-v1",
        "version": VERSION,
        "historyRows": len(rows),
        "shapes": len({r["shape"] for r in rows}),
        "baselineFactorOne": _baseline(rows, False),
        "baselineMaterialMean": _baseline(rows, True),
        "sameShapeAllowed": _rag_run(rows, False),
        "sameShapeExcluded": _rag_run(rows, True),
        "sealedCavityHistoryRows": sum(
            1 for r in rows if shapes[r["shape"]]["category"] == "dfm_sealed_cavity"
        ),
        "scope": "Leave-one-out on dummy history with BE top-5 cosine and "
        "similarity-weighted factor, clamp 0.8-1.5; not production accuracy",
    }


def ts_constants(path):
    """Read MEAN/STD arrays from shape-embedding.ts."""
    text = Path(path).read_text(encoding="utf-8")
    found = {}
    for name in ("MEAN", "STD"):
        match = re.search(rf"const {name} = \[([^\]]*)\]", text)
        if not match:
            raise ValueError(f"{name} not found in {path}")
        found[name] = [float(v) for v in re.findall(r"-?[\d.]+(?:e-?\d+)?", match[1])]
    return found["MEAN"], found["STD"]


def _read_csv(path):
    with open(path, encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dataset", required=True, help="dummy data folder")
    parser.add_argument("--check-ts", help="shape-embedding.ts to compare with")
    parser.add_argument("--loo-output", help="new leave-one-out JSON path")
    args = parser.parse_args(argv)

    dataset = Path(args.dataset)
    shape_rows = _read_csv(dataset / "shapes_metadata.csv")
    count, mean, std = constants(shape_rows)
    print(json.dumps({"version": VERSION, "shapes": count, "components": COMPONENTS}))
    print("const MEAN = " + json.dumps(mean) + ";")
    print("const STD = " + json.dumps(std) + ";")

    status = 0
    if args.check_ts:
        ts_mean, ts_std = ts_constants(args.check_ts)
        same = ts_mean == mean and ts_std == std
        print(f"TS constants match: {same}")
        status = 0 if same else 1

    if args.loo_output:
        output = Path(args.loo_output)
        if output.exists():
            parser.error(f"refusing to overwrite {output}")
        shapes = {r["shape_id"]: r for r in shape_rows}
        history = _read_csv(dataset / "print_history_dummy.csv")
        result = leave_one_out(shapes, history, mean, std)
        output.write_text(
            json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"wrote {output}")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
