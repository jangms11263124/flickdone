"""핀·막대·얇은 판의 PASS/WARN/FAIL 경계 시험 모양 (재질 STD_GREY).

정답(정의서 v1.1 DFM 표, 질문사항 B11):
- 벽(MIN_WALL): 0.4mm 미만 FAIL, 0.6mm 미만 WARN
- 미세 피처(MIN_FEATURE): 돌출부 0.3mm 미만 WARN
- 몸체에 붙은 가는 막대는 돌출부(핀)다. 벽 값에서 빠지고 미세 피처로만 판정한다.
- 몸체 없이 막대 하나뿐이면 돌출부가 아니라 부품 자체의 두께라 벽으로 판정한다.

막대는 24각 기둥이고 굵기는 면 사이 거리다. 몸체는 10x10x3mm 상자다.

    python tools/pin_boundary_cases.py make <출력 폴더>      # manifold3d 필요(고정 STL 재생성용)
    python tools/pin_boundary_cases.py analyze <STL 폴더> <결과.json>

`analyze` 결과는 BE 판정 시험(backend/src/dfm/pin-boundary.spec.ts)이 읽는다.
"""

import json
import math
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

SIDES = 24
BLOCK = (10.0, 10.0, 3.0)

# 이름: (모양, 굵기 mm, 정답 전체, MIN_WALL, MIN_FEATURE)
CASES = {
    "pin-on-block-w0.20": ("pin", 0.20, "WARN", "PASS", "WARN"),
    "pin-on-block-w0.29": ("pin", 0.29, "WARN", "PASS", "WARN"),
    "pin-on-block-w0.31": ("pin", 0.31, "PASS", "PASS", "PASS"),
    "pin-on-block-w0.50": ("pin", 0.50, "PASS", "PASS", "PASS"),
    "pin-on-block-w0.70": ("pin", 0.70, "PASS", "PASS", "PASS"),
    "lone-rod-w0.20": ("rod", 0.20, "FAIL", "FAIL", "WARN"),
    "lone-rod-w0.39": ("rod", 0.39, "FAIL", "FAIL", "PASS"),
    "lone-rod-w0.41": ("rod", 0.41, "WARN", "WARN", "PASS"),
    "lone-rod-w0.59": ("rod", 0.59, "WARN", "WARN", "PASS"),
    "lone-rod-w0.61": ("rod", 0.61, "PASS", "PASS", "PASS"),
    "plate-on-block-t0.29": ("plate", 0.29, "FAIL", "FAIL", "WARN"),
    "plate-on-block-t0.39": ("plate", 0.39, "FAIL", "FAIL", "PASS"),
    "plate-on-block-t0.41": ("plate", 0.41, "WARN", "WARN", "PASS"),
    "plate-on-block-t0.59": ("plate", 0.59, "WARN", "WARN", "PASS"),
    "plate-on-block-t0.61": ("plate", 0.61, "PASS", "PASS", "PASS"),
    "pin0.20-and-plate0.50": ("mixed", 0.50, "WARN", "WARN", "WARN"),
    "pin0.20-and-plate0.30": ("mixed", 0.30, "FAIL", "FAIL", "WARN"),
}
SETTINGS = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}


def _build(kind, size):
    import manifold3d as m3

    def rod(width, height):
        radius = width / (2 * math.cos(math.pi / SIDES))  # 면 사이 거리 = width
        return m3.Manifold.cylinder(height, radius, radius, SIDES)

    def block():
        return m3.Manifold.cube(list(BLOCK))

    def plate(t, y):
        # 길이 5, 높이 3(상자에 0.5 묻힘)
        return m3.Manifold.cube([5.0, t, 3.5]).translate([2.5, y - t / 2, 2.5])

    def pin(width):
        return rod(width, 3.5).translate([5.0, 5.0, 2.5])

    if kind == "pin":
        return block() + pin(size)
    if kind == "rod":
        return rod(size, 7.0)
    if kind == "plate":
        return block() + plate(size, 5.0)
    return block() + pin(0.20) + plate(size, 2.0)


def make(out):
    import numpy as np
    import trimesh

    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    for name, (kind, size, *_) in CASES.items():
        solid = _build(kind, size).to_mesh()
        mesh = trimesh.Trimesh(
            np.asarray(solid.vert_properties)[:, :3], np.asarray(solid.tri_verts)
        )
        if not mesh.is_watertight:
            raise SystemExit(f"{name}: not watertight")
        mesh.export(out / f"{name}.stl")


def analyze(path):
    """Worker entry (integrated analysis) result for one STL, without the output path."""
    from mesh_measurement.analysis_budget import AnalysisBudget
    from mesh_measurement.integrated_analysis import analyze_file

    with tempfile.TemporaryDirectory() as folder:
        result = analyze_file(
            Path(path),
            "MM",
            SETTINGS,
            Path(folder),
            budget=AnalysisBudget(time.monotonic() + 600),
        )
    result.pop("outputPath", None)
    return result


def analyze_all(folder, out):
    from mesh_measurement.integrated_analysis import ANALYZER_VERSION

    cases = {}
    for name, (kind, size, overall, wall, feature) in CASES.items():
        cases[name] = {
            "shape": kind,
            "sizeMm": size,
            "expected": {"overall": overall, "MIN_WALL": wall, "MIN_FEATURE": feature},
            "result": analyze(Path(folder) / f"{name}.stl"),
        }
    Path(out).write_text(
        json.dumps(
            {
                "analyzerVersion": ANALYZER_VERSION,
                "material": "STD_GREY",
                "settings": SETTINGS,
                "cases": cases,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    if sys.argv[1] == "make":
        make(sys.argv[2])
    else:
        analyze_all(sys.argv[2], sys.argv[3])
