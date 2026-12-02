"""S15P31D110-421 안전 확인(실험): 제외 관측 재확인 규칙이 진짜 얇은 곳의 검토를 없애는지.
develop 국소 벽 정의(면당 7점, 법선 반대 방향 광선, 법선 내적 <= -0.5 인정)대로 다시 쏘고
BE MIN_WALL_UNCERTAIN 규칙(제외 최솟값을 넣으면 판정이 나빠지면 검토)을 재확인 전후로 비교한다.
재확인 규칙 4가지: BACK(부딪친 면에서 반대로 재면 마주 보는 면까지 >= 기준), CONE(출발점 40도 원뿔 24줄로
마주 보는 면까지 >= 기준), OR, AND. 해소된 제외 관측은 BE로 보내지 않는다고 가정한다."""

import argparse
import csv
import json
import time
from pathlib import Path
import numpy as np
import trimesh
import open3d as o3d
from mesh_measurement.local_wall import face_probes

ROW_DOT = "ij,ij->i"  # 행마다 내적 (np.einsum)

NDOT, EPS = -0.5, 1e-4
RANK = {"PASS": 0, "WARN": 1, "FAIL": 2}
RULES = ("OR", "BACK", "CONE", "AND")


def verdict(v, fail, warn):
    if v is None or not np.isfinite(v):
        return "PASS"
    if v < fail:
        return "FAIL"
    return "WARN" if v < warn else "PASS"


def cast(scene, o, dirs):
    r = scene.cast_rays(o3d.core.Tensor(np.hstack([o, dirs]).astype(np.float32)))
    return r["t_hit"].numpy().astype(np.float64), r["primitive_ids"].numpy().astype(
        np.int64
    )


def measure(mesh, warn, cone_deg=40, cone_n=24):
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(
        o3d.core.Tensor(mesh.vertices.astype(np.float32)),
        o3d.core.Tensor(mesh.faces.astype(np.uint32)),
    )
    fn = mesh.face_normals
    pts, nrm, _ = face_probes(mesh)
    d, hit = cast(scene, pts - nrm * EPS, -nrm)
    d = d + EPS
    ok = np.isfinite(d) & (hit >= 0)
    dot = np.full(len(d), np.nan)
    dot[ok] = np.einsum(ROW_DOT, nrm[ok], fn[hit[ok]])
    acc = ok & (dot <= NDOT)
    exc = ok & (dot > NDOT) & (d < warn)
    acc_min = float(np.min(d[acc])) if acc.any() else None
    exc_min = float(np.min(d[exc])) if exc.any() else None
    if not exc.any():
        return acc_min, exc_min, dict.fromkeys(RULES), 0
    e = np.flatnonzero(exc)
    hp = pts[e] - nrm[e] * d[e][:, None]
    hn = fn[hit[e]]
    d2, h2 = cast(scene, hp - hn * EPS, -hn)
    d2 = d2 + EPS
    ok2 = np.isfinite(d2) & (h2 >= 0)
    dot2 = np.full(len(e), np.nan)
    dot2[ok2] = np.einsum(ROW_DOT, hn[ok2], fn[h2[ok2]])
    back = ok2 & (dot2 <= NDOT) & (d2 >= warn)
    worst = np.full(len(e), np.inf)
    n = -nrm[e]
    a = np.where(np.abs(n[:, 0:1]) < 0.9, [[1.0, 0, 0]], [[0, 1.0, 0]])
    u = np.cross(n, a)
    u /= np.linalg.norm(u, axis=1)[:, None]
    v = np.cross(n, u)
    for k in range(cone_n):
        ang = np.deg2rad(cone_deg) * np.sqrt((k + 0.5) / cone_n)
        phi = 2.399963 * k
        dirs = np.cos(ang) * n + np.sin(ang) * (np.cos(phi) * u + np.sin(phi) * v)
        dk, hk = cast(scene, pts[e] + n * EPS, dirs)
        dk = dk + EPS
        okk = np.isfinite(dk) & (hk >= 0)
        dotk = np.full(len(e), np.nan)
        dotk[okk] = np.einsum(ROW_DOT, nrm[e][okk], fn[hk[okk]])
        worst = np.where(okk & (dotk <= NDOT), np.minimum(worst, dk), worst)
    cone = np.isfinite(worst) & (worst >= warn)
    resolved = {"OR": back | cone, "BACK": back, "CONE": cone, "AND": back & cone}
    lefts = {
        k: (float(np.min(d[e][~r])) if (~r).any() else None)
        for k, r in resolved.items()
    }
    return acc_min, exc_min, lefts, int(len(e))


def uncertain(acc_min, extra, fail, warn):
    base = verdict(acc_min, fail, warn)
    if extra is None:
        return base, False
    worse = verdict(min(acc_min if acc_min is not None else np.inf, extra), fail, warn)
    return base, RANK[worse] > RANK[base]


# ---------- 합성 모양 ----------
def prism(apex_deg, base_w, length=10.0):
    h = (base_w / 2) / np.tan(np.deg2rad(apex_deg) / 2)
    tri = np.array([[-base_w / 2, 0], [base_w / 2, 0], [0, h]])
    v = np.vstack([np.c_[tri, np.zeros(3)], np.c_[tri, np.full(3, length)]])
    f = [
        [0, 2, 1],
        [3, 4, 5],
        [0, 1, 4],
        [0, 4, 3],
        [1, 2, 5],
        [1, 5, 4],
        [2, 0, 3],
        [2, 3, 5],
    ]
    m = trimesh.Trimesh(v, f, process=True)
    m.fix_normals()
    return m


def wedge_block(alpha, size=10.0, length=10.0):
    """두꺼운 블록의 한 모서리를 alpha도 칼날로"""
    x = size / np.tan(np.deg2rad(alpha))
    sec = np.array([[0, 0], [size + x, 0], [size + x, size], [x, size]])
    return trimesh.convex.convex_hull(
        np.vstack([np.c_[sec, np.zeros(4)], np.c_[sec, np.full(4, length)]])
    )


def on_block(part):
    base = trimesh.creation.box((20, 20, 5))
    base.apply_translation((0, 0, -2.5 + 0.01))
    return trimesh.boolean.union([base, part])


def fin(apex, w, length=10.0):
    m = prism(apex, w, length)
    m.apply_translation((0, 0, -length / 2))
    m.apply_transform(trimesh.transformations.rotation_matrix(np.pi / 2, (1, 0, 0)))
    return m


def dense(m, edge=0.15):
    v, f = trimesh.remesh.subdivide_to_size(
        m.vertices, m.faces, max_edge=edge, max_iter=20
    )
    return trimesh.Trimesh(v, f, process=False)


def _plate_and_tube_shapes():
    out = []
    for t in (0.3, 0.5, 0.8):
        out.append(
            (
                f"plate t{t}",
                trimesh.creation.box((20, 10, t)),
                "THIN" if t < 0.6 else "OK",
            )
        )
    for t in (0.3, 0.5):
        out.append(
            (
                f"tube t{t}",
                trimesh.creation.annulus(r_min=5, r_max=5 + t, height=8, sections=96),
                "THIN",
            )
        )
    return out


def _knife_edge_shapes():
    out = []
    for alpha in (60, 62, 65, 70, 75, 80, 85, 89):
        out.append((f"knife-edge block {alpha}deg", wedge_block(alpha), "EDGE"))
    for alpha in (62, 70, 80, 88):
        out.append(
            (f"knife-edge block {alpha}deg dense", dense(wedge_block(alpha)), "EDGE")
        )
    return out


def _fin_shapes():
    out = []
    for apex in (30, 45, 60, 65, 70, 80, 90):
        for w in (0.3, 0.5, 0.8, 2.0):
            out.append(
                (
                    f"fin-on-block apex{apex} base{w}",
                    on_block(fin(apex, w)),
                    "THIN" if w < 0.6 else "EDGE",
                )
            )
    for apex in (60, 70, 80):
        for w in (0.3, 0.5, 2.0):
            out.append(
                (
                    f"fin-on-block apex{apex} base{w} dense",
                    dense(on_block(fin(apex, w))),
                    "THIN" if w < 0.6 else "EDGE",
                )
            )
    return out


def _tilted_and_rib_shapes():
    out = []
    for t in (0.3, 0.5):
        p = trimesh.creation.box((10, 6, t))
        p.apply_transform(
            trimesh.transformations.rotation_matrix(np.deg2rad(45), (0, 1, 0))
        )
        p.apply_translation((0, 0, 3))
        out.append((f"tilted-plate-on-block t{t}", on_block(p), "THIN"))
        r = trimesh.creation.box((t, 10, 3))
        r.apply_translation((0, 0, 1.5))
        out.append((f"rib-on-block t{t}", on_block(r), "THIN"))
        out.append((f"rib-on-block t{t} dense", dense(on_block(r.copy())), "THIN"))
    return out


def _sphere_shapes():
    out = [
        (
            "dense sphere r10",
            trimesh.creation.icosphere(subdivisions=5, radius=10),
            "OK",
        )
    ]
    for t in (0.3, 0.5):
        outer = trimesh.creation.icosphere(subdivisions=5, radius=6)
        inner = trimesh.creation.icosphere(subdivisions=5, radius=6 - t)
        out.append(
            (f"hollow sphere t{t}", trimesh.boolean.difference([outer, inner]), "THIN")
        )
    return out


def synthetic():
    """합성 모양 63개를 (이름, 메시, 라벨) 순서 그대로 만든다."""
    out = _plate_and_tube_shapes()
    out.extend(_knife_edge_shapes())
    out.extend(_fin_shapes())
    out.extend(_tilted_and_rib_shapes())
    out.extend(_sphere_shapes())
    return out


def _official_rows(p, warn):
    """공식 CSV 한 개의 행을 (종류, ID, 라벨, 메시)로 읽는다."""
    rows = []
    for r in csv.DictReader(open(p, encoding="utf-8-sig")):
        m = trimesh.load(
            p.parent / "shapes" / r["file_name"], force="mesh", process=False
        )
        design = r["design_min_wall_mm"]
        rows.append(
            (
                "official",
                r["shape_id"],
                "THIN" if design and float(design) < warn else "LABEL",
                m,
            )
        )
    return rows


def _load_inputs(inputs, warn):
    rows = []
    for arg in inputs:
        p = Path(arg)
        if p.suffix == ".csv":
            rows.extend(_official_rows(p, warn))
        else:
            rows.append(
                ("real", p.name, "REAL", trimesh.load(p, force="mesh", process=False))
            )
    return rows


def _evaluate_row(kind, sid, truth, m, fail, warn):
    """재확인 전후의 검토(불확실) 여부와 규칙별 위반 여부를 한 행으로 만든다."""
    acc, exc, lefts, ne = measure(m, warn)
    base, before = uncertain(acc, exc, fail, warn)
    row = {
        "kind": kind,
        "id": sid,
        "truth": truth,
        "faces": len(m.faces),
        "acc": acc,
        "exc": exc,
        "wall": base,
        "before": before,
        "nExc": ne,
    }
    for k in RULES:
        row["after_" + k] = uncertain(acc, lefts[k], fail, warn)[1]
        row["viol_" + k] = (
            before and not row["after_" + k] and truth == "THIN" and base == "PASS"
        )
    return row


def _fmt(x):
    return "-" if x is None else f"{x:.3f}"


def _rule_flag(r, k):
    if r["after_" + k]:
        return "검토"
    return "위반" if r["viol_" + k] else "통과"


def _print_kind(kind, sub):
    """한 종류(공식·실제·합성)의 집계 줄과 재확인 전 검토 사례를 출력한다."""
    if not sub:
        return
    line = f"\n== {kind}: {len(sub)}개  검토(불확실) 전 {sum(r['before'] for r in sub)}"
    for k in RULES:
        line += f" | {k}: 후 {sum(r['after_' + k] for r in sub)} 위반 {sum(r['viol_' + k] for r in sub)}"
    print(line)
    for r in sub:
        if r["before"]:
            flags = "/".join(_rule_flag(r, k) for k in RULES)
            print(
                f"  {r['id']:<36} {r['truth']:<5} faces={r['faces']:<7} acc={_fmt(r['acc'])} exc={_fmt(r['exc'])} n={r['nExc']:<4} OR/BACK/CONE/AND={flags}"
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "inputs",
        nargs="*",
        type=Path,
        help="선택: 공식 CSV 또는 접근 권한이 있는 고객 STL",
    )
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="새 결과 JSON 경로(과거 결과를 덮어쓰지 않음)",
    )
    args = parser.parse_args()
    if args.output.exists():
        parser.error("결과 파일이 이미 있습니다. 새 경로를 지정하세요.")
    fail, warn = 0.4, 0.6
    t0 = time.monotonic()
    rows = _load_inputs(args.inputs, warn)
    for name, m, truth in synthetic():
        rows.append(("synthetic", name, truth, m))
    res = [
        _evaluate_row(kind, sid, truth, m, fail, warn) for kind, sid, truth, m in rows
    ]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(res, output, ensure_ascii=False, indent=1)
        output.write("\n")
    for kind in ("official", "real", "synthetic"):
        _print_kind(kind, [r for r in res if r["kind"] == kind])
    print(f"\ntime {time.monotonic() - t0:.1f}s")


if __name__ == "__main__":
    main()
