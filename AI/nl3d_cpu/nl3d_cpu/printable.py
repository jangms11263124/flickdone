"""Turn a triangle mesh into a watertight, single-piece mesh in millimetres for resin printing.

Two paths:
- keep: the input is already watertight and consistently wound (most uploaded STL/OBJ parts).
  Nothing is remeshed, so sharp edges and exact dimensions survive.
- voxel: anything else, and every generator/editor output (force_remesh). The surface is
  rasterised into a voxel grid, everything not reachable from outside becomes solid, DFM fixes are
  applied in the grid (cavities filled, thin parts grown) and the solid is contoured with marching
  cubes. The result is closed by construction; detail finer than one voxel is lost.

A second pass measures walls the way the service's wall check does (rays along inward normals)
and reinforces what it would call thin. Experiment bundles 22-25 (L40S, 16 cases) chose these
settings; see docs/ai/212-nl3d-cpu-stage.md.
"""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
import os
import time

import numpy as np
from scipy import ndimage
import trimesh

from .limits import MAX_STL_FACES, build_volume_verdict, fit_factor, stl_bytes


class OutputTooLarge(ValueError):
    """The printable result would not fit in an upload-sized STL."""


@dataclass(frozen=True)
class PrintableSettings:
    voxels_per_longest: int = 384
    min_voxel_mm: float = 0.08
    target_faces: int = 300_000
    # Thin spots are grown to the material minimum plus this margin, so the contour smoothing
    # does not leave them just under the line (bundle 25: target 0.7 for 0.6 mm resin).
    wall_margin_mm: float = 0.1
    extra_wall_passes: int = 3
    # passes beyond `extra_wall_passes` while a probe is still under the material minimum (not
    # only under the target with its margin). Fixing the thinnest spots uncovers smaller ones
    # beneath: a 40 mm helmet (43번 T20) went 153142 -> 2834 -> 93 -> 36 thin probes and stopped
    # with a 0.013 mm sliver (FAIL); two more passes left 7, then none (PASS 0.701 mm)
    failing_wall_passes: int = 2
    min_part_share: float = 0.05
    # Generated output only (fill_open_shell): a void left inside an open shell is filled when
    # it holds at least this share of the convex hull (bundle 41: TRELLIS.2 output is a thin
    # shell, and an open underside left a hollow pyramid). A foot recess is far below it.
    hollow_min_share: float = 0.15
    # an opening the plan asked for counts as made when the void behind it is at least this
    # share of the convex hull (below it: OPENING_NOT_FORMED)
    opening_formed_share: float = 0.03
    # The wrap grows until the interior (solid cells off the input surface) is at least this
    # many times the surface cells (voxel_solid).
    min_interior: float = 0.5
    # 감싸기가 기준에 못 미쳤을 때만, 이 칸 수 반경(40mm 정리의 1.2mm와 같은 칸 수)으로 한 번 더 감싸
    # 본다. 그때 속이 차면 작은 반경이 막지 못한 빈 속(이중 껍데기 틈)이 있다는 증거다(HOLLOW). 얇은
    # 판처럼 원래 속이 없는 모양은 더 크게 감싸도 속이 생기지 않는다(61번 검토 P1)
    hollow_probe_cells: int = 12
    # The two distance transforms of a grid run side by side (two CPUs) only up to this many
    # cells; above it they run one after the other, which holds one transform's memory less at
    # the peak. Peak memory is about 85 bytes per cell side by side; the largest grid (a cube
    # cleaned at 40 mm) is about 71.5 M cells, 6.3 GiB against the worker's 7 GiB. 60번: 4 of
    # 45 results were above 50 M; one after the other they used 0.3-0.8 GiB less with the
    # same STL, and the cleanup took 25-35 % longer (dragon 6.15 -> 5.55 GiB, lampshade
    # 5.88 -> 5.12). None: always side by side.
    parallel_distance_max_cells: int | None = 50_000_000
    # 형상 손실 검사(shape_loss). 감싸기가 기준에 못 미친 결과에서 이 몫 이상을 조각으로 버리면 몸통이
    # 깨진 것으로 본다(59번: 정상 96건의 최대 0.040, A3 용 100mm 0.239)
    broken_dropped_share: float = 0.05
    # 버린 조각 하나가 부피의 이 몫 이상이고 최장변이 모델 최장변의 이 몫 이상이면 부품을 잃은 것으로
    # 본다(59번: 잡음 조각은 합쳐도 0.0032 이하)
    lost_part_share: float = 0.005
    lost_part_extent: float = 0.1
    # 작게 정리한 뒤 키우는 새로 만들기(stage CLEANUP_LONGEST_MM)의 벽 목표. 73번 후보(Codex 합의):
    #   "CURRENT"(A): 정리 크기에서 재료 최소 + 여유. 벽이 확대 배율만큼 두꺼워진다(운영 기본)
    #   "FINAL"(B·C): 최종 크기에서 `final_wall_mm`(B 1.0, C 0.7)
    #   "CELL_FLOOR"(D): 최종 크기에서 재료 최소 + 여유, 다만 정리 격자 `wall_floor_cells`칸 미만으로는
    #   내리지 않는다(표면 오프셋 1.5칸과 매끄럽게 하기가 더 얇은 벽을 깎는다)
    # 키우지 않을 때(40mm 이하)는 모두 CURRENT와 같다. 추가 회차는 어느 후보든 측정점이 재료 최소를
    # 확대 배율로 나눈 값보다 얇을 때만 돈다
    wall_rule: str = "CURRENT"
    final_wall_mm: float = 1.0
    wall_floor_cells: float = 4.0
    # (D') 추가 회차 기준보다 얇은 측정점은 CURRENT의 공 크기(재료 최소 + 여유)로 보강한다. 73번: D의 100mm
    # 헬멧은 0.42mm 공으로 6회를 돌아도 0.009mm 칼날이 남았고, 같은 점을 0.7mm 공으로 메우면 0.748mm PASS
    failing_full_ball: bool = False


@dataclass
class PrintableReport:
    path: str = ""
    input_faces: int = 0
    input_watertight: bool = False
    output_faces: int = 0
    stl_bytes: int = 0
    watertight: bool = False
    winding_consistent: bool = False
    components: int = 0
    # output shells that are solid (positive volume), not the inner face of a kept void
    solid_parts: int = 0
    dropped_components: int = 0
    dropped_volume_share: float = 0.0
    # dropped pieces of at least 0.1 % of the volume (largest first, up to 20): {"share": volume
    # share, "extent": longest side over the model's longest side}
    dropped_pieces: list = field(default_factory=list)
    # dropped pieces long and large enough to be a lost part (PART_LOST), counted over every
    # piece on unrounded values, not only the listed ones
    lost_parts: int = 0
    bbox_mm: list = field(default_factory=list)
    volume_mm3: float = 0.0
    voxel_mm: float | None = None
    grid_cells: int | None = None
    # whether the grid's two distance transforms ran side by side (parallel_distance_max_cells)
    parallel_distance: bool = True
    contour_step: int | None = None
    wrap_mm: float | None = None
    # interior cells over surface cells before the wrap, after it, and after the cavity and
    # open-shell fills; whether the wrap reached `min_interior` (True when none was needed)
    wrap_interior_before: float | None = None
    wrap_interior_after: float | None = None
    # interior after a wrap of `hollow_probe_cells`, measured only when the wrap fell short
    hollow_probe_interior: float | None = None
    filled_interior: float | None = None
    wrap_reached: bool | None = None
    # 형상 손실 신호(shape_loss): HOLLOW·BODY_BROKEN·PART_LOST
    shape_loss: list = field(default_factory=list)
    # 작게 정리한 뒤 키웠으면 정리한 최장변(mm)과 키운 배율. 길이·부피 값은 키운 크기 기준이다
    cleanup_longest_mm: float | None = None
    cleanup_scale: float | None = None
    # shrink after landing the exact size, when the grid surface overshot the build volume by a
    # fraction of a voxel (stage._exact_size); 1.0 when it did not
    exact_fit_scale: float = 1.0
    fit_factor: float = 1.0
    cavity_filled_mm3: float = 0.0
    # inner shells (sealed voids) dropped after the contour; their volume is in cavity_filled_mm3
    voids_filled: int = 0
    hollow_filled_mm3: float = 0.0
    openings: list | None = None
    openings_not_formed: list = field(default_factory=list)
    min_wall_target_mm: float | None = None
    # wall rule (PrintableSettings.wall_rule), the enlargement expected after the cleanup
    # (stage: request over cleanup size, build-volume fit included) and the probe thickness
    # under which extra wall passes run; lengths in final millimetres like the target
    wall_rule: str | None = None
    wall_upscale: float = 1.0
    extra_pass_below_mm: float | None = None
    thickened_mm3: float = 0.0
    wall_passes: list = field(default_factory=list)
    wall_pass_used: int | None = None
    # mesh_measurement WALL_VERSION whose probes and opposing-wall rule the wall passes used
    wall_probe_version: str | None = None
    # the stage's second grid pass after precise edits or a thin wall (`kept`: used or not)
    repair_pass: dict | None = None
    build_volume: str = ""  # PASS·WARN·FAIL as the service judges BUILD_VOLUME
    seconds: dict = field(default_factory=dict)
    warnings: list = field(default_factory=list)

    def to_dict(self):
        return asdict(self)


def _lap(seconds, name, clock):
    now = time.perf_counter()
    seconds[name] = round(now - clock, 3)
    return now


def is_clean_solid(mesh):
    return bool(mesh.is_watertight and mesh.is_winding_consistent and mesh.volume > 0)


# surface points made at once; a CAD upload of large triangles made 5.6 GiB of them in one array
# (72번 Codex: Thingi10K 441616, 7 GiB limit)
SURFACE_CHUNK_POINTS = 2_000_000


def surface_chunks(mesh, pitch, max_points=SURFACE_CHUNK_POINTS):
    """Points no farther than pitch/2 apart on every triangle, in chunks of about
    `max_points` (a single triangle may give more)."""
    tri = mesh.triangles
    edges = np.linalg.norm(tri[:, [1, 2, 0]] - tri, axis=2).max(axis=1)
    steps = np.maximum(np.ceil(edges / (pitch * 0.5)).astype(np.int64), 1)
    yield np.asarray(mesh.vertices)
    small = 64  # generator output: almost every triangle; large ones go one at a time
    groups = [(n, tri[steps == n]) for n in np.unique(steps[steps <= small])]
    groups += [(int(steps[k]), tri[k : k + 1]) for k in np.flatnonzero(steps > small)]
    for n, group in groups:
        i, j = np.meshgrid(np.arange(n + 1), np.arange(n + 1), indexing="ij")
        keep = (i + j) <= n
        a = (i[keep] / n)[None, :, None]
        b = (j[keep] / n)[None, :, None]
        per = max(1, max_points // int(keep.sum()))
        for first in range(0, len(group), per):
            chunk = group[first : first + per]
            pts = (
                chunk[:, None, 0] * (1 - a - b)
                + chunk[:, None, 1] * a
                + chunk[:, None, 2] * b
            )
            yield pts.reshape(-1, 3)


def surface_points(mesh, pitch):
    """Points no farther than pitch/2 apart on every triangle."""
    return np.concatenate(list(surface_chunks(mesh, pitch)))


def parity_occupancy(mesh, lo, shape, pitch, axis):
    """Inside/outside by counting surface crossings along grid columns parallel to `axis`.

    Holes in the surface only spoil the columns through them; the three-axis vote outvotes them.
    """
    b, c = [i for i in range(3) if i != axis]
    tri = (mesh.triangles - lo) / pitch - 0.5  # grid units, voxel centres on integers
    tri[:, :, b] += 1e-4  # keep column centres off shared edges and vertices
    tri[:, :, c] += 2e-4
    toggles = np.zeros(
        tuple(n + 1 if i == axis else n for i, n in enumerate(shape)), dtype=np.int8
    )
    low = np.ceil(tri[:, :, [b, c]].min(axis=1)).astype(np.int64)
    high = np.floor(tri[:, :, [b, c]].max(axis=1)).astype(np.int64)
    size = (high - low + 1).clip(min=0).max(axis=1)
    for n in np.unique(size[size > 0]):
        sel = np.flatnonzero(size == n)
        t = tri[sel]
        gi, gj = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        pb = low[sel, 0, None] + gi.ravel()[None]
        pc = low[sel, 1, None] + gj.ravel()[None]
        x0, y0 = t[:, 0, b, None], t[:, 0, c, None]
        x1, y1 = t[:, 1, b, None] - x0, t[:, 1, c, None] - y0
        x2, y2 = t[:, 2, b, None] - x0, t[:, 2, c, None] - y0
        det = x1 * y2 - x2 * y1
        px, py = pb - x0, pc - y0
        # degenerate projections give nan, filtered by `hit`
        with np.errstate(divide="ignore", invalid="ignore"):
            u = (px * y2 - x2 * py) / det
            v = (x1 * py - px * y1) / det
            hit = (np.abs(det) > 1e-12) & (u >= 0) & (v >= 0) & (u + v <= 1)
            depth = (
                t[:, 0, axis, None]
                + u * (t[:, 1, axis, None] - t[:, 0, axis, None])
                + v * (t[:, 2, axis, None] - t[:, 0, axis, None])
            )
        k = np.floor(depth[hit]).astype(np.int64) + 1
        cols_b, cols_c = pb[hit], pc[hit]
        ok = (cols_b >= 0) & (cols_b < shape[b]) & (cols_c >= 0) & (cols_c < shape[c])
        index = [None, None, None]
        index[axis] = np.clip(k[ok], 0, shape[axis])
        index[b], index[c] = cols_b[ok], cols_c[ok]
        np.add.at(toggles, tuple(index), 1)
    parity = np.cumsum(toggles, axis=axis, dtype=np.int32) % 2
    return np.take(parity, np.arange(shape[axis]), axis=axis).astype(bool)


def wrapped_solid(shell, radius):
    """Everything a ball of `radius` voxels rolling in from outside cannot reach.

    Seals holes narrower than about 2*radius and fills hollow shells with pinholes.
    """
    ball = ndimage.generate_binary_structure(3, 1)
    grown = ndimage.binary_dilation(shell, structure=ball, iterations=radius)
    labels, _ = ndimage.label(~grown)
    sides = [
        labels[0],
        labels[-1],
        labels[:, 0],
        labels[:, -1],
        labels[:, :, 0],
        labels[:, :, -1],
    ]
    border = np.unique(np.concatenate([s.ravel() for s in sides]))
    outside = np.isin(labels, border[border > 0])
    outside = ndimage.binary_dilation(outside, structure=ball, iterations=radius)
    return ~(outside & ~shell)


def voxel_solid(
    mesh, pitch, wrap_mm=(0.4, 0.8, 1.2), min_interior=0.5, probe_cells=None
):
    """Boolean solid grid, its origin, the wrap radius used (mm, None if not needed) and the
    cell counts behind the wrap decision: {"shell", "before", "after", "probe"} interior cells.

    Union of a one-voxel shell (keeps sheets thinner than a voxel), a three-axis parity vote
    (solid interiors where the surface has holes) and a wrap that grows through `wrap_mm`
    until the interior is at least `min_interior` times the shell (double-walled editor output).
    The radii are millimetres, so the larger the model the fewer cells they span (F9: a 100 mm
    dragon stopped at 5 cells, short of the 8 its double shell needed). When the wrap falls
    short and `probe_cells` is larger than the last radius, "probe" counts the interior a wrap
    of that many cells would give (evidence for a hollow, not used for the solid); otherwise
    it equals "after".
    """
    radii = [max(2, int(round(mm / pitch))) for mm in wrap_mm]
    pad = radii[-1] + 3
    lo = mesh.bounds[0] - pad * pitch
    span = np.ceil((mesh.bounds[1] - mesh.bounds[0]) / pitch).astype(int)
    shape = tuple(int(n) for n in span + 2 * pad + 1)
    shell = np.zeros(shape, dtype=bool)
    for points in surface_chunks(mesh, pitch):
        idx = np.floor((points - lo) / pitch).astype(np.int64)
        idx = np.clip(idx, 0, np.array(shape) - 1)
        shell[idx[:, 0], idx[:, 1], idx[:, 2]] = True
    shell = ndimage.binary_dilation(shell, iterations=1)
    votes = sum(
        parity_occupancy(mesh, lo, shape, pitch, axis).astype(np.uint8)
        for axis in range(3)
    )
    base = shell | (votes >= 2)
    counts = {"shell": int(shell.sum()), "before": int((base & ~shell).sum())}
    counts["after"] = counts["probe"] = counts["before"]
    if counts["before"] >= min_interior * counts["shell"]:
        return base, lo, None, counts
    for radius in radii:
        solid = base | wrapped_solid(shell, radius)
        counts["after"] = counts["probe"] = int((solid & ~shell).sum())
        if counts["after"] >= min_interior * counts["shell"]:
            break
    else:
        if probe_cells and probe_cells > radius:
            counts["probe"] = _probe_interior(
                base, shell, probe_cells - radius, probe_cells
            )
    return solid, lo, round(radius * pitch, 3), counts


def _probe_interior(base, shell, extra, radius):
    """Interior cells a wrap of `radius` cells would give (voxel_solid). The grid is padded by
    `extra` cells so the larger ball still rolls in from outside."""
    pad = ((extra, extra),) * 3
    wrapped = wrapped_solid(np.pad(shell, pad), radius)
    inner = tuple(slice(extra, -extra) for _ in range(3))
    return int(((base | wrapped[inner]) & ~shell).sum())


# The solid grid sits this far outside the true surface (see contour_solid).
SURFACE_OFFSET_VOXELS = 1.5


def fill_cavities(solid):
    """Close voids with no opening to the outside (DFM ENCLOSED_CAVITY: trapped resin)."""
    filled = ndimage.binary_fill_holes(solid)
    return filled, int((filled & ~solid).sum())


# Opening faces of plan.generative.openings and the straight-ray directions behind each
# (axis, sign) in the +Z-up grid.
OPENING_DIRECTIONS = {
    "TOP": ((2, 1),),
    "BOTTOM": ((2, -1),),
    "SIDE": ((0, 1), (0, -1), (1, 1), (1, -1)),
}
OPENING_NAMES_KO = {"TOP": "위", "BOTTOM": "아래", "SIDE": "옆"}
# Before the interpretation says which faces are open (openings absent), only a void that
# opens downward is filled: the case Dev QA hit, and a cup or a side door stays as it is.
LEGACY_OPENINGS = ("TOP", "SIDE")


def escapes(solid, axis, sign):
    """Empty cells from which a straight ray along (axis, sign) leaves the grid untouched."""
    if sign > 0:
        ahead = np.flip(np.logical_or.accumulate(np.flip(solid, axis), axis=axis), axis)
    else:
        ahead = np.logical_or.accumulate(solid, axis=axis)
    return ~ahead


def fill_open_shell(solid, pitch, hull_mm3, openings, min_share, formed_share):
    """Fill the inside of a shell the generator left open where the object should be closed.

    TRELLIS.2 builds thin shells, and a side the picture never shows can be left open: a
    pyramid came out as an upturned cup (Dev QA 11/10), a cube without one side (bundle 42).
    The void then reaches the outside, so fill_cavities keeps it. Such a void is told apart
    by straight rays: from a cell inside an open shell at most one of the six axis
    directions leads out (through the opening), while concavities of a solid body (between
    an arm and the body, under a chin, through a handle) are open in several directions.
    Connected cells with at most one way out form a void; it is filled when none of its ways
    out is a declared opening and it holds at least `min_share` of the convex hull.
    `openings`: faces meant to be open (plan.generative.openings), None before the
    interpretation sends them (LEGACY_OPENINGS). Through-hollows open at two ends (a pipe, a
    lampshade) have two ways out and are never filled.

    Returns (solid, filled cells, declared faces that were not formed: an opening was
    asked for but the generator closed it, e.g. a bell with a flat bottom).
    """
    declared = set(LEGACY_OPENINGS if openings is None else openings)
    empty = ~solid
    ways = _escape_ways(solid)
    inside = empty & (ways <= 1)
    void = _shell_void(solid, inside, declared, pitch, hull_mm3, min_share)
    not_formed = []
    if openings:
        not_formed = _openings_not_formed(
            solid, empty, declared, openings, pitch, hull_mm3, formed_share
        )
    if not void.any():
        return solid, 0, not_formed
    return solid | void, int(void.sum()), not_formed


def _escape_ways(solid):
    """칸마다 격자 밖으로 곧게 나가는 축 방향(6개 중) 수."""
    ways = np.zeros(solid.shape, np.uint8)
    for dirs in OPENING_DIRECTIONS.values():
        for axis, sign in dirs:
            ways += escapes(solid, axis, sign)
    return ways


def _shell_void(solid, inside, declared, pitch, hull_mm3, min_share):
    """선언된 출구가 없고 볼록 껍질의 `min_share` 이상인 빈 공간 칸."""
    labels, count = ndimage.label(inside)
    void = np.zeros_like(solid)
    if count:
        keep = np.zeros(count + 1, bool)
        for face in declared:
            for axis, sign in OPENING_DIRECTIONS[face]:
                keep[np.unique(labels[inside & escapes(solid, axis, sign)])] = True
        sizes = np.bincount(labels.ravel(), minlength=count + 1)
        fill = ~keep & (sizes * pitch**3 >= min_share * hull_mm3)
        fill[0] = False
        void = fill[labels]
    return void


def _openings_not_formed(
    solid, empty, declared, openings, pitch, hull_mm3, formed_share
):
    """요청했지만 생성기가 막아 버린 열린 면 목록(fill_open_shell)."""
    # an asked-for opening exists when enough empty cells lead out only through declared
    # faces, one of them this face (outside the object a cell also escapes elsewhere)
    not_formed = []
    undeclared = np.zeros_like(solid)
    for face, dirs in OPENING_DIRECTIONS.items():
        if face not in declared:
            for axis, sign in dirs:
                undeclared |= escapes(solid, axis, sign)
    for face in openings:
        through = np.zeros_like(solid)
        for axis, sign in OPENING_DIRECTIONS[face]:
            through |= escapes(solid, axis, sign)
        formed = empty & through & ~undeclared
        if formed.sum() * pitch**3 < formed_share * hull_mm3:
            not_formed.append(face)
    return not_formed


def usable_cpus():
    """CPUs this process may run on (its affinity where the OS has one)."""
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:
        return os.cpu_count() or 1


def inside_outside(solid, parallel=True):
    """Distance in voxels to the surface from inside the solid and from outside it.

    The two transforms do not depend on each other, and scipy releases the GIL while it
    computes one, so with a second CPU the other runs at the same time. The values are the
    same either way. Bundle 2026-11-12 (cat 130 mm, 384 grid): printable 14.8 -> 11.7 s on
    two cores; on a single CPU the pair only competed (+2.4 s) and holds more memory at once,
    so it stays one after the other there. `parallel=False` (a large grid,
    `parallel_distance_max_cells`) also runs them one after the other to lower the peak.
    """
    if not parallel or usable_cpus() < 2:
        inside = ndimage.distance_transform_edt(solid)
        return inside, ndimage.distance_transform_edt(~solid)
    with ThreadPoolExecutor(max_workers=1) as pool:
        outside = pool.submit(ndimage.distance_transform_edt, ~solid)
        inside = ndimage.distance_transform_edt(solid)
        return inside, outside.result()


def thicken(solid, pitch, min_mm, parallel=True):
    """Grow parts thinner than `min_mm` to about that thickness; thicker parts stay.

    A voxel is in a thin part when no point of the solid near it lies deeper than half the
    target: a wing has no deep point nearby, while the edge of a thick body does. The middle
    (ridge) of each thin part is grown by that half-thickness.
    """
    radius = (min_mm / pitch + 2 * SURFACE_OFFSET_VOXELS) / 2
    inside, outside = inside_outside(solid, parallel)
    # look a little farther than `radius`: depth grows slowly in the first voxels under the
    # surface, so a window of exactly `radius` called the top of a 5 mm block thin
    reach = int(np.ceil(radius + 2 * SURFACE_OFFSET_VOXELS))
    deepest_nearby = ndimage.maximum_filter(inside, size=2 * reach + 1)
    thin = solid & (deepest_nearby < radius)
    # Only thin parts the final surface keeps: voxel noise that the contour smoothing would
    # erase must not be grown into blocks.
    sdf = ndimage.gaussian_filter((outside - inside).astype(np.float32), 0.6)
    kept = thin & (sdf <= -SURFACE_OFFSET_VOXELS)
    ridge = kept & (inside >= ndimage.maximum_filter(inside, size=3) - 0.5)
    if not ridge.any():
        return solid, 0
    grown = ndimage.distance_transform_edt(~ridge) <= radius
    return solid | grown, int((grown & ~solid).sum())


def ray_thickness(mesh):
    """Wall thickness as the service's local wall check sees it (mesh_measurement local_wall):
    from its seven probe points on every face, along the inward normal, to the first surface
    hit (float32 unit-box scene). Only a hit on a wall facing back counts as a wall there, as
    the service keeps only opposing hits; a ray from near a corner that runs into the
    neighbouring face of a crease measures no wall. With four probes and every hit counted, a
    finished wall pass still measured 0.03-0.11 mm thicker than the service (bundle 26: 0.59
    and 0.596 mm, WARN).

    Returns probe points, inward directions, thickness in mm (inf when nothing is hit), the
    area each probe stands for and whether the hit faces the probe (an opposing wall).
    """
    import open3d as o3d
    from mesh_measurement.wall_settings import LOCAL_PROBE_WEIGHTS, WallSettings

    weights = np.asarray(LOCAL_PROBE_WEIGHTS, dtype=np.float64)
    k = len(weights)
    normals = np.asarray(mesh.face_normals)
    points = np.einsum("pi,fij->fpj", weights, mesh.triangles).reshape(-1, 3)
    inward = -np.repeat(normals, k, axis=0)
    area = np.repeat(np.asarray(mesh.area_faces) / k, k)
    centre, scale = mesh.bounds.mean(axis=0), float(mesh.extents.max())
    scene = o3d.t.geometry.RaycastingScene(nthreads=0)
    scene.add_triangles(
        o3d.core.Tensor(((mesh.vertices - centre) / scale).astype(np.float32)),
        o3d.core.Tensor(np.asarray(mesh.faces, dtype=np.uint32)),
    )
    offset = 1e-5  # start just inside the face so the ray does not hit its own face
    origins = ((points - centre) / scale + inward * offset).astype(np.float32)
    rays = np.hstack([origins, inward.astype(np.float32)])
    hits = scene.cast_rays(o3d.core.Tensor(rays))
    thickness = (hits["t_hit"].numpy().astype(np.float64) + offset) * scale
    hit_ids = hits["primitive_ids"].numpy().astype(np.int64)
    hit = np.isfinite(thickness) & (hit_ids >= 0) & (hit_ids < len(normals))
    facing = np.zeros(len(points), dtype=bool)
    facing[hit] = (
        np.einsum("ij,ij->i", -inward[hit], normals[hit_ids[hit]])
        <= WallSettings().local_normal_dot_max
    )
    return points, inward, thickness, area, facing


def weighted_percentile(values, weights, q):
    finite = np.isfinite(values)
    values, weights = values[finite], weights[finite]
    if not len(values):
        return None
    order = np.argsort(values)
    cumulative = np.cumsum(weights[order])
    index = np.searchsorted(cumulative, q / 100 * cumulative[-1])
    return float(values[order][index])


def wall_stats(mesh, target):
    """P01 over every probe (the service's sampled P01 keeps every hit); the minimum and the
    thin spots over opposing walls only, like the service's local minimum."""
    points, inward, thickness, area, facing = ray_thickness(mesh)
    thin = facing & (thickness < target)
    p01 = weighted_percentile(thickness, area, 1)
    walls = thickness[facing]
    stats = {
        "p01_mm": None if p01 is None else round(p01, 3),
        "min_mm": round(float(np.min(walls)), 3) if len(walls) else None,
        "thin_area_share": round(float(area[thin].sum() / area.sum()), 5),
    }
    return stats, (points[thin], inward[thin], thickness[thin])


def reinforce_thin_spots(solid, lo, pitch, probes, target, ball=None):
    """Grow a ball around the middle of every wall the rays found thinner than `target`.

    The grid pass (thicken) misses fins right next to a thick body; the service measures along
    surface normals and fails them (bundle 24: P01 0.23-0.40 mm on 3 of 16), so the thin spots
    come from that same kind of measurement. The radius includes the grid's surface offset so
    the final wall is about `ball` (default `target`).
    """
    points, inward, thickness = probes
    thin = np.isfinite(thickness) & (thickness < target)
    if not thin.any():
        return solid, 0
    middles = points[thin] + inward[thin] * (thickness[thin, None] / 2)
    index = np.floor((middles - lo) / pitch).astype(np.int64)
    index = np.clip(index, 0, np.array(solid.shape) - 1)
    seeds = np.zeros_like(solid)
    seeds[index[:, 0], index[:, 1], index[:, 2]] = True
    # +0.5: the contour smoothing shaves a little
    radius = (ball or target) / (2 * pitch) + SURFACE_OFFSET_VOXELS + 0.5
    grown = ndimage.distance_transform_edt(~seeds) <= radius
    return solid | grown, int((grown & ~solid).sum())


def float32_clean(mesh):
    """The mesh as an STL reader sees it: float32 coordinates, corners closer than 1 micron
    merged and collapsed triangles removed. The service's inspection repairs degenerate faces
    (PASS -> WARN) and its wall check refuses float32-collapsed ones."""
    vertices = np.asarray(mesh.vertices, np.float32).astype(np.float64)
    out = trimesh.Trimesh(vertices, mesh.faces, process=False)
    out.merge_vertices(digits_vertex=3)
    f = out.faces
    keep = (
        (f[:, 0] != f[:, 1])
        & (f[:, 1] != f[:, 2])
        & (f[:, 0] != f[:, 2])
        & (out.area_faces > 0)
    )
    if not keep.all():
        out.update_faces(keep)
        out.remove_unreferenced_vertices()
    return out


def contour_solid(
    solid,
    lo,
    pitch,
    target_faces,
    shrink=SURFACE_OFFSET_VOXELS,
    sigma=0.6,
    parallel=True,
):
    """Watertight surface of a solid grid, and the marching-cubes step used.

    The face count is controlled by marching on every 2nd, 3rd... sample instead of simplifying
    afterwards: edge-collapse simplification made self-intersections the service's inspection
    could not repair (bundle 24: MESH_ERROR FAIL).
    """
    from skimage import measure

    inside, outside = inside_outside(solid, parallel)
    signed = (outside - inside).astype(np.float32)
    limit = min(target_faces, MAX_STL_FACES)
    for step in (1, 2, 3, 4):
        # Coarser steps alias features into slivers the wall probe fails, so low-pass first.
        sdf = ndimage.gaussian_filter(signed, sigma * step)
        # Samples (almost) on the level make ~1e-6 mm2 slivers whose inward probes start
        # outside (RAY_ORIGINS_NOT_INSIDE); push them 0.05 voxel off the level.
        delta = sdf + shrink
        near = np.abs(delta) < 0.05
        sdf[near] = -shrink + np.where(delta[near] < 0, -0.05, 0.05)
        verts, faces, _, _ = measure.marching_cubes(
            sdf,
            level=-shrink,
            spacing=(pitch,) * 3,
            allow_degenerate=False,
            step_size=step,
        )
        if len(faces) <= limit * 1.15:
            break
    mesh = float32_clean(trimesh.Trimesh(verts + lo, faces[:, ::-1], process=False))
    if mesh.volume < 0:
        mesh.invert()
    return mesh, step


# dropped pieces smaller than this share of the volume are grid noise and not kept
LISTED_PIECE_SHARE = 0.001
# the report lists this many of them (largest first); PART_LOST looks at all
LISTED_PIECES = 20


@dataclass(frozen=True)
class DroppedParts:
    """What keep_main_parts removed: count, volume share, and each piece of at least
    LISTED_PIECE_SHARE as (volume share, longest side over the model's longest side), largest
    first. Every piece is judged on its own, on unrounded values: a short, bulky piece must
    not hide a long one (61번 검토 P2), nor may the report's 20-piece list (62번 검토).

    Inner shells (closed, negative volume, inside what is kept: the surface of a void sealed
    inside the body) are not pieces. Dropping one fills the void, so it is counted in `voids` and `void_mm3` and adds
    to the filled cavity volume instead (69번: a wall pass sealed a gap and the void's shell
    was blocked as PART_LOST)."""

    count: int = 0
    share: float = 0.0
    pieces: tuple = ()
    voids: int = 0
    void_mm3: float = 0.0

    def record(self, report, settings):
        report.dropped_components = self.count
        report.dropped_volume_share = self.share
        report.dropped_pieces = [
            {"share": round(share, 5), "extent": round(extent, 4)}
            for share, extent in self.pieces[:LISTED_PIECES]
        ]
        report.lost_parts = sum(
            share >= settings.lost_part_share and extent >= settings.lost_part_extent
            for share, extent in self.pieces
        )
        report.voids_filled = self.voids
        report.cavity_filled_mm3 = round(report.cavity_filled_mm3 + self.void_mm3, 2)


def keep_main_parts(mesh, min_share):
    """Drop floating pieces smaller than min_share of the total volume (they print loose and
    the service measures walls on a single shell only: MULTIPLE_SHELLS_UNSUPPORTED).

    Returns (kept mesh, DroppedParts)."""
    parts = mesh.split(only_watertight=False)
    if len(parts) <= 1:
        return mesh, DroppedParts()
    signed = np.array([p.volume for p in parts])
    volumes = np.abs(signed)
    total = volumes.sum()
    keep = volumes >= min_share * total
    if not keep.any():
        # no main part (72번 Codex: an upload of 68 tiles, the largest 1.5 %): drop nothing,
        # the stage reports MULTIPLE_PARTS
        return mesh, DroppedParts()
    kept = trimesh.util.concatenate([p for p, k in zip(parts, keep) if k])
    if keep.all():
        return kept, DroppedParts()
    # only a closed shell has a meaningful sign, and an upload can carry a reversed loose piece:
    # a void is an inner shell that also lies inside what is kept (70번 Codex 반례)
    closed = np.array([p.is_watertight for p in parts])
    void = ~keep & closed & (signed < 0)
    if void.any():
        void[void] = _inside(kept, [parts[i] for i in np.flatnonzero(void)])
    piece = ~keep & ~void
    longest = float(mesh.extents.max())
    listed = [
        (float(v / total), float(p.extents.max() / longest))
        for p, v, k in zip(parts, volumes, piece)
        if k and v >= LISTED_PIECE_SHARE * total
    ]
    listed.sort(reverse=True)
    return kept, DroppedParts(
        count=int(piece.sum()),
        share=float(volumes[piece].sum() / total),
        pieces=tuple(listed),
        voids=int(void.sum()),
        void_mm3=float(volumes[void].sum()),
    )


# points of an inner shell checked against what is kept
VOID_CHECK_POINTS = 64


def _inside(body, shells):
    """For each closed shell, whether it lies inside the closed `body`: up to VOID_CHECK_POINTS
    of its vertices inside by ray parity (open3d, three rays voting per point), and no surface
    crossing or touching the body's (71번 Codex: a reversed bar across the gap of a U-shaped
    body had every corner inside while its faces ran outside). Two triangle surfaces meet only
    where an edge of one passes through a face of the other, so both ways are checked."""
    import open3d as o3d

    centre, scale = body.bounds.mean(axis=0), float(body.extents.max())

    def local(points):
        return ((np.asarray(points) - centre) / scale).astype(np.float32)

    def scene_of(meshes):
        scene = o3d.t.geometry.RaycastingScene(nthreads=0)
        for mesh in meshes:
            scene.add_triangles(
                o3d.core.Tensor(local(mesh.vertices)),
                o3d.core.Tensor(np.asarray(mesh.faces, dtype=np.uint32)),
            )
        return scene

    def segments(mesh):
        ends = local(mesh.vertices)[mesh.edges_unique]
        return np.hstack([ends[:, 0], ends[:, 1] - ends[:, 0]])

    def crossing(scene, rays):
        # a ray along an edge (direction = the edge) hits within the edge when t <= 1
        hits = scene.cast_rays(o3d.core.Tensor(rays))
        return hits["t_hit"].numpy() <= 1.0, hits["geometry_ids"].numpy()

    whole = scene_of([body])
    samples = [
        s.vertices[:: max(1, len(s.vertices) // VOID_CHECK_POINTS)] for s in shells
    ]
    occupied = whole.compute_occupancy(
        o3d.core.Tensor(local(np.concatenate(samples))), nsamples=3
    ).numpy()
    owner = np.repeat(np.arange(len(shells)), [len(x) for x in samples])
    inside = np.array([(occupied[owner == i] > 0.5).all() for i in range(len(shells))])
    for i, shell in enumerate(shells):
        if inside[i] and crossing(whole, segments(shell))[0].any():
            inside[i] = False
    left = np.flatnonzero(
        inside
    )  # the body's edges only go to shells still counted inside
    if len(left):
        hit, ids = crossing(scene_of([shells[i] for i in left]), segments(body))
        inside[left[np.unique(ids[hit])]] = False
    return inside


def _warn(report, code, message):
    report.warnings.append({"code": code, "message": message})


def _reinforce(solid, lo, pitch, probes, target, min_wall, growth, full_ball):
    """One wall pass's reinforcement: a ball of `target` × `growth` at every probe thinner than
    `target`. With `full_ball` (D', failing_full_ball), the probes thinner than `min_wall` (the
    extra-pass line) get a ball of `full_ball` × `growth` instead."""
    if not full_ball:
        return reinforce_thin_spots(
            solid, lo, pitch, probes, target, ball=target * growth
        )
    points, inward, thickness = probes
    failing = thickness < min_wall
    solid, added = reinforce_thin_spots(
        solid,
        lo,
        pitch,
        (points, inward, np.where(failing, np.inf, thickness)),
        target,
        ball=target * growth,
    )
    solid, more = reinforce_thin_spots(
        solid,
        lo,
        pitch,
        (points, inward, np.where(failing, thickness, np.inf)),
        full_ball,
        ball=full_ball * growth,
    )
    return solid, added + more


def _full_ball(min_wall_mm, target, settings):
    """D': the CURRENT target (material minimum + margin) for failing probes, when it is larger
    than the candidate's target; None otherwise."""
    full = min_wall_mm + settings.wall_margin_mm
    return full if settings.failing_full_ball and full > target else None


def _wall_target(min_wall_mm, pitch, upscale, settings):
    """(정리 격자에서 쓸 벽 목표, 추가 회차를 시작하는 측정점 두께), mm. 벽 보강이 없으면 (None, None).

    `upscale`은 정리 뒤 키울 배율(장비 맞춤 포함)이다. 최종 DFM은 실제 출력 치수에서 재료 최소로 잰다."""
    if not min_wall_mm:
        return None, None
    current = min_wall_mm + settings.wall_margin_mm
    if upscale <= 1.0 or settings.wall_rule == "CURRENT":
        return current, min_wall_mm
    if settings.wall_rule == "FINAL":
        target = settings.final_wall_mm / upscale
    elif settings.wall_rule == "CELL_FLOOR":
        target = max(current / upscale, settings.wall_floor_cells * pitch)
    else:
        raise ValueError(f"알 수 없는 벽 목표 방식: {settings.wall_rule}")
    return target, min_wall_mm / upscale


def _wall_passes(
    report, out, dropped, solid, lo, pitch, target, min_wall, settings, full_ball=None
):
    """Measure like the service, reinforce what it calls thin, measure again; keep the result
    with the thickest minimum (a re-contour can open a new sliver elsewhere, bundle 25 s05).

    It goes on while any probe is still thinner than the target, up to `extra_wall_passes`,
    and up to `failing_wall_passes` more while one is under the material minimum itself.
    The reported thin area share is rounded to 5 places and read 0 with walls of 0.31-0.59 mm
    left (F9: B4 130 mm, A3 40 mm), so it no longer decides when to stop."""

    def thinnest(stats):
        return np.inf if stats["min_mm"] is None else stats["min_mm"]

    from mesh_measurement.wall_settings import WALL_VERSION

    report.wall_probe_version = WALL_VERSION
    stats, probes = wall_stats(out, target)
    report.wall_passes = [{"pass": 1, **stats}]
    best = (thinnest(stats), 1, out, report.contour_step, dropped)
    usual = 1 + settings.extra_wall_passes
    for attempt in range(2, usual + settings.failing_wall_passes + 1):
        if not len(probes[0]):
            break
        if attempt > usual and not (probes[2] < min_wall).any():
            break
        # spots still thin after a pass get a 25 % bigger ball each time
        growth = 1 + 0.25 * (attempt - 2)
        solid, added = _reinforce(
            solid, lo, pitch, probes, target, min_wall, growth, full_ball
        )
        out, report.contour_step = contour_solid(
            solid,
            lo,
            pitch,
            settings.target_faces,
            parallel=report.parallel_distance,
        )
        out, dropped = keep_main_parts(out, settings.min_part_share)
        stats, probes = wall_stats(out, target)
        added_mm3 = round(added * pitch**3, 2)
        report.wall_passes.append({"pass": attempt, "added_mm3": added_mm3, **stats})
        report.thickened_mm3 = round(report.thickened_mm3 + added_mm3, 2)
        if thinnest(stats) > best[0]:
            best = (thinnest(stats), attempt, out, report.contour_step, dropped)
    _, report.wall_pass_used, out, report.contour_step, dropped = best
    return out, dropped


def make_printable(
    mesh,
    *,
    mm_per_unit=None,
    longest_mm=None,
    min_wall_mm=None,
    force_remesh=False,
    fill_hollow=False,
    openings=None,
    settings=PrintableSettings(),
    upscale=1.0,
):
    """Return (watertight mesh in mm, PrintableReport).

    fill_hollow (newly generated output only): fill the inside of a shell left open where
    the object should be closed (fill_open_shell); `openings` are the faces the plan says are
    meant to be open (None: not said). Edited and uploaded parts keep their own shape.

    upscale: how much the stage enlarges the result after this cleanup (cleaned small, then
    scaled up); it sets the wall target under `settings.wall_rule`.

    Units: mm_per_unit (1.0 for an mm STL, 25.4 for inches) or longest_mm (scale so the longest
    side has that length, for normalised generator output). Remeshed output is also fixed for
    the service DFM where that keeps what the customer asked for: no enclosed cavities, walls
    at least `min_wall_mm` (+ margin). Only generated output (force_remesh) is scaled down to
    fit the build volume in its original orientation. An upload keeps its dimensions on either
    path: shrinking a customer's part is worse than the service's rotate-to-fit WARN, and one
    that fits no orientation fails in the stage (OUT_OF_BUILD_VOLUME).
    """
    seconds, clock = {}, time.perf_counter()
    mesh = mesh.copy()
    mesh.merge_vertices()
    report = PrintableReport(
        input_faces=int(len(mesh.faces)), input_watertight=bool(mesh.is_watertight)
    )
    extent = float(mesh.extents.max())
    if extent <= 0:
        raise ValueError("빈 메시입니다.")
    factor = (longest_mm / extent) if longest_mm else (mm_per_unit or 1.0)
    keep = is_clean_solid(mesh) and not force_remesh
    if force_remesh:
        report.fit_factor = round(fit_factor(mesh.extents * factor), 4)
        if report.fit_factor < 1.0:
            factor *= report.fit_factor
            _warn(
                report,
                "SCALED_TO_FIT",
                f"장비 크기(200×125×210mm)에 맞추려고 {report.fit_factor * 100:.0f}%로 줄였어요.",
            )
    mesh.apply_scale(factor)
    clock = _lap(seconds, "load_scale", clock)
    if keep:
        report.path = "keep"
        out, dropped = keep_main_parts(mesh, settings.min_part_share)
        dropped.record(report, settings)
        clock = _lap(seconds, "parts", clock)
    else:
        out = _voxel_path(
            mesh,
            report,
            seconds,
            clock,
            min_wall_mm,
            fill_hollow,
            openings,
            settings,
            upscale,
        )
    if report.dropped_components:
        _warn(
            report,
            "LOOSE_PARTS_REMOVED",
            f"떨어진 작은 조각 {report.dropped_components}개를 지웠어요.",
        )
    describe(out, report)
    report.seconds = seconds
    return out, report


def _voxel_path(
    mesh, report, seconds, clock, min_wall_mm, fill_hollow, openings, settings, upscale
):
    """make_printable의 격자 경로: 격자화, 격자 안 DFM 보정, 윤곽, 벽 보강."""
    report.path = "voxel"
    pitch = max(
        float(mesh.extents.max()) / settings.voxels_per_longest,
        settings.min_voxel_mm,
    )
    report.voxel_mm = round(pitch, 4)
    solid, lo, report.wrap_mm, counts = voxel_solid(
        mesh,
        pitch,
        min_interior=settings.min_interior,
        probe_cells=settings.hollow_probe_cells,
    )
    clock = _lap(seconds, "voxelize", clock)
    solid, filled = fill_cavities(solid)
    report.cavity_filled_mm3 = round(filled * pitch**3, 2)
    interior = counts["after"] + filled
    if fill_hollow:
        before = int(solid.sum())
        solid = _fill_hollow(report, solid, pitch, mesh, openings, settings)
        interior += int(solid.sum()) - before
    shell = max(counts["shell"], 1)
    report.wrap_interior_before = round(counts["before"] / shell, 3)
    report.wrap_interior_after = round(counts["after"] / shell, 3)
    report.hollow_probe_interior = round(counts["probe"] / shell, 3)
    report.filled_interior = round(interior / shell, 3)
    report.wrap_reached = counts["after"] >= settings.min_interior * counts["shell"]
    report.grid_cells = int(solid.size)
    target, extra_below = _wall_target(min_wall_mm, pitch, upscale, settings)
    if target:
        report.wall_rule = settings.wall_rule
        report.wall_upscale = round(upscale, 6)
        report.extra_pass_below_mm = round(extra_below, 4)
    limit = settings.parallel_distance_max_cells
    report.parallel_distance = limit is None or solid.size <= limit
    if target:
        solid, grown = thicken(solid, pitch, target, report.parallel_distance)
        report.min_wall_target_mm = round(target, 3)
        report.thickened_mm3 = round(grown * pitch**3, 2)
    clock = _lap(seconds, "dfm_fix", clock)
    out, report.contour_step = contour_solid(
        solid, lo, pitch, settings.target_faces, parallel=report.parallel_distance
    )
    out, dropped = keep_main_parts(out, settings.min_part_share)
    clock = _lap(seconds, "contour", clock)
    if target:
        out, dropped = _wall_passes(
            report,
            out,
            dropped,
            solid,
            lo,
            pitch,
            target,
            extra_below,
            settings,
            full_ball=_full_ball(min_wall_mm, target, settings),
        )
        clock = _lap(seconds, "wall_passes", clock)
    dropped.record(report, settings)
    if target and report.thickened_mm3 > 0:
        _warn(
            report,
            "THICKENED",
            f"{min_wall_mm}mm보다 얇은 부분을 출력할 수 있게 두껍게 만들었어요.",
        )
    if report.fit_factor < 1.0 and fit_factor(out.extents) < 1.0:
        # the contour sits a fraction of a voxel outside the scaled input
        out.apply_scale(fit_factor(out.extents))
    _warn(report, "REMESHED", _remeshed_message(pitch))
    return out


def _remeshed_message(pitch):
    return f"{pitch:.2f}mm 격자로 다시 만들어 그보다 작은 세부는 사라질 수 있어요."


def _fill_hollow(report, solid, pitch, mesh, openings, settings):
    """make_printable용 fill_open_shell과 그 보고 항목·경고."""
    report.openings = None if openings is None else list(openings)
    solid, sealed, not_formed = fill_open_shell(
        solid,
        pitch,
        float(mesh.convex_hull.volume),
        openings,
        settings.hollow_min_share,
        settings.opening_formed_share,
    )
    report.hollow_filled_mm3 = round(sealed * pitch**3, 2)
    report.openings_not_formed = not_formed
    if sealed:
        _warn(
            report,
            "HOLLOW_FILLED",
            "속이 빈 껍질로 만들어진 부분을 채워 속이 찬 모양으로 고쳤어요.",
        )
    if not_formed:
        names = "·".join(OPENING_NAMES_KO[f] for f in not_formed)
        _warn(
            report,
            "OPENING_NOT_FORMED",
            f"열린 모양을 요청한 부분({names})이 막힌 모양으로 만들어졌어요. "
            "미리보기에서 확인하고 필요하면 다시 만들어 주세요.",
        )
    return solid


def describe(out, report):
    """Fill the output fields of `report`; raise OutputTooLarge past the upload limit."""
    report.output_faces = int(len(out.faces))
    report.stl_bytes = stl_bytes(report.output_faces)
    if report.output_faces > MAX_STL_FACES:
        raise OutputTooLarge(
            f"결과가 {report.stl_bytes / 2**20:.0f}MiB로 업로드 상한 100MiB를 넘습니다."
        )
    report.watertight = bool(out.is_watertight)
    report.winding_consistent = bool(out.is_winding_consistent)
    parts = out.split(only_watertight=False)
    report.components = len(parts)
    report.solid_parts = int(sum(part.volume > 0 for part in parts))
    report.bbox_mm = [round(float(v), 3) for v in out.extents]
    report.volume_mm3 = round(float(out.volume), 2)
    report.build_volume = build_volume_verdict(out.extents)


def shape_loss(report, settings=PrintableSettings(), closed=True):
    """형상 손실 신호 목록. 비어 있지 않으면 정리 결과가 입력의 모양을 잃은 것이다.

    한 신호만 보지 않는다. 부피 몫만 보면 작은 부품(드론 바구니 2.3%, 펭귄 물고기 1.0%)을 놓치고,
    조각 수만 보면 격자 잡음에 걸린다.
    - HOLLOW: 감싸기가 기준에 못 미쳤고, 빈 곳 채우기까지 거쳐도 속 칸이 기준 미만인데, 더 큰 반경
      (`hollow_probe_cells`)으로 감싸면 기준에 닿는다. 작은 반경이 막지 못한 빈 속이 있다는 뜻이다.
      얇은 판처럼 원래 속이 없는 모양은 걸리지 않는다(61번 검토 P1). 닫힌 물체(`closed`: 계획의
      openings가 빈 목록)에만 본다. 일부러 연 물체는 속이 비는 것이 맞다.
    - BODY_BROKEN: 감싸기가 기준에 못 미쳤고, 버린 조각이 부피의 `broken_dropped_share` 이상이다
      (F9: 100mm 용은 껍데기가 807조각으로 깨져 24%를 버리고 날개만 남았다).
    - PART_LOST: 버린 조각 중 하나라도 부피의 `lost_part_share` 이상이면서 모델 최장변의
      `lost_part_extent` 이상으로 길다(`lost_parts`, 조각마다 반올림 전 값으로 센다). 격자 잡음
      조각은 작고 짧다.
    - PART_DETACHED: 남긴 결과의 고체 덩어리가 둘 이상이다(`solid_parts`). `min_part_share`
      이상이라 버리지 않은 부품이 몸과 떨어져 있다는 뜻이다(69번: GPU 원본에서 머리가 7.2mm 떠 있던
      공룡). 새로 만들기는 언제나 한 물체를 그리게 해서(nl3d_gpu `IMAGE_STYLE_SUFFIX`) 떨어진
      덩어리는 결함이다. 몸 안 빈 공간의 안쪽 면(음수 부피)은 세지 않는다.
    """
    if report.path != "voxel":
        return []
    signals = []
    if not report.wrap_reached:
        if (
            closed
            and report.filled_interior < settings.min_interior
            and report.hollow_probe_interior >= settings.min_interior
        ):
            signals.append("HOLLOW")
        if report.dropped_volume_share >= settings.broken_dropped_share:
            signals.append("BODY_BROKEN")
    if report.lost_parts:
        signals.append("PART_LOST")
    if report.solid_parts > 1:
        signals.append("PART_DETACHED")
    return signals


def scale_result(out, report, scale, target_extents):
    """작게 정리한 결과를 `scale`배로 균일하게 키운다(새로 만들기, stage).

    격자는 크기와 상관없이 최장변 384칸이라 키워도 세부 해상도는 목표 크기에서 정리한 것과 같다.
    mm로 고정된 감싸기 반경과 벽 목표만 작은 크기 기준으로 적용된다. 그래서 벽은 `scale`배 두꺼워진다.
    장비 크기에 맞춰 줄일지는 목표 치수(`target_extents`, 입력 × 목표 배율)로 정한다. 정리 결과의
    치수로 정하면 격자 표면이 칸 일부만큼 바깥에 있어, 장비 한계와 같은 125mm 요청도 줄었다(61번
    검토 P2, make_printable과 같은 기준). 보고서의 길이·부피도 키운 크기로 바꾼다.
    """
    fit = round(fit_factor(np.asarray(target_extents, float)), 4)
    if fit < 1.0:
        scale *= fit
    out = out.copy()
    out.apply_scale(scale)
    if fit < 1.0:
        # the contour sits a fraction of a voxel outside the scaled input
        out, extra = land_in_build_volume(out)
        scale *= extra
        report.fit_factor = round(fit * extra, 4)
        _warn(
            report,
            "SCALED_TO_FIT",
            f"장비 크기(200×125×210mm)에 맞추려고 {report.fit_factor * 100:.0f}%로 줄였어요.",
        )
    # the scale actually applied, the fit included (62번 검토: 3.4375 applied, 3.867 reported)
    report.cleanup_scale = round(scale, 6)
    _scale_report(report, scale)
    describe(out, report)
    return out


def land_in_build_volume(out):
    """(mesh, factor): shrink by the overshoot of the grid surface, a fraction of a voxel, so
    the original orientation fits; factor 1.0 when it already does. A target that fits
    exactly (160 x 125 x 130 mm) otherwise came out 125.14 mm deep and OUT_OF_BUILD_VOLUME
    (62번 검토)."""
    factor = fit_factor(out.extents, margin=0.99999)
    if factor >= 1.0:
        return out, 1.0
    out = out.copy()
    out.apply_scale(factor)
    return out, factor


def _scale_report(report, scale):
    """scale_result: 보고서의 길이(mm)는 `scale`배, 부피(mm³)는 `scale`³배로 바꾼다."""
    for name in ("voxel_mm", "wrap_mm", "min_wall_target_mm", "extra_pass_below_mm"):
        value = getattr(report, name)
        if value is not None:
            setattr(report, name, round(value * scale, 4))
    for name in ("cavity_filled_mm3", "hollow_filled_mm3", "thickened_mm3"):
        setattr(report, name, round(getattr(report, name) * scale**3, 2))
    for item in report.wall_passes:
        _scale_wall_pass(item, scale)
    for warning in report.warnings:
        if warning["code"] == "REMESHED" and report.voxel_mm:
            warning["message"] = _remeshed_message(report.voxel_mm)


def _scale_wall_pass(item, scale):
    for key in ("p01_mm", "min_mm"):
        if item.get(key) is not None:
            item[key] = round(item[key] * scale, 3)
    if "added_mm3" in item:
        item["added_mm3"] = round(item["added_mm3"] * scale**3, 2)
