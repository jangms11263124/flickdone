"""Precise edits on a watertight mesh in millimetres: RESIZE, HOLE, KEYRING_LOOP.

Fields follow contract section 5. Booleans run in manifold3d, which needs a closed,
consistently wound input: run printable.make_printable first. Coordinates are the file's own,
+Z up; faces are named after the bounding box.
"""

import math

import numpy as np
import trimesh

from .limits import MAX_STL_FACES
from .printable import float32_clean

FACES = {  # face: (outward normal, u axis, v axis), contract 5.3
    "TOP": ((0, 0, 1), (1, 0, 0), (0, 1, 0)),
    "BOTTOM": ((0, 0, -1), (1, 0, 0), (0, -1, 0)),
    "FRONT": ((0, -1, 0), (1, 0, 0), (0, 0, 1)),
    "BACK": ((0, 1, 0), (-1, 0, 0), (0, 0, 1)),
    "RIGHT": ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
    "LEFT": ((-1, 0, 0), (0, -1, 0), (0, 0, 1)),
}


BLOCKED_OPENING_SHARE = 0.01  # share of the ring opening the body may touch
RING_LIFTS_MM = (0.0, 0.5, 1.0, 1.5)  # tried at each anchor before moving to the next


class OperationError(ValueError):
    """An operation that cannot be applied to this shape (failure OPERATION_FAILED)."""

    def __init__(self, index, message):
        super().__init__(message)
        self.index = index


def to_manifold(mesh):
    import manifold3d as m3d

    return m3d.Manifold(
        m3d.Mesh(
            vert_properties=np.asarray(mesh.vertices, np.float32),
            tri_verts=np.asarray(mesh.faces, np.uint32),
        )
    )


def from_manifold(solid):
    """trimesh view of a manifold3d result. process=False: the output already shares vertices,
    and trimesh's merge can weld touching vertices and make a closed result look open."""
    out = solid.to_mesh()
    return trimesh.Trimesh(
        np.asarray(out.vert_properties)[:, :3], np.asarray(out.tri_verts), process=False
    )


def segments_for(radius, tolerance=0.01):
    """Polygon sides so the chord deviates from the circle by at most `tolerance` mm."""
    if radius <= tolerance:
        return 32
    sides = math.ceil(math.pi / math.acos(1 - tolerance / radius))
    return int(min(256, max(32, sides)))


def face_frame(face):
    return tuple(np.array(x, dtype=float) for x in FACES[face])


def first_hit(mesh, origin, direction):
    """Distance along a ray to the first triangle it crosses (Moller-Trumbore), or None."""
    tri = mesh.triangles
    e1, e2 = tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
    p = np.cross(direction, e2)
    det = np.einsum("ij,ij->i", e1, p)
    ok = np.abs(det) > 1e-12
    inv = np.zeros_like(det)
    inv[ok] = 1.0 / det[ok]
    s = origin - tri[:, 0]
    u = np.einsum("ij,ij->i", s, p) * inv
    q = np.cross(s, e1)
    v = (q @ direction) * inv
    t = np.einsum("ij,ij->i", e2, q) * inv
    hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 0)
    return float(t[hit].min()) if hit.any() else None


def resize_factors(extents, op, index=None):
    axis = (
        int(np.argmax(extents)) if op["axis"] == "LONGEST" else "XYZ".index(op["axis"])
    )
    length = float(extents[axis])
    if not np.isfinite(length) or length <= 0:
        raise OperationError(
            index, f"{'XYZ'[axis]} 방향 길이가 0이라 크기를 맞출 수 없어요."
        )
    factor = op["targetMm"] / length
    if op.get("keepProportions", True):
        return axis, np.full(3, factor)
    return axis, np.where(np.arange(3) == axis, factor, 1.0)


def resize(mesh, op, index=None):
    axis, scale = resize_factors(mesh.extents, op, index)
    out = mesh.copy()
    out.apply_transform(np.diag([*scale, 1.0]))
    return out, {"axis": "XYZ"[axis], "factor": [round(float(s), 6) for s in scale]}


def hole(mesh, op, index):
    import manifold3d as m3d

    normal, u_axis, v_axis = face_frame(op.get("face", "TOP"))
    lo, hi = mesh.bounds
    offset = op.get("offsetMm") or {}
    start = (
        (lo + hi) / 2 + u_axis * offset.get("u", 0.0) + v_axis * offset.get("v", 0.0)
    )
    k = int(np.argmax(np.abs(normal)))
    start[k] = hi[k] if normal[k] > 0 else lo[k]
    start = start + normal * 1.0  # 1 mm outside the bounding box
    span = float(hi[k] - lo[k])
    if not op.get("through") and op["depthMm"] > span:
        raise OperationError(
            index, f"구멍 깊이가 그 방향 길이({span:.1f}mm)보다 깁니다."
        )
    entry = first_hit(mesh, start, -normal)
    if entry is None:
        raise OperationError(index, "이 위치에서는 구멍이 물체 표면에 닿지 않습니다.")
    radius = op["diameterMm"] / 2
    face_size = min(float(hi[i] - lo[i]) for i in range(3) if i != k)
    if op["diameterMm"] >= face_size:
        raise OperationError(
            index, f"구멍 지름이 그 면의 폭({face_size:.1f}mm)보다 작아야 합니다."
        )
    depth = span + 2.0 if op.get("through") else op["depthMm"]
    margin = 1.0
    height = (
        depth + entry + margin
    )  # from 1 mm above the start point to the hole bottom
    cutter = m3d.Manifold.cylinder(height, radius, radius, segments_for(radius))
    # the cylinder spans z in [0, height]; point it along -normal from just above `start`
    transform = trimesh.geometry.align_vectors([0, 0, 1], -normal)
    transform[:3, 3] = start + normal * margin
    before = to_manifold(mesh)
    after = before - cutter.transform(transform[:3, :4])
    if abs(after.volume() - before.volume()) < 1e-6:
        raise OperationError(index, "구멍이 물체를 지나가지 않습니다.")
    if len(after.decompose()) > len(before.decompose()):
        raise OperationError(
            index,
            "구멍 때문에 물체가 여러 조각으로 나뉩니다. 지름이나 위치를 바꿔 주세요.",
        )
    out = from_manifold(after)
    if not out.is_watertight:
        raise OperationError(
            index, "구멍 둘레의 벽이 너무 얇습니다. 지름이나 위치를 바꿔 주세요."
        )
    return out, {
        "entryDepthMm": round(entry - 1.0, 4),
        "segments": segments_for(radius),
        "axisPoint": [round(float(x), 4) for x in start - normal],
    }


def keyring_anchors(mesh, normal):
    """Where a ring goes: among upward-facing points in the top 10 % of the height, the one
    horizontally nearest the centre of mass (a head or stem rather than a wing tip; experiment
    bundle 23), then the highest point as a fallback."""
    heights = mesh.vertices @ normal
    top = float(heights.max())
    upward = (mesh.vertex_normals @ normal) > 0.5
    pool = mesh.vertices[upward & (heights >= top - 0.1 * float(np.ptp(heights)))]
    anchors = []
    if len(pool):
        offset = pool - mesh.center_mass
        sideways = offset - np.outer(offset @ normal, normal)
        anchors.append(pool[int(np.argmin(np.linalg.norm(sideways, axis=1)))])
    anchors.append(mesh.vertices[int(np.argmax(heights))])
    return anchors


def keyring_loop(mesh, op, index):
    """A flat ring standing on the chosen face, fused into the object.

    The hole axis runs along the thinner in-face extent so the ring lies in the plane of the
    object's broad side; the ring sinks one band width into the object.
    """
    import manifold3d as m3d

    normal, u_axis, v_axis = face_frame(op.get("face", "TOP"))
    hole_r = op.get("holeDiameterMm", 4.0) / 2
    band = op.get("bandThicknessMm", 2.0)
    outer_r = hole_r + band
    ext_u = float(np.ptp(mesh.vertices @ u_axis))
    ext_v = float(np.ptp(mesh.vertices @ v_axis))
    axis = v_axis if ext_v <= ext_u else u_axis
    opening = m3d.Manifold.cylinder(
        band * 2, hole_r, hole_r, segments_for(hole_r), center=True
    )
    ring = (
        m3d.Manifold.cylinder(
            band, outer_r, outer_r, segments_for(outer_r), center=True
        )
        - opening
    )
    before = to_manifold(mesh)
    pieces = len(before.decompose())
    # Lifts keep the ring overlapping the body (a lift below one band width).
    lifts = [lift for lift in RING_LIFTS_MM if lift < band]
    for anchor in keyring_anchors(mesh, normal):
        for lift in lifts:
            centre = anchor + normal * (outer_r - band + lift)
            transform = trimesh.geometry.align_vectors([0, 0, 1], axis)
            transform[:3, 3] = centre
            # A taller horn or ear beside the anchor can fill the opening; a ring nothing can
            # pass through is not a keyring (MR !125 review: 13.7 % blocked, reported as
            # success). Lifting the ring a little first keeps it on the head instead of
            # moving it to a wing tip (dragon sample: 5.4 % blocked at 0 mm, 0.8 % at 1 mm).
            blocked = (before ^ opening.transform(transform[:3, :4])).volume()
            if blocked > BLOCKED_OPENING_SHARE * opening.volume():
                continue
            joined = before + ring.transform(transform[:3, :4])
            if len(joined.decompose()) <= pieces:
                return from_manifold(joined), {
                    "ringCentre": [round(float(x), 4) for x in centre],
                    "holeAxis": [round(float(x), 3) for x in axis],
                    "outerDiameterMm": round(2 * outer_r, 3),
                    "liftMm": lift,
                }
    raise OperationError(
        index, "고리가 물체에 붙지 않거나 고리 구멍이 막힙니다. 고리 면을 바꿔 주세요."
    )


def apply_operations(mesh, operations, first_index=0):
    """Apply already validated operations in order. Returns (mesh, per-operation details).

    The mesh goes to float32 before and after every operation: manifold3d works in float32,
    and corners that a resize left a hair apart collapsed there into degenerate,
    self-intersecting faces the service's inspection could not repair (robot sample).
    """
    details = []
    mesh = float32_clean(mesh)
    for i, op in enumerate(operations, start=first_index):
        if op["op"] == "RESIZE":
            mesh, info = resize(mesh, op, i)
        elif op["op"] == "HOLE":
            mesh, info = hole(mesh, op, i)
        else:
            mesh, info = keyring_loop(mesh, op, i)
        mesh = float32_clean(mesh)
        details.append({"index": i, "op": op["op"], **info})
    if len(mesh.faces) > MAX_STL_FACES:
        raise OperationError(
            first_index + len(operations) - 1,
            "결과 STL이 업로드 상한 100MiB를 넘습니다.",
        )
    return mesh, details
