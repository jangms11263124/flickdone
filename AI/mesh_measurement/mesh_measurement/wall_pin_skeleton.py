"""Thin-region medial skeleton for the pin/wall split (D, bent pins).

The chord split (wall_pins.py) guesses a straight pin axis from one probe. A bent
pin has no straight axis, so this module looks at the whole thin region instead:

1. Candidate faces (a stored probe below pin_candidate_max_mm) are grouped by
   shared edges. Each group is one thin region; a box around it (margin twice the
   cutoff) also takes the body and the pin tip caps (whose probes run along the
   axis and are not candidates).
2. Every surface sample climbs the distance field (move away from the closest
   surface point while the distance grows, never further than that distance, so
   it stays inside the solid). Samples end on the medial axis with the inscribed
   radius: a pin's samples gather on its centreline, a plate's on its mid-sheet.
3. Medial points thinner than half the cutoff form a graph (overlapping balls).
   Sheet-like (2D) points, thick points and points touching the box are anchors.
4. A line-like (1D) component is a pin when it touches the anchors at exactly one
   small place (root), is a tree (no loop in its geodesic level-set graph), every
   other end is a capped free tip (a ray along the centreline hits the surface
   right away), it is long enough and its cross-sections across the centreline
   are round (the 265 chord ratio).
5. A candidate face is a pin face when its climbed samples are on pin centrelines
   (or in thick material), at least one on a pin. Anything unsure stays a wall.
"""

from collections import Counter
import itertools
import time

import networkx as nx

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree

# 아래 상수는 WallSettings가 아니라 설정 해시(wall_settings_hash)에 들어가지 않는다.
# 판정에 닿는 값을 바꾸면 WALL_VERSION이나 PIN_SPLIT_METHODS의 방법 이름을 함께 올린다.
R_CAP = 1.0  # climbing stops here: anything this thick is body
CLIMB_TOL = 0.0005  # mm, step size at which a climb has converged
CLIMB_ITERS = 80
PLANAR_RATIO = 0.1  # second / first principal spread above this = sheet (2D)
# A thin region estimated above SAMPLE_CAP / 2 samples (area / spacing^2) is a
# wide sheet, not a pin: it stays a wall without sampling (v1: 1,500,000, which
# let a 50 mm 0.5 plate take 1.5 GB). Stricter only: its faces keep their values.
SAMPLE_CAP = 100_000
GRID_CAP = 400_000  # body grid points per region box
BODY_SPACING = 0.1  # mm between body samples (thick balls are large)
CHORD_DIRECTIONS = 8
BATCH_SAMPLES = 200_000  # estimated thin samples per batch of regions (memory bound)
CHUNK = 4096  # query points per neighbourhood chunk (memory bound)
GRID_BATCH = 100_000  # body grid points per closest-point call
CLIMB_BATCH = 100_000  # samples climbed together
FAST_POINTS = 40_000  # thin medial points of one region judged in one piece


def _closest(scene, points):
    """(closest surface point, its face id, distance) in mm."""
    o3d = scene.backend
    query = ((points - scene.center) / scene.scale).astype(np.float32)
    out = scene.scene.compute_closest_points(o3d.core.Tensor(query))
    q = out["points"].numpy().astype(np.float64) * scene.scale + scene.center
    faces = out["primitive_ids"].numpy().astype(np.int64)
    return q, faces, np.linalg.norm(points - q, axis=1)


def _first_hit(scene, origins, directions):
    o3d = scene.backend
    rays = np.hstack(((origins - scene.center) / scene.scale, directions))
    hits = scene.scene.cast_rays(o3d.core.Tensor(rays.astype(np.float32)))
    return hits["t_hit"].numpy().astype(np.float64) * scene.scale


def climb(scene, starts, check_time=None):
    """Distance-field ascent. Returns (centre, radius, converged)."""
    c = np.asarray(starts, dtype=np.float64).copy()
    q, _, d = _closest(scene, c)
    step = d.copy()
    done = np.zeros(len(c), dtype=bool)
    for it in range(CLIMB_ITERS):
        active = np.flatnonzero(~done)
        if not len(active):
            break
        if check_time is not None and it % 8 == 0:
            check_time()
        ca, qa, da = c[active], q[active], d[active]
        u = (ca - qa) / np.maximum(da, 1e-12)[:, None]
        s = np.minimum(step[active], da)  # stay inside the empty ball
        c2 = ca + u * s[:, None]
        q2, _, d2 = _closest(scene, c2)
        up = d2 > da + 1e-7
        c[active] = np.where(up[:, None], c2, ca)
        q[active] = np.where(up[:, None], q2, qa)
        d[active] = np.where(up, d2, da)
        step[active] = np.where(up, s * 1.5, s * 0.5)
        done[active] = (step[active] < CLIMB_TOL) | (d[active] >= R_CAP)
    return c, d, done


def sample_triangles(triangles, spacing):
    """Points on each triangle, rows along its longest edge, both <= spacing apart.

    Returns (points, triangle index). Long thin triangles get one row of points
    along their length, so a coarse pin side still gives a dense centreline.
    """
    tri = np.asarray(triangles, dtype=np.float64)
    if not len(tri):
        return np.zeros((0, 3)), np.zeros(0, dtype=np.int64)
    edges = np.stack(
        [np.linalg.norm(tri[:, (k + 1) % 3] - tri[:, k], axis=1) for k in range(3)], 1
    )
    k = np.argmax(edges, axis=1)
    idx = np.arange(len(tri))
    a = tri[idx, k]
    b = tri[idx, (k + 1) % 3]
    c = tri[idx, (k + 2) % 3]
    length = edges[idx, k]
    area = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)
    height = 2 * area / np.maximum(length, 1e-12)
    rows = np.maximum(1, np.ceil(height / spacing).astype(np.int64))
    row_tri = np.repeat(idx, rows)
    row_k = np.arange(len(row_tri)) - np.repeat(np.cumsum(rows) - rows, rows)
    # rows sit toward the long edge (a quarter step in), so one row on a sliver
    # still covers three quarters of its length
    t = (row_k + 0.25) / rows[row_tri]
    start = a[row_tri] + t[:, None] * (c[row_tri] - a[row_tri])
    stop = b[row_tri] + t[:, None] * (c[row_tri] - b[row_tri])
    seg = length[row_tri] * (1 - t)
    per = np.maximum(1, np.ceil(seg / spacing).astype(np.int64))
    pt_row = np.repeat(np.arange(len(row_tri)), per)
    pt_k = np.arange(len(pt_row)) - np.repeat(np.cumsum(per) - per, per)
    s = (pt_k + 0.5) / per[pt_row]
    points = start[pt_row] + s[:, None] * (stop[pt_row] - start[pt_row])
    return points, row_tri[pt_row]


def _components(n, i, j):
    if n == 0:
        return 0, np.zeros(0, dtype=np.int64)
    graph = coo_matrix((np.ones(len(i)), (i, j)), shape=(n, n))
    return connected_components(graph, directed=False)


def _ball_lists(tree, points, radius, chunk=CHUNK):
    """(i, j) index arrays: tree points j within radius[i] of query point i, chunked
    so that the neighbour lists of a large sheet never sit in memory at once."""
    for a in range(0, len(points), chunk):
        hits = tree.query_ball_point(
            points[a : a + chunk], radius[a : a + chunk], return_sorted=False
        )
        sizes = np.fromiter((len(h) for h in hits), dtype=np.int64, count=len(hits))
        total = int(sizes.sum())
        if not total:
            continue
        i = np.repeat(np.arange(a, a + len(hits)), sizes)
        j = np.fromiter(
            itertools.chain.from_iterable(hits), dtype=np.int64, count=total
        )
        yield i, j


def _overlap_pairs(tree, c, r):
    """Pairs (i < j) whose balls overlap (|ci - cj| < ri + rj)."""
    if len(c) <= FAST_POINTS:
        pairs = tree.query_pairs(2 * float(r.max()), output_type="ndarray")
        if len(pairs):
            gap = np.linalg.norm(c[pairs[:, 0]] - c[pairs[:, 1]], axis=1)
            pairs = pairs[gap < r[pairs[:, 0]] + r[pairs[:, 1]]]
        return pairs.reshape(-1, 2)
    parts = []
    for i, j in _ball_lists(tree, c, r + float(r.max())):
        keep = j > i
        i, j = i[keep], j[keep]
        gap = np.linalg.norm(c[i] - c[j], axis=1)
        sel = gap < r[i] + r[j]
        parts.append(np.stack([i[sel], j[sel]], 1))
    return np.concatenate(parts) if parts else np.zeros((0, 2), dtype=np.int64)


def _spread(tree, c, rho):
    """Principal spreads (ascending) and size of each point's neighbourhood
    (points closer than both radii, itself included), computed in chunks."""
    n = len(c)
    if n <= FAST_POINTS:
        return _spread_small(tree, c, rho)
    spread = np.zeros((n, 3))
    count = np.zeros(n)
    for i, j in _ball_lists(tree, c, rho):
        gap = np.linalg.norm(c[i] - c[j], axis=1)
        sel = gap < np.minimum(rho[i], rho[j])
        i, j = i[sel], j[sel]
        lo = int(i.min())
        k = i - lo
        m = int(k.max()) + 1
        cnt = np.bincount(k, minlength=m).astype(np.float64)
        p = c[j]
        mean = (
            np.stack([np.bincount(k, p[:, d], m) for d in range(3)], 1) / cnt[:, None]
        )
        outer = (
            np.stack(
                [
                    np.bincount(k, p[:, d] * p[:, e], m)
                    for d in range(3)
                    for e in range(3)
                ],
                1,
            ).reshape(m, 3, 3)
            / cnt[:, None, None]
        )
        cov = outer - mean[:, :, None] * mean[:, None, :]
        spread[lo : lo + m] = np.linalg.eigvalsh(cov)
        count[lo : lo + m] = cnt
    return spread, count


def _spread_small(tree, c, rho):
    """Same as _spread in one piece (small regions: fast C pair search)."""
    n = len(c)
    near = tree.query_pairs(float(rho.max()), output_type="ndarray")
    if len(near):
        gap = np.linalg.norm(c[near[:, 0]] - c[near[:, 1]], axis=1)
        near = near[gap < np.minimum(rho[near[:, 0]], rho[near[:, 1]])]
    near = near.reshape(-1, 2)
    i = np.concatenate([near[:, 0], near[:, 1], np.arange(n)])
    j = np.concatenate([near[:, 1], near[:, 0], np.arange(n)])
    adj = coo_matrix((np.ones(len(i)), (i, j)), shape=(n, n)).tocsr()
    count = np.asarray(adj.sum(axis=1)).ravel()
    mean = adj @ c / count[:, None]
    outer = (c[:, :, None] * c[:, None, :]).reshape(n, 9)
    cov = (adj @ outer / count[:, None]).reshape(n, 3, 3)
    cov -= mean[:, :, None] * mean[:, None, :]
    return np.linalg.eigvalsh(cov), count


def _group_extent(points, group, n):
    """Bounding-box diagonal of each group."""
    lo = np.full((n, 3), np.inf)
    hi = np.full((n, 3), -np.inf)
    np.minimum.at(lo, group, points)
    np.maximum.at(hi, group, points)
    return np.linalg.norm(hi - lo, axis=1)


def _group_median(values, group, n):
    """Median (upper middle) of each group."""
    order = np.lexsort((values, group))
    counts = np.bincount(group, minlength=n)
    starts = np.cumsum(counts) - counts
    return values[order[starts + counts // 2]]


class SkeletonClassifier:
    """Lazy per-region classification of candidate faces (see module docstring)."""

    def __init__(self, mesh, scene, settings, face_ids, values, check_time):
        self.mesh = mesh
        # read the trimesh caches once: every access re-hashes the mesh
        self.triangles = np.asarray(mesh.triangles)
        self.normals = np.asarray(mesh.face_normals)
        self.scene = scene
        self.settings = settings
        self.check_time = check_time
        self.thin_radius = settings.pin_candidate_max_mm / 2
        faces, inverse = np.unique(
            np.asarray(face_ids, dtype=np.int64), return_inverse=True
        )
        least = np.full(len(faces), np.inf)
        np.minimum.at(least, inverse, np.asarray(values, dtype=np.float64))
        self.faces = faces
        self.least = least
        self.index = {int(f): k for k, f in enumerate(faces)}
        self.region = self._regions()
        self._plan_regions()
        self.decided = {}  # face -> (pin, width or None, point or None)
        self.sampled = 0
        self.stats = {"regions": 0, "pinRegions": 0, "skipped": 0}
        self.reasons = Counter()  # per 1D component: PIN or why not (diagnostic)
        self.seconds = Counter()  # per stage (diagnostic)

    def _regions(self):
        tri = np.asarray(self.mesh.faces)[self.faces]  # once per mesh
        edges = np.sort(
            np.stack([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]], 1), 2
        )
        edges = edges.reshape(-1, 2)
        owner = np.repeat(np.arange(len(self.faces)), 3)
        _, key = np.unique(edges, axis=0, return_inverse=True)
        order = np.argsort(key, kind="stable")
        key, owner = key[order], owner[order]
        same = key[1:] == key[:-1]
        _, labels = _components(len(self.faces), owner[1:][same], owner[:-1][same])
        return labels

    def _plan_regions(self):
        """Per region: members, sample spacing, estimated thin samples, order."""
        count = int(self.region.max()) + 1 if len(self.region) else 0
        order = np.argsort(self.region, kind="stable")
        stops = np.cumsum(np.bincount(self.region, minlength=count))
        starts = stops - np.bincount(self.region, minlength=count)
        self.members = [order[a:b] for a, b in zip(starts, stops)]
        least = np.full(count, np.inf)
        np.minimum.at(least, self.region, self.least)
        self.spacing = np.clip(least / 2, 0.03, 0.15)
        tri = self.triangles[self.faces]
        area = 0.5 * np.linalg.norm(
            np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1
        )
        self.estimate = np.bincount(self.region, area, count) / self.spacing**2
        self.order = np.argsort(least, kind="stable")  # first_wall's visiting order
        self.done = np.zeros(count, dtype=bool)

    def is_pin(self, face):
        face = int(face)
        k = self.index.get(face)
        if k is None:
            return False
        if face not in self.decided:
            self._classify_batch(int(self.region[k]))
        return self.decided[face][0]

    # ------------------------------------------------------------------
    def _classify_batch(self, first):
        """Classify this region together with the next undecided ones (in the
        order first_wall visits them) up to BATCH_SAMPLES estimated samples.

        Regions are judged independently (separate thin components); batching
        only shares the climbs and the body samples of overlapping boxes, which
        in a pin forest are the same base surface seen from every pin.
        """
        self.check_time()
        batch = [first]
        budget = self.estimate[first]
        for g in self.order:
            if g == first or self.done[g]:
                continue
            if budget + self.estimate[g] > BATCH_SAMPLES:
                break
            batch.append(int(g))
            budget += self.estimate[g]
        tick = time.perf_counter()
        thin, owners, spacing, boxes, box_of, box_region = [], [], [], [], [], []
        for g in batch:
            self.done[g] = True
            self.stats["regions"] += 1
            members = self.members[g]
            if self.estimate[g] * 2 > SAMPLE_CAP:
                self.stats["skipped"] += 1
                self._wall(members)
                continue
            faces = self.faces[members]
            triangles = self.triangles[faces]
            pts, owner = sample_triangles(triangles, self.spacing[g])
            margin = 2 * self.settings.pin_candidate_max_mm
            lo = triangles.reshape(-1, 3).min(0) - margin
            hi = triangles.reshape(-1, 3).max(0) + margin
            thin.append(pts)
            owners.append(faces[owner])
            spacing.append(np.full(len(pts), self.spacing[g]))
            box_of.append(np.full(len(pts), len(boxes)))
            boxes.append((lo, hi, self.spacing[g]))
            box_region.append(g)
        if not boxes:
            return
        body_pts, body_face, body_box = self._body_samples(boxes)
        tick = self._lap("sample", tick)
        n_thin = sum(len(t) for t in thin)
        points = np.vstack(thin + [body_pts])
        owner_face = np.concatenate(owners + [body_face])
        box_id = np.concatenate(box_of + [body_box]).astype(np.int64)
        point_spacing = np.array([sp for _, _, sp in boxes])[box_id]
        from_region = np.zeros(len(points), dtype=bool)
        from_region[:n_thin] = True
        starts = (
            points
            - self.normals[owner_face] * np.minimum(0.2 * point_spacing, 0.005)[:, None]
        )
        self.sampled += len(points)
        parts = [
            climb(self.scene, starts[a : a + CLIMB_BATCH], self.check_time)
            for a in range(0, len(starts), CLIMB_BATCH)
        ]  # in pieces: the climb keeps several arrays per point
        centre = np.vstack([p[0] for p in parts])
        radius = np.concatenate([p[1] for p in parts])
        ok = np.concatenate([p[2] for p in parts])
        tick = self._lap("climb", tick)
        # judge each region on its own samples plus the body samples in its box
        body = np.arange(n_thin, len(points))
        body = body[np.argsort(points[body, 0], kind="stable")]
        body_x = points[body, 0]
        start = 0
        for k, (lo, hi, sp) in enumerate(boxes):
            self.check_time()
            stop = start + len(thin[k])
            near = body[
                np.searchsorted(body_x, lo[0]) : np.searchsorted(body_x, hi[0], "right")
            ]
            inside = np.sort(
                near[np.all((points[near] >= lo) & (points[near] <= hi), axis=1)]
            )
            idx = np.concatenate([np.arange(start, stop), inside])
            start = stop
            label, width, where = self._judge(
                centre[idx],
                radius[idx],
                ok[idx],
                np.broadcast_to(lo, (len(idx), 3)),
                np.broadcast_to(hi, (len(idx), 3)),
                np.full(len(idx), sp),
                from_region[idx],
            )
            self._decide_faces(
                self.faces[self.members[box_region[k]]],
                owner_face[idx],
                from_region[idx] & ok[idx],
                label,
                width,
                where,
            )
        tick = self._lap("judge", tick)

    def _wall(self, members):
        for m in members:
            self.decided[int(self.faces[m])] = (False, None, None)

    def _lap(self, stage, tick):
        now = time.perf_counter()
        self.seconds[stage] += now - tick
        return now

    def _decide_faces(self, region_faces, owner_face, usable, label, width, where):
        """A face is a pin face when its own climbed samples include a pin
        centreline and the rest are pin, thick body or stray points."""
        for face in region_faces:
            self.decided[int(face)] = (False, None, None)
        rows = np.flatnonzero(usable)
        if not len(rows):
            return
        faces, slot = np.unique(owner_face[rows], return_inverse=True)
        lab = label[rows]
        pins = np.bincount(slot, weights=lab >= 0, minlength=len(faces))
        walls = np.bincount(slot, weights=lab == -1, minlength=len(faces))
        sample_width = np.array([width.get(int(k), np.inf) for k in lab])
        order = np.lexsort((sample_width, slot))  # per face, thinnest pin first
        first = order[np.searchsorted(slot[order], np.arange(len(faces)))]
        chosen = np.flatnonzero((pins > 0) & (walls == 0))
        for i in chosen:
            k = int(lab[first[i]])
            self.decided[int(faces[i])] = (True, width[k], where[k])
        # A small root face can have every sample climb into the body (no pin
        # sample of its own). Like the 265 weak-probe rule it joins the pin only
        # through an edge-adjacent pin face; a face with any wall sample never does.
        # Such faces may form a short band, so the rule repeats over them.
        pending = {int(faces[i]) for i in np.flatnonzero((pins == 0) & (walls == 0))}
        if len(chosen) and pending:
            self._join_pin_neighbours(faces, pending)
        if len(chosen):
            self.stats["pinRegions"] += 1

    def _join_pin_neighbours(self, faces, pending):
        neighbours = self._edge_neighbours(faces)
        grown = True
        while grown:
            grown = False
            for face in sorted(pending):
                joined = self._pin_neighbour(neighbours.get(face, ()))
                if joined is not None:
                    self.decided[face] = joined
                    pending.discard(face)
                    grown = True

    def _pin_neighbour(self, neighbours):
        """(True, width, point) of the first edge-adjacent pin face, else None."""
        for j in neighbours:
            pin, w, p = self.decided.get(j, (False, None, None))
            if pin:
                return (True, w, p)
        return None

    def _edge_neighbours(self, faces):
        """face -> faces sharing an edge with it (among the given faces)."""
        tri = np.asarray(self.mesh.faces)[faces]
        edges = np.sort(
            np.stack([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]], 1), 2
        )
        owner = np.repeat(np.asarray(faces), 3)
        _, key = np.unique(edges.reshape(-1, 2), axis=0, return_inverse=True)
        order = np.argsort(key, kind="stable")
        key, owner = key[order], owner[order]
        out = {}
        for a, b in zip(
            owner[:-1][key[1:] == key[:-1]], owner[1:][key[1:] == key[:-1]]
        ):
            out.setdefault(int(a), []).append(int(b))
            out.setdefault(int(b), []).append(int(a))
        return out

    def _body_samples(self, boxes):
        """Surface points in each box (closest points of a grid), 0.1 mm apart,
        shared by overlapping boxes. Returns (points, face ids, box index).

        Faces of the regions are sampled densely elsewhere; faces of other thin
        regions (a neighbouring pin) are left out: they are not edge-connected to
        this one, so only thick material lies between them.
        """
        found = []
        grids, owner, size = [], [], 0
        for k, (lo, hi, _) in enumerate(boxes):
            extent = hi - lo
            step = max(0.2, float(np.cbrt(np.prod(extent) / GRID_CAP)))
            axes = [np.arange(lo[i], hi[i] + step / 2, step) for i in range(3)]
            grid = np.stack(np.meshgrid(*axes, indexing="ij"), -1).reshape(-1, 3)
            grids.append(grid)
            owner.append(np.full(len(grid), k))
            size += len(grid)
            if size >= GRID_BATCH or k == len(boxes) - 1:
                found.append(
                    self._grid_hits(np.vstack(grids), np.concatenate(owner), boxes)
                )
                grids, owner, size = [], [], 0
                if len(found) > 4:  # keep only distinct points as we go
                    found = [self._distinct(found)]
        return self._distinct(found)

    @staticmethod
    def _distinct(found):
        """Join (points, faces, box) parts, one point per BODY_SPACING cell."""
        q = np.vstack([f[0] for f in found])
        faces = np.concatenate([f[1] for f in found])
        box = np.concatenate([f[2] for f in found])
        _, first = np.unique(
            np.round(q / BODY_SPACING).astype(np.int64), axis=0, return_index=True
        )
        first.sort()
        return q[first], faces[first], box[first]

    def _grid_hits(self, grid, box, boxes):
        q, faces, _ = _closest(self.scene, grid)
        lo = np.array([b[0] for b in boxes])[box]
        hi = np.array([b[1] for b in boxes])[box]
        keep = np.all((q >= lo) & (q <= hi), axis=1) & ~np.isin(faces, self.faces)
        return q[keep], faces[keep], box[keep]

    def _judge(self, centre, radius, ok, lo, hi, spacing, from_region):
        """label per sample: >=0 pin component id, -1 wall/unknown, -2 thick body,
        -3 stray point (fewer than four medial points).

        lo, hi, spacing are per sample: the box and sample spacing of the region
        the sample was taken for."""
        n = len(centre)
        label = np.full(n, -1, dtype=np.int64)
        thick = ok & (radius >= self.thin_radius)
        label[thick] = -2
        thin = np.flatnonzero(ok & ~thick)
        width, where = {}, {}
        if not len(thin):
            return label, width, where
        # every sample of one pin climbs to the same centreline (a 24-sided pin
        # puts ~24 samples on each spot): merge medial points closer than half a
        # sample spacing into one (centroid, mean radius) before the graph work,
        # and give every sample its merged point's label at the end
        key = np.floor(centre[thin] / (0.5 * spacing[thin])[:, None]).astype(np.int64)
        _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
        inv = inv.ravel()
        m = len(first)
        size = np.bincount(inv, minlength=m)
        c = np.stack([np.bincount(inv, centre[thin][:, d], m) for d in range(3)], 1)
        c /= size[:, None]
        r = np.bincount(inv, radius[thin], m) / size
        sp = spacing[thin][first]
        rep_lo, rep_hi = lo[thin][first], hi[thin][first]
        rep_from = np.bincount(inv, from_region[thin], m) > 0
        rep_label = np.full(m, -1, dtype=np.int64)
        tree = cKDTree(c)
        pairs = _overlap_pairs(tree, c, r)
        # neighbourhood spread for the 1D/2D test (radius 3r, at least 2.5 spacings)
        rho = np.maximum(3 * r, 2.5 * sp)
        spread, count = _spread(tree, c, rho)
        planar = (count >= 6) & (spread[:, 1] > PLANAR_RATIO * spread[:, 2])
        planar = self._real_sheets(c, r, pairs, planar)
        boundary = np.any(
            (c - r[:, None] <= rep_lo + 1e-6) | (c + r[:, None] >= rep_hi - 1e-6),
            axis=1,
        )
        anchor_thin = planar | boundary
        # anchors: thick body balls and sheet/boundary thin balls
        anchors_c = np.vstack([centre[thick], c[anchor_thin]])
        anchors_r = np.concatenate([radius[thick], r[anchor_thin]])
        line = np.flatnonzero(~anchor_thin)
        if not len(line):
            return label, width, where  # thin samples stay -1 (wall/unknown)
        lmap = -np.ones(len(c), dtype=np.int64)
        lmap[line] = np.arange(len(line))
        keep = (
            (lmap[pairs[:, 0]] >= 0) & (lmap[pairs[:, 1]] >= 0)
            if len(pairs)
            else np.zeros(0, bool)
        )
        lp = lmap[pairs[keep]] if len(pairs) else np.zeros((0, 2), dtype=np.int64)
        ncomp, comp = _components(len(line), lp[:, 0], lp[:, 1])
        lc, lr, lsp = c[line], r[line], sp[line]
        contact = _anchor_contact(anchors_c, anchors_r, lc, lr)
        local_region = rep_from[line]
        order = np.argsort(comp, kind="stable")
        stops = np.cumsum(np.bincount(comp, minlength=ncomp))
        for k in range(ncomp):
            self.check_time()
            idx = order[(stops[k - 1] if k else 0) : stops[k]]
            if not local_region[idx].any():
                continue  # another thin part seen through the box only
            if len(idx) < 4:
                # a few stray medial points (a climb that stopped on a corner
                # ridge): no shape of its own, so it neither makes nor vetoes a pin
                rep_label[line[idx]] = -3
                self.reasons["TOO_FEW"] += 1
                continue
            result = self._pin_component(
                idx, lc, lr, lp, contact, float(lsp[idx].max())
            )
            if result is None:
                continue
            width[k], where[k] = result
            rep_label[line[idx]] = k
        label[thin] = rep_label[inv]
        return label, width, where

    @staticmethod
    def _real_sheets(c, r, pairs, planar):
        """Keep only sheet pieces wider than 3x their thickness.

        A flat pin end (and a pin root) has a small cone-shaped medial sheet of
        about one radius; that is part of the pin, not a plate.
        """
        idx = np.flatnonzero(planar)
        if not len(idx):
            return planar
        if not len(pairs):
            return np.zeros_like(planar)  # isolated points are no sheet
        local = -np.ones(len(c), dtype=np.int64)
        local[idx] = np.arange(len(idx))
        sel = (local[pairs[:, 0]] >= 0) & (local[pairs[:, 1]] >= 0)
        _, comp = _components(len(idx), local[pairs[sel, 0]], local[pairs[sel, 1]])
        n = int(comp.max()) + 1
        extent = _group_extent(c[idx], comp, n)
        small = extent <= 3 * 2 * _group_median(r[idx], comp, n)
        keep = planar.copy()
        keep[idx[small[comp]]] = False
        return keep

    def _pin_component(self, idx, lc, lr, lp, contact, spacing):
        """(width, point) when this 1D component is a pin, else None.

        Ends of the centreline are found from a geodesic double sweep. An end is
        attached when a ray along the centreline runs on inside the material (root
        into the body, a sample gap) or its balls touch an anchor; otherwise the
        surface closes right away and it is a capped free tip. A pin has exactly
        one attached end.
        """
        try:
            return self._measure_pin(idx, lc, lr, lp, contact, spacing)
        except _Rejected as exc:
            return self._reject(exc.reason)

    def _measure_pin(self, idx, lc, lr, lp, contact, spacing):
        ratio = self.settings.pin_width_ratio
        local = -np.ones(len(lc), dtype=np.int64)
        local[idx] = np.arange(len(idx))
        sel = (local[lp[:, 0]] >= 0) & (local[lp[:, 1]] >= 0)
        a, b = local[lp[sel, 0]], local[lp[sel, 1]]
        pts, rad, touch = lc[idx], lr[idx], contact[idx]
        w = np.linalg.norm(pts[a] - pts[b], axis=1)
        graph = coo_matrix((w, (a, b)), shape=(len(idx), len(idx))).tocsr()
        thickness = 2 * float(np.median(rad))
        first = dijkstra(graph, directed=False, indices=0)
        if not np.all(np.isfinite(first)):
            raise _Rejected("DISCONNECTED")
        start = int(np.argmax(first))
        geo = dijkstra(graph, directed=False, indices=start)
        # geodesic level sets -> node graph (a coarse centreline)
        bin_w = max(thickness, 1.5 * spacing)
        node, count, tree = _centreline_tree(a, b, geo, bin_w, len(idx))
        node_centre = np.zeros((count, 3))
        np.add.at(node_centre, node, pts)
        node_centre /= np.maximum(np.bincount(node, minlength=count), 1)[:, None]
        ends, tips, axes, touched = _end_axes(
            tree, node, count, node_centre, start, geo, touch
        )
        hits = _first_hit(
            self.scene, pts[tips], np.asarray(axes)
        )  # one cast for all ends
        root_node, root_tip, free = _root_end(ends, tips, hits, touched, rad, spacing)
        from_root = dijkstra(graph, directed=False, indices=root_tip)
        reach = ratio * thickness + 2 * spacing
        if np.any(touch & (from_root > reach)):
            raise _Rejected("SIDE_CONTACT")  # touches body/sheet away from root
        if float(from_root.max()) < 2 * thickness:
            raise _Rejected("SHORT")
        adjacency = {v: list(tree.neighbors(v)) for v in range(count)}
        node_root = np.full(count, np.inf)
        np.minimum.at(node_root, node, from_root)
        inner = _inner_nodes(
            count,
            adjacency,
            {root_node},
            [v for v, _ in free],
            node_root,
            reach + 3 * thickness,
        )
        widths, points = self._chord_widths(inner, adjacency, node_centre, ratio)
        if not widths:
            raise _Rejected("NO_INNER")
        _add_tip_widths(graph, free, thickness, rad, pts, widths, points)
        best = int(np.argmin(widths))
        self.reasons["PIN"] += 1
        return widths[best], np.asarray(points[best]).tolist()

    def _chord_widths(self, inner, adjacency, node_centre, ratio):
        widths, points = [], []
        origins, dirs = [], []
        ang = np.pi * np.arange(CHORD_DIRECTIONS) / CHORD_DIRECTIONS
        for v in inner:
            cut = _cross_section(node_centre, adjacency[v], v, ang)
            if cut is None:
                continue
            dirs.append(cut[0])
            origins.append(cut[1])
        if origins:  # every cut of this centreline in two casts
            o, d = np.vstack(origins), np.vstack(dirs)
            chords = (
                _first_hit(self.scene, o, d) + _first_hit(self.scene, o, -d)
            ).reshape(-1, CHORD_DIRECTIONS)
            for chord, origin in zip(chords, origins):
                if not np.all(np.isfinite(chord)) or chord.min() <= 0:
                    raise _Rejected("CHORD_MISS")
                if chord.max() > ratio * chord.min():
                    raise _Rejected("FLAT")
                widths.append(float(chord.min()))
                points.append(origin[0])
        return widths, points

    @staticmethod
    def _contract(node, merged, edges):
        """Relabel nodes after merging short loops; returns (node, count, edges)."""
        root = list(merged)
        for v in range(len(root)):  # follow chains of merges
            while root[root[v]] != root[v]:
                root[v] = root[root[v]]
        _, label = np.unique(np.asarray(root), return_inverse=True)
        node = label[node]
        e = label[edges] if len(edges) else edges
        if len(e):
            e = e[e[:, 0] != e[:, 1]]
            e = np.unique(np.sort(e, 1), axis=0) if len(e) else e
        return node, int(label.max()) + 1, e

    def _reject(self, reason):
        self.reasons[reason] += 1
        return None


def _anchor_contact(anchors_c, anchors_r, lc, lr):
    """True for every line ball that touches an anchor (thick body or sheet) ball."""
    contact = np.zeros(len(lc), dtype=bool)
    if len(anchors_c):
        atree = cKDTree(anchors_c)
        amax = float(anchors_r.max())
        for i, j in _ball_lists(atree, lc, lr + amax):
            touch = np.linalg.norm(anchors_c[j] - lc[i], axis=1) < anchors_r[j] + lr[i]
            contact[i[touch]] = True
    return contact


class _Rejected(Exception):
    """This 1D component is not a pin; SkeletonClassifier._reject counts reason."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def _node_graph(count, edges):
    tree = nx.Graph()
    tree.add_nodes_from(range(count))
    tree.add_edges_from(edges.tolist())
    return tree


def _centreline_tree(a, b, geo, bin_w, n):
    """Level-set nodes of one component; short loops merged into one node."""
    level = np.floor(geo / bin_w).astype(np.int64)
    same = level[a] == level[b]
    _, node = _components(n, a[same], b[same])
    count = node.max() + 1
    cross = ~same
    na, nb = node[a[cross]], node[b[cross]]
    edges = (
        np.unique(np.sort(np.stack([na, nb], 1), 1), axis=0)
        if len(na)
        else np.zeros((0, 2), dtype=np.int64)
    )
    node_level = np.zeros(count, dtype=np.int64)
    node_level[node] = level
    tree = _node_graph(count, edges)
    merged = list(range(count))
    for cycle in nx.cycle_basis(tree):
        span = node_level[cycle].max() - node_level[cycle].min()
        if span >= 3:
            raise _Rejected("LOOP")  # ring or closed handle
        for v in cycle:  # a short loop from uneven level sets: one node
            merged[v] = min(cycle)
    if any(merged[v] != v for v in range(count)):
        node, count, edges = SkeletonClassifier._contract(node, merged, edges)
        tree = _node_graph(count, edges)
        if nx.cycle_basis(tree):
            raise _Rejected("LOOP")
    if count < 2:
        raise _Rejected("SHORT")
    return node, count, tree


def _end_axes(tree, node, count, node_centre, start, geo, touch):
    """Tip sample, outward axis and anchor contact of every centreline end."""
    ends = [v for v in range(count) if tree.degree(v) <= 1]
    tips, axes, touched = [], [], []
    for v in ends:
        members = np.flatnonzero(node == v)
        tips.append(start if node[start] == v else members[np.argmax(geo[members])])
        nbrs = list(tree.neighbors(v))
        if not nbrs:
            raise _Rejected("TIP_ALONE")
        axis = node_centre[v] - node_centre[nbrs[0]]
        norm = np.linalg.norm(axis)
        if norm <= 0:
            raise _Rejected("TIP_AXIS")
        axes.append(axis / norm)
        touched.append(bool(touch[members].any()))
    return ends, np.asarray(tips, dtype=np.int64), axes, touched


def _root_end(ends, tips, hits, touched, rad, spacing):
    """A pin has exactly one attached end (its root) and at least one free tip."""
    attached, free = [], []
    for v, tip, hit, t in zip(ends, tips, hits, touched):
        capped = np.isfinite(hit) and hit <= 2.5 * rad[tip] + 2 * spacing
        (free if capped and not t else attached).append((v, int(tip)))
    if len(attached) != 1 or not free:
        raise _Rejected(f"ATTACHED_{min(len(attached), 3)}")
    root_node, root_tip = attached[0]
    return root_node, root_tip, free


def _inner_nodes(count, adjacency, root_nodes, leaves, node_root, skip):
    """Plain centreline nodes for the roundness test.

    roundness across the centreline (265 chord ratio) on plain centreline
    nodes: not an end, not a branch point or next to one (its tangent would
    point into the fork), and away from the root, where a cut across a
    leaning pin also runs into the body it stands on
    """
    plain_nodes = [
        v
        for v in range(count)
        if v not in root_nodes
        and v not in leaves
        and len(adjacency[v]) == 2
        and all(len(adjacency[u]) <= 2 for u in adjacency[v])
    ]
    inner = [v for v in plain_nodes if node_root[v] >= skip]
    if not inner:  # short pin: test the plain node farthest from the root
        inner = [max(plain_nodes, key=lambda v: node_root[v])] if plain_nodes else []
    return inner


def _cross_section(node_centre, nbrs, v, ang):
    """(directions, origins) of the cut across node v, or None without a tangent."""
    tangent = node_centre[nbrs[1]] - node_centre[nbrs[0]]
    tn = np.linalg.norm(tangent)
    if tn <= 0:
        return None
    tangent /= tn
    helper = np.array([1.0, 0, 0]) if abs(tangent[0]) < 0.9 else np.array([0, 1.0, 0])
    e1 = np.cross(tangent, helper)
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(tangent, e1)
    directions = np.cos(ang)[:, None] * e1 + np.sin(ang)[:, None] * e2
    return directions, np.repeat(node_centre[v][None], CHORD_DIRECTIONS, 0)


def _add_tip_widths(graph, free, thickness, rad, pts, widths, points):
    """Inscribed diameter one to two thicknesses from every free tip.

    a pin that narrows towards its tip is thinnest next to the tip, where no
    plain node is tested: also take the inscribed diameter there (clear of the
    end cap's own small medial sheet)
    """
    from_tips = dijkstra(graph, directed=False, indices=[tip for _, tip in free])
    for from_tip in np.atleast_2d(from_tips):
        near = np.flatnonzero((from_tip >= thickness) & (from_tip <= 2 * thickness))
        if len(near):
            k = near[np.argmin(rad[near])]
            widths.append(2 * float(rad[k]))
            points.append(pts[k])


def chord_and_skeleton(mode):
    """(use the chord split, use the skeleton split) for a pin_split_mode."""
    return mode in ("chord", "skeleton-assist"), mode in ("skeleton", "skeleton-assist")
