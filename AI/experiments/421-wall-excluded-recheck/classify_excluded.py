"""제외 관측(마주 보지 않는 면까지의 짧은 거리) 분류: 이웃 면인지, 반대쪽에서 재면 두꺼운지. 실험용."""

import argparse
import time
import numpy as np
import trimesh
import open3d as o3d
from mesh_measurement.local_wall import face_probes

ROW_DOT = "ij,ij->i"  # 행마다 내적 (np.einsum)

CUT = 0.6  # 재질 벽 WARN 기준(STD_GREY)
NDOT = -0.5  # 인정 조건
EPS = 1e-4  # 안쪽 시작 보정


def cast(scene, origins, dirs):
    rays = np.hstack([origins, dirs]).astype(np.float32)
    r = scene.cast_rays(o3d.core.Tensor(rays))
    return r["t_hit"].numpy().astype(np.float64), r["primitive_ids"].numpy().astype(
        np.int64
    )


def _ring(mesh, vf, fid, k):
    """출발 면에서 꼭짓점 공유로 k단계 안에 닿는 면 집합."""
    cur = {fid}
    for _ in range(k):
        vs = mesh.faces[list(cur)].ravel()
        nxt = set(vf[vs].ravel().tolist())
        nxt.discard(-1)
        cur |= nxt
    return cur


def _reverse_probe(scene, fn, pts, nrm, d, hit, e):
    """2) 반대쪽 재측정: 부딪친 점에서 부딪친 면의 안쪽 방향으로 다시 쏜다"""
    hp = pts[e] - nrm[e] * (d[e] + EPS)[:, None]
    hn = fn[hit[e]]
    d2, hit2 = cast(scene, hp - hn * EPS, -hn)
    ok2 = np.isfinite(d2) & (hit2 >= 0)
    dot2 = np.full(len(e), np.nan)
    dot2[ok2] = np.einsum(ROW_DOT, hn[ok2], fn[hit2[ok2]])
    thick_back = ok2 & (dot2 <= NDOT) & (d2 + EPS >= CUT)
    thin_back = ok2 & (dot2 <= NDOT) & (d2 + EPS < CUT)
    return d2, ok2, dot2, thick_back, thin_back


def _cone_worst(scene, fn, pts, nrm, e):
    """3) 출발점에서 여러 방향(-n 기준 0~40도, 24줄)으로: 마주 보는 면까지 최소 거리"""
    worst = np.full(len(e), np.inf)
    for k in range(24):
        ang = np.deg2rad(40) * np.sqrt((k + 0.5) / 24)
        phi = 2.399963 * k
        n = -nrm[e]
        a = np.where(np.abs(n[:, 0:1]) < 0.9, [[1, 0, 0]], [[0, 1, 0]])
        u = np.cross(n, a)
        u /= np.linalg.norm(u, axis=1)[:, None]
        v = np.cross(n, u)
        dirs = np.cos(ang) * n + np.sin(ang) * (np.cos(phi) * u + np.sin(phi) * v)
        dk, hk = cast(scene, pts[e] + n * EPS, dirs)
        okk = np.isfinite(dk) & (hk >= 0)
        dotk = np.full(len(e), np.nan)
        dotk[okk] = np.einsum(ROW_DOT, nrm[e][okk], fn[hk[okk]])
        opp = okk & (dotk <= NDOT)
        worst = np.where(opp, np.minimum(worst, dk + EPS), worst)
    return worst


def _print_smallest(order, e, d, dot, adj1, adj2, back, worst):
    """가장 짧은 제외 관측 8개를 한 줄씩 출력한다. back은 (d2, ok2, dot2)."""
    d2, ok2, dot2 = back
    print(
        "smallest 8 excluded: dist, dot, 1ring, 2ring, back_dist, back_dot, cone_opp_min"
    )
    for j in order[:8]:
        i = e[j]
        print(
            f"  {d[i] + EPS:.3f}  {dot[i]:+.2f}  {adj1[j]!s:5} {adj2[j]!s:5}  {d2[j] + EPS if ok2[j] else float('nan'):.3f}  {dot2[j]:+.2f}  {worst[j]:.3f}"
        )


def _print_unresolved(d, e, thick_back, worst):
    """반대쪽 재측정만, 그리고 원뿔 관측과 합쳐도 남는 제외 관측을 출력한다."""
    stuck = ~thick_back
    print(
        f"not resolved by reverse probe: {stuck.sum()} / {len(e)};  of those min excluded dist={np.min(d[e][stuck] + EPS) if stuck.any() else None}"
    )
    cone_thick = np.isfinite(worst) & (worst >= CUT)
    combo = thick_back | cone_thick
    left = ~combo
    print(
        f"COMBINED (reverse thick OR cone opposing >= {CUT}): resolved {combo.sum()}/{len(e)}; left {left.sum()}; left min excl={np.min(d[e][left] + EPS) if left.any() else None}; left cone min={np.min(worst[left]) if left.any() else None}; left with no opposing found={(~np.isfinite(worst[left])).sum()}"
    )


def _classify_file(path):
    t0 = time.monotonic()
    mesh = trimesh.load(path, force="mesh", process=False)
    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(
        o3d.core.Tensor(mesh.vertices.astype(np.float32)),
        o3d.core.Tensor(mesh.faces.astype(np.uint32)),
    )
    pts, nrm, ids = face_probes(mesh)
    d, hit = cast(scene, pts - nrm * EPS, -nrm)
    ok = np.isfinite(d) & (hit >= 0)
    fn = mesh.face_normals
    dot = np.full(len(d), np.nan)
    dot[ok] = np.einsum(ROW_DOT, nrm[ok], fn[hit[ok]])
    excl = ok & (dot > NDOT) & (d + EPS < CUT)
    acc = ok & (dot <= NDOT)
    print(f"\n## {path.split('/')[-1]}  faces={len(mesh.faces)} probes={len(d)}")
    print(
        f"accepted min={np.min(d[acc] + EPS):.3f}  excluded<{CUT}: {excl.sum()}  min={np.min(d[excl] + EPS) if excl.any() else None}"
    )
    if not excl.any():
        return
    e = np.flatnonzero(excl)
    # 1) 이웃 면: 출발 면과 꼭짓점을 공유(1-ring)하거나 2-ring 안
    vf = mesh.vertex_faces
    adj1 = np.array([hit[i] in _ring(mesh, vf, ids[i], 1) for i in e])
    adj2 = np.array([hit[i] in _ring(mesh, vf, ids[i], 2) for i in e])
    d2, ok2, dot2, thick_back, thin_back = _reverse_probe(
        scene, fn, pts, nrm, d, hit, e
    )
    worst = _cone_worst(scene, fn, pts, nrm, e)
    order = np.argsort(d[e])
    print(f"hit face 1-ring={adj1.mean():.1%}  2-ring={adj2.mean():.1%}")
    print(
        f"reverse probe: thick(>= {CUT}, opposing)={thick_back.mean():.1%}  thin opposing={thin_back.mean():.1%}  other={(1 - thick_back.mean() - thin_back.mean()):.1%}"
    )
    print(
        f"cone opposing min over all excluded={np.min(worst):.3f}  share with cone-opposing < {CUT}: {(worst < CUT).mean():.1%}"
    )
    _print_smallest(order, e, d, dot, adj1, adj2, (d2, ok2, dot2), worst)
    _print_unresolved(d, e, thick_back, worst)
    print(f"time {time.monotonic() - t0:.1f}s")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "inputs", nargs="+", type=str, help="접근 권한이 있는 STL의 로컬 경로"
    )
    args = parser.parse_args()
    for path in args.inputs:
        _classify_file(path)


if __name__ == "__main__":
    main()
