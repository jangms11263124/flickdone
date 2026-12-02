"""KEYRING_HOLE: find where a keyring goes and drill it (contract 5.1, experiment bundles 38-40).

Two kinds, chosen from the shape:
- BLIND: a 1.2 mm x 6 mm hole drilled down from the top for a glued eye pin. The point is the
  one that hangs straightest (smallest tilt between the hole and the largest part's centre of
  mass), the higher one when the tilt is in the same 2-degree bin, with enough flesh around
  and below the pin and nothing above the hole the ring and chain would have to pass through.
- THROUGH: for a flat shape (thinnest side <= 25 % of the longest or <= 10 mm), a 3 mm hole
  through the plate near its upper edge so a ring goes straight in. Without a spot it falls
  back to BLIND.

Only the largest part is searched (a juggling clown's loose ball is not where the ring goes);
the hole is cut into the whole mesh. Coordinates are the file's own, +Z up. A plate lying flat
(thin along Z) is hung with +Y up, the top of the view from above.
"""

import numpy as np
import trimesh

from .precise_ops import (
    OperationError,
    first_hit,
    from_manifold,
    segments_for,
    to_manifold,
)

VOXEL_MM = 0.4  # flesh checks on a filled 0.4 mm grid
BLIND_DIAMETER_MM, BLIND_DEPTH_MM = 1.2, 6.0  # glued eye pin
PIN_RIM_MM, PIN_DEPTH_MM, PIN_SHARE = (
    2.0,
    5.0,
    0.95,
)  # 95 % of a 2 mm x 5 mm ring inside
TOP_BAND = 0.4  # search the upper 40 % of the largest part
BOTTOM_FLESH_MM = 1.0  # flesh left under the bottom of the blind hole
TILT_BIN_DEG = 2.0  # same tilt bin: the higher point first
CANDIDATE_CELL_MM = 0.5  # one candidate (the highest) per 0.5 mm cell
CHUNK = 2000  # candidates checked on the grid at once, in rank order, no cap
VERIFY_LIMIT = 30  # grid-passing candidates checked precisely (rays, boolean)
FLAT_RATIO, FLAT_MM = 0.25, 10.0  # thinnest side <= 25 % of the longest or <= 10 mm
THROUGH_DIAMETER_MM = 3.0  # flat shapes: a ring goes straight through
THROUGH_RIM_MM = 2.0  # flesh around the through hole
PLATE_MIN_MM = 1.5  # plate thickness at the through hole
SKY_RING_MM = (
    1.0  # the eye pin loop: radius 1 mm, 1.5-4.5 mm above the hole, 90 % empty
)

KEEP_DEPTH_MM = (
    4.5  # an eye pin hole must still be this deep after the second grid pass
)
NO_SPOT = "키링 구멍을 낼 만큼 살이 있는 자리를 찾지 못했어요."
CLOSED = "다시 정리한 뒤 막힌 키링 구멍을 다시 뚫지 못했어요."


def _largest_part(mesh):
    parts = mesh.split(only_watertight=False)
    if len(parts) <= 1:
        return mesh, 1
    volumes = [abs(float(p.volume)) for p in parts]
    return parts[int(np.argmax(volumes))], len(parts)


def _thin_cells(points, order_key, cell):
    """Index of the point with the smallest order_key in every cell of `cell` mm."""
    keys = np.floor(points / cell).astype(np.int64)
    order = np.argsort(order_key, kind="stable")
    _, first = np.unique(keys[order], axis=0, return_index=True)
    return order[np.sort(first)]


def _rank(tilt_deg, height):
    """Tilt bin ascending, the higher point first within a bin."""
    return np.lexsort((-height, np.floor(tilt_deg / TILT_BIN_DEG)))


def _ring(radius, count):
    ang = np.linspace(0, 2 * np.pi, count, endpoint=False)
    return np.column_stack([radius * np.cos(ang), radius * np.sin(ang)])


def _blind_offsets(depth):
    """Sample offsets from a candidate: pin flesh (66 points), flesh under the bottom, and the
    space the eye pin loop takes above the hole."""
    pin = [(0.0, 0.0, -z) for z in np.linspace(0.6, PIN_DEPTH_MM, 6)]
    for z in np.linspace(0.8, PIN_DEPTH_MM, 5):
        pin += [(x, y, -z) for x, y in _ring(PIN_RIM_MM, 12)]
    bottom = []
    for z in np.linspace(depth + 0.3, depth + BOTTOM_FLESH_MM, 3):
        bottom += [(0.0, 0.0, -z)] + [(x, y, -z) for x, y in _ring(0.6, 8)]
    loop = []
    for z in np.linspace(1.5, 4.5, 4):
        loop += [(x, y, z) for x, y in _ring(SKY_RING_MM, 8)]
    return np.array(pin), np.array(bottom), np.array(loop)


def _filled(vox, points, offsets):
    """(n, m): is every points[i] + offsets[j] inside the filled grid."""
    pts = points[:, None, :] + offsets[None, :, :]
    return vox.is_filled(pts.reshape(-1, 3)).reshape(len(points), len(offsets))


def _drill(kind, point, axis, length=0.0):
    """The cutter: BLIND from the mouth `point` straight down, THROUGH centred on the plate
    along `axis` (`length` covers the shape)."""
    import manifold3d as m3d

    if kind == "BLIND":
        r, depth = BLIND_DIAMETER_MM / 2, BLIND_DEPTH_MM
        cutter = m3d.Manifold.cylinder(depth + 1.0, r, r, segments_for(r), center=False)
        return cutter.translate(
            [float(point[0]), float(point[1]), float(point[2]) - depth]
        )
    r = THROUGH_DIAMETER_MM / 2
    cutter = m3d.Manifold.cylinder(float(length), r, r, segments_for(r), center=True)
    transform = trimesh.geometry.align_vectors([0, 0, 1], axis)
    transform[:3, 3] = point
    return cutter.transform(transform[:3, :4])


def _drill_ok(before, after):
    return abs(after.volume() - before.volume()) > 1e-6 and len(
        after.decompose()
    ) <= len(before.decompose())


def _blind_candidates(part, low):
    """Upward points in the band above `low`: the surface vertices, plus points on upward faces
    longer than a candidate cell (a CAD upload's box top is two triangles; MR !369 review). A
    remeshed model has no such faces, so its candidates stay its vertices (bundle 40)."""
    v, n = part.vertices, part.vertex_normals
    points = v[(n[:, 2] > 0.6) & (v[:, 2] >= low)]
    tri = part.triangles
    edges = np.linalg.norm(tri - np.roll(tri, 1, axis=1), axis=2).max(axis=1)
    big = (
        (part.face_normals[:, 2] > 0.6)
        & (tri[:, :, 2].max(axis=1) >= low)
        & (edges > CANDIDATE_CELL_MM)
    )
    if big.any():
        extra, _ = trimesh.remesh.subdivide_to_size(
            part.vertices, part.faces[big], max_edge=CANDIDATE_CELL_MM, max_iter=20
        )
        points = np.unique(np.vstack([points, extra[extra[:, 2] >= low]]), axis=0)
    return points


def _blind_hole(ctx):
    mesh, part, notes = ctx["mesh"], ctx["part"], ctx["notes"]
    dia, depth = BLIND_DIAMETER_MM, BLIND_DEPTH_MM
    zmin, zmax = (float(x) for x in part.bounds[:, 2])
    points = _blind_candidates(part, zmax - TOP_BAND * (zmax - zmin))
    if not len(points):
        return None
    points = points[_thin_cells(points, -points[:, 2], CANDIDATE_CELL_MM)]
    to_c = part.center_mass - points
    tilt = np.degrees(
        np.arccos(np.clip(-to_c[:, 2] / np.linalg.norm(to_c, axis=1), -1, 1))
    )
    order = _rank(tilt, points[:, 2])
    notes["blindCandidates"] = int(len(order))
    pin_off, bottom_off, loop_off = _blind_offsets(depth)
    top_full = float(mesh.bounds[1][2])
    column = np.array(
        [(0.0, 0.0, h) for h in np.arange(0.8, top_full - zmin + 0.8, VOXEL_MM)]
    )
    before = ctx["before"]
    verified = 0
    for start in range(0, len(order), CHUNK):
        ids = order[start : start + CHUNK]
        pts = points[ids]
        pin = _filled(ctx["part_vox"], pts, pin_off).mean(axis=1)
        bottom = _filled(ctx["part_vox"], pts, bottom_off).mean(axis=1)
        # The ring and chain go straight up: nothing of the body above the hole (a frog's
        # head under its umbrella, a bird inside its cage).
        sky = ~_filled(ctx["full_vox"], pts, column).any(axis=1) & (
            (~_filled(ctx["full_vox"], pts, loop_off)).mean(axis=1) >= 0.9
        )
        for j in np.nonzero((pin >= PIN_SHARE) & (bottom >= 0.95) & sky)[0]:
            if verified >= VERIFY_LIMIT:
                return None
            verified += 1
            p = pts[j]
            under = first_hit(
                mesh, p - np.array([0, 0, depth]), np.array([0.0, 0.0, -1.0])
            )
            if under is None or under < BOTTOM_FLESH_MM:
                continue
            after = before - _drill("BLIND", p, None)
            if not _drill_ok(before, after):
                continue
            return after, {
                "kind": "BLIND",
                "point": [round(float(x), 3) for x in p],
                "axis": [0.0, 0.0, -1.0],
                "diameterMm": dia,
                "depthMm": depth,
                "bottomFleshMm": round(float(under), 3),
                "hangTiltDeg": round(float(tilt[ids[j]]), 2),
            }
    return None


def _plate_candidates(ctx, k, up, side, r_hole):
    """Grid points on the plate (0.4 mm) where one run of flesh at least PLATE_MIN_MM thick
    crosses the plate, on the largest part, in the upper band. Returns (ids, mid, first, last,
    k_steps)."""
    part, full_vox, part_vox = ctx["part"], ctx["full_vox"], ctx["part_vox"]
    lo, hi = part.bounds
    ext = hi - lo
    s_grid = np.arange(lo[side] + r_hole, hi[side] - r_hole + 1e-9, VOXEL_MM)
    u_grid = np.arange(lo[up] + r_hole, hi[up] - r_hole + 1e-9, VOXEL_MM)
    if not len(s_grid) or not len(u_grid):
        return None
    ss, uu = np.meshgrid(s_grid, u_grid, indexing="ij")
    base = np.zeros((ss.size, 3))
    base[:, side], base[:, up] = ss.ravel(), uu.ravel()
    k_steps = np.arange(lo[k] - VOXEL_MM, hi[k] + VOXEL_MM + 1e-9, VOXEL_MM)
    col_off = np.zeros((len(k_steps), 3))
    col_off[:, k] = k_steps
    occ = _filled(full_vox, base, col_off)  # whole body: never drill into another part
    rises = (np.diff(occ.astype(np.int8), axis=1) == 1).sum(axis=1) + occ[:, 0]
    first = np.argmax(occ, axis=1)
    last = occ.shape[1] - 1 - np.argmax(occ[:, ::-1], axis=1)
    keep = (rises == 1) & ((last - first + 1) * VOXEL_MM >= PLATE_MIN_MM)
    mid = base.copy()
    mid[:, k] = k_steps[(first + last) // 2]
    keep &= part_vox.is_filled(mid)
    keep &= mid[:, up] >= hi[up] - TOP_BAND * ext[up]
    return np.nonzero(keep)[0], mid, first, last, k_steps


def _through_screen(ctx, g, chunk):
    """한 묶음의 격자 검사(구멍 둘레 살, 위쪽 빈 공간). 통과한 chunk 안 위치를 돌려준다."""
    k, up, side = g["k"], g["up"], g["side"]
    mid, k_steps, rim_xy = g["mid"], g["k_steps"], g["rim_xy"]
    a, b = k_steps[g["first"][chunk]], k_steps[g["last"][chunk]]
    rim = []
    for f in (0.2, 0.5, 0.8):
        pts = mid[chunk].copy()
        pts[:, k] = a + f * (b - a)
        off = np.zeros((len(rim_xy), 3))
        off[:, side], off[:, up] = rim_xy[:, 0], rim_xy[:, 1]
        rim.append(_filled(ctx["part_vox"], pts, off))
    ok_rim = np.concatenate(rim, axis=1).mean(axis=1) >= PIN_SHARE
    # Above the hole: once the flesh ends, no more body (the ring goes straight up).
    above = _filled(ctx["full_vox"], mid[chunk], g["up_off"])
    ok_above = ~(np.maximum.accumulate(~above, axis=1) & above).any(axis=1)
    return np.nonzero(ok_rim & ok_above)[0]


def _through_verify(ctx, g, i, tilt_of):
    """격자 후보 `i`의 정밀 검사와 뚫기. 실패하면 None."""
    mesh, before = ctx["mesh"], ctx["before"]
    k, up, lo, hi, ext = g["k"], g["up"], g["lo"], g["hi"], g["ext"]
    k_steps, axis, r_hole = g["k_steps"], g["axis"], g["r_hole"]
    c = g["mid"][i].copy()
    c[k] = (k_steps[g["first"][i]] + k_steps[g["last"][i]]) / 2
    # Exact rim: 16 rays in the mid plane from the hole axis to the outside.
    rays = [first_hit(mesh, c, d) for d in g["in_plane"]]
    rim_mm = min((t if t is not None else 0.0) for t in rays) - r_hole
    if rim_mm < THROUGH_RIM_MM - 0.05:
        return None
    # Exact plate: a ray from either side (the grid sees a thin plate 0.4 mm thicker).
    o1, o2 = c.copy(), c.copy()
    o1[k], o2[k] = lo[k] - 1.0, hi[k] + 1.0
    t1, t2 = first_hit(mesh, o1, axis), first_hit(mesh, o2, -axis)
    plate = None if t1 is None or t2 is None else float(ext[k]) + 2.0 - t1 - t2
    if plate is None or plate < PLATE_MIN_MM:
        return None
    after = before - _drill("THROUGH", c, axis, float(ext[k] + 4.0))
    if not _drill_ok(before, after):
        return None
    return after, {
        "kind": "THROUGH",
        "point": [round(float(x), 3) for x in c],
        "axis": [round(float(x), 3) for x in axis],
        "upAxis": "+" + "XYZ"[up],
        "diameterMm": THROUGH_DIAMETER_MM,
        "plateThicknessMm": round(plate, 3),
        "rimMm": round(float(rim_mm), 2),
        "hangTiltDeg": round(float(tilt_of[int(i)]), 2),
    }


def _through_hole(ctx):
    part, notes = ctx["part"], ctx["notes"]
    lo, hi = part.bounds
    ext = hi - lo
    k = int(np.argmin(ext))
    up = 1 if k == 2 else 2
    side = 3 - k - up
    r_hole = THROUGH_DIAMETER_MM / 2
    found = _plate_candidates(ctx, k, up, side, r_hole)
    if found is None or not len(found[0]):
        return None
    ids, mid, first, last, k_steps = found
    notes["throughCandidates"] = int(len(ids))
    w = part.center_mass - mid[ids]
    w[:, k] = 0
    tilt = np.degrees(
        np.arccos(
            np.clip(-w[:, up] / np.maximum(np.linalg.norm(w, axis=1), 1e-9), -1, 1)
        )
    )
    order = ids[_rank(tilt, mid[ids, up])]
    tilt_of = dict(zip(ids.tolist(), tilt.tolist()))
    rim_xy = np.concatenate(
        [_ring(r_hole + r, 16) for r in (0.4, 1.2, THROUGH_RIM_MM + 0.2)]
    )
    up_off = np.zeros(
        (len(np.arange(r_hole + VOXEL_MM, ext[up] + 2 * VOXEL_MM, VOXEL_MM)), 3)
    )
    up_off[:, up] = np.arange(r_hole + VOXEL_MM, ext[up] + 2 * VOXEL_MM, VOXEL_MM)
    in_plane = np.zeros((16, 3))
    in_plane[:, side], in_plane[:, up] = _ring(1.0, 16)[:, 0], _ring(1.0, 16)[:, 1]
    axis = np.zeros(3)
    axis[k] = 1.0
    # 판 좌표·격자 후보를 한데 묶어 도우미에 넘긴다
    g = {
        "k": k,
        "up": up,
        "side": side,
        "r_hole": r_hole,
        "lo": lo,
        "hi": hi,
        "ext": ext,
        "mid": mid,
        "first": first,
        "last": last,
        "k_steps": k_steps,
        "rim_xy": rim_xy,
        "up_off": up_off,
        "in_plane": in_plane,
        "axis": axis,
    }
    verified = 0
    for start in range(0, len(order), CHUNK):
        chunk = order[start : start + CHUNK]
        for j in _through_screen(ctx, g, chunk):
            if verified >= VERIFY_LIMIT:
                return None
            verified += 1
            drilled = _through_verify(ctx, g, chunk[j], tilt_of)
            if drilled is not None:
                return drilled
    return None


def keyring_hole(mesh, index):
    """Drill the keyring hole the shape allows (module docstring). OperationError when no spot
    has the flesh for it."""
    part, parts = _largest_part(mesh)
    ext = part.extents
    thin, longest = float(ext.min()), float(ext.max())
    flat = thin <= FLAT_RATIO * longest or thin <= FLAT_MM
    full_vox = mesh.voxelized(VOXEL_MM).fill()
    ctx = {
        "mesh": mesh,
        "part": part,
        "full_vox": full_vox,
        "part_vox": full_vox if parts == 1 else part.voxelized(VOXEL_MM).fill(),
        "before": to_manifold(mesh),
        "notes": {"parts": parts, "flat": flat},
    }
    found = _through_hole(ctx) if flat else None
    if found is None:
        found = _blind_hole(ctx)
    if found is None:
        raise OperationError(index, NO_SPOT)
    after, details = found
    return from_manifold(after), {**details, **ctx["notes"]}


def _side_offsets(axis, radius):
    """The axis line and four lines `radius` mm off it, as offsets."""
    axis = np.asarray(axis, float)
    side = np.cross(axis, [1.0, 0.0, 0.0] if abs(axis[0]) < 0.9 else [0.0, 1.0, 0.0])
    side /= np.linalg.norm(side)
    other = np.cross(axis, side)
    return [np.zeros(3)] + [radius * d for d in (side, -side, other, -other)]


def hole_open(mesh, detail):
    """Is the keyring hole still open: an eye pin hole at least KEEP_DEPTH_MM deep along its
    axis, a through hole with nothing of the body along its line and four lines around it.

    Only the axis of an eye pin hole is checked: the mouth sits on a sloped, remeshed surface,
    and lines 0.3 mm off the axis hit that surface itself (bundle 46: 4 of 9 open holes taken
    for closed, and drilling them again left walls of 0.29-0.5 mm)."""
    point = np.asarray(detail["point"], float)
    axis = np.asarray(detail["axis"], float)
    if detail["kind"] == "BLIND":
        hit = first_hit(mesh, point + [0.0, 0.0, 1.0], np.array([0.0, 0.0, -1.0]))
        return hit is None or hit - 1.0 >= KEEP_DEPTH_MM
    k = int(np.argmax(np.abs(axis)))
    for offset in _side_offsets(axis, detail["diameterMm"] / 4):
        origin = point + offset
        origin[k] = mesh.bounds[0][k] - 1.0
        if first_hit(mesh, origin, np.abs(axis)) is not None:
            return False
    return True


def keep_holes_open(mesh, details):
    """After the second grid pass (a remesh) a keyring hole can be partly filled in (bundle 40:
    the bridge 25 % blocked). Drill a closed one again at the same place; OperationError if it
    still is not open (MR !369 review). Marks `redrilled` on the detail it drilled again."""
    for detail in details:
        if detail["op"] != "KEYRING_HOLE" or hole_open(mesh, detail):
            continue
        length = float(mesh.extents.max() + 4.0)
        before = to_manifold(mesh)
        after = before - _drill(detail["kind"], detail["point"], detail["axis"], length)
        mesh = from_manifold(after)
        detail["redrilled"] = True
        if not hole_open(mesh, detail):
            raise OperationError(detail["index"], CLOSED)
    return mesh
