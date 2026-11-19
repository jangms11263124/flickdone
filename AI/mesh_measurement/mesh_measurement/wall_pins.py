"""Separate thin pins from wall thickness (S15P31D110-265).

A wall is thin in one direction only; a pin is thin in every direction across its
axis. At a thin local probe we measure the chords on the circle perpendicular to
the probe direction: the longest one is the pin axis (or the plate's own plane),
the one across it decides. After centring the probe in that cross-section, a
pin has both cross widths small and similar (ratio <= pin_width_ratio); a plate
has one of them long.

Pin faces are removed from the wall verdict inputs (P01, local minimum, excluded
observation) and are judged by the fine-feature rule instead (243: MIN_FEATURE
NOT_RUN -> WARN). Whenever the split cannot finish (candidate limit, time) it is
abandoned and the wall values stay exactly as before, so it never makes a
verdict less strict than wall-0.4.5 except for faces it positively identified.
"""

import numpy as np

from .wall_pin_skeleton import SkeletonClassifier, chord_and_skeleton
from .wall_settings import PIN_SPLIT_METHOD  # noqa: F401  (re-exported)


# LOCAL_PROBE_WEIGHTS: the centroid and three 2/3-1/6 points are interior; the
# last three (0.9/0.05/0.05) sit next to a corner.
INTERIOR_PROBES = 4


class PinSplitAbandoned(Exception):
    """Internal: the split stops and the original wall values are kept."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _first_hit(scene, origins, directions):
    """Distance in mm to the first triangle, inf when the ray leaves the mesh."""
    o3d = scene.backend
    rays = np.hstack(((origins - scene.center) / scene.scale, directions))
    hits = scene.scene.cast_rays(o3d.core.Tensor(rays.astype(np.float32)))
    return hits["t_hit"].numpy().astype(np.float64) * scene.scale


def _chord(scene, origins, directions):
    return _first_hit(scene, origins, directions) + _first_hit(
        scene, origins, -directions
    )


def _unit(vectors):
    return vectors / np.linalg.norm(vectors, axis=1)[:, None]


def _has_free_end(scene, centre, axis, inward, across, along, cross, ratio):
    """A protrusion must stay narrow near at least one axial exit.

    Both ends widening into a body describes a bridge/handle, not a pin. Sample
    inside the exit rather than on its float32 boundary. Ambiguous exits stay
    walls; the test is positive evidence for a free tip, not topology proof.
    """
    free = np.zeros(len(centre), dtype=bool)
    width = np.minimum(along, cross)
    for direction in (axis, -axis):
        distance = _first_hit(scene, centre, direction)
        valid = np.isfinite(distance) & (distance > 0) & (width > 0)
        setback = np.minimum(width * 0.25, distance * 0.5)
        travel = np.where(valid, distance - setback, 0)
        tip = centre + direction * travel[:, None]
        a = _chord(scene, tip, inward)
        b = _chord(scene, tip, across)
        free |= (
            valid
            & np.isfinite(a)
            & np.isfinite(b)
            & (a > 0)
            & (b > 0)
            & (a <= ratio * along)
            & (b <= ratio * cross)
        )
    return free


def _centred_test(scene, middle, inward, axis, settings):
    """Centre in the cross-section across `axis`; return (pin, width)."""
    across = _unit(np.cross(inward, axis))
    centre = middle
    for _ in range(3):
        for direction in (inward, across):
            forward = _first_hit(scene, centre, direction)
            backward = _first_hit(scene, centre, -direction)
            ok = np.isfinite(forward) & np.isfinite(backward)
            shift = direction * ((forward - backward) / 2)[:, None]
            centre = centre + np.where(ok[:, None], shift, 0)
    along = _chord(scene, centre, inward)
    cross = _chord(scene, centre, across)
    ratio = settings.pin_width_ratio
    pin = (
        np.isfinite(along)
        & np.isfinite(cross)
        & (cross <= ratio * along)
        & (along <= ratio * cross)
    )
    pin &= _has_free_end(scene, centre, axis, inward, across, along, cross, ratio)
    width = np.minimum(along, cross)
    for k in range(1, settings.pin_directions):
        angle = np.pi * k / settings.pin_directions
        direction = _unit(np.cos(angle) * inward + np.sin(angle) * across)
        width = np.minimum(width, _chord(scene, centre, direction))
    return pin, width


def pin_probes(scene, points, inward, values, settings):
    """Return (pin, width) per probe. width is the centred cross-section width.

    The pin axis is the longest chord on the circle across the probe. Near a
    pin root that chord can run diagonally into the body and the probe is not a
    pin; trying other axes there was rejected because short low plates then
    pass as pins (265 grid test). Such root faces are only joined through the
    weak-probe neighbour rule, otherwise they stay walls (stricter, not looser).
    """
    count = len(points)
    if count == 0:
        return np.zeros(0, dtype=bool), np.zeros(0)
    inward = _unit(np.asarray(inward, dtype=np.float64))
    middle = points + inward * (values / 2)[:, None]
    helper = np.where(np.abs(inward[:, [0]]) < 0.9, [[1.0, 0, 0]], [[0, 1.0, 0]])
    e1 = _unit(np.cross(inward, helper))
    e2 = np.cross(inward, e1)
    steps = settings.pin_directions
    directions = [
        np.cos(np.pi * k / steps) * e1 + np.sin(np.pi * k / steps) * e2
        for k in range(steps)
    ]
    chords = np.column_stack(
        [
            np.where(np.isfinite(c), c, np.inf)
            for c in (_chord(scene, middle, d) for d in directions)
        ]
    )
    longest = np.argmax(chords, axis=1)
    axis = np.stack(directions, axis=1)[np.arange(count), longest]
    return _centred_test(scene, middle, inward, axis, settings)


class PinSplitter:
    """Lazy face classification over the stored thin local probes.

    A face is a pin face when one of its interior probes is a strong pin (the
    centred width explains the measured value: width <= ratio * value). A weak
    pin probe (pin-like but not strong, e.g. near a pin root or silhouette) only
    counts when an edge-adjacent face is a strong pin face.
    """

    BLOCK = 4096  # probes classified together (vectorised ray casts)

    def __init__(self, mesh, scene, settings, candidates, check_time):
        self.mesh = mesh
        self.scene = scene
        self.settings = settings
        self.check_time = check_time
        self.truncated = candidates["truncated"]
        arrays = candidates["arrays"]
        order = np.argsort(arrays["faceIds"], kind="stable")
        self.c = {key: value[order] for key, value in arrays.items()}
        faces = self.c["faceIds"]
        unique, start = np.unique(faces, return_index=True)
        stop = np.append(start[1:], len(faces))
        self.rows = {int(f): (int(a), int(b)) for f, a, b in zip(unique, start, stop)}
        self.strength = {}
        self.decided = {}
        self.width = np.full(len(faces), np.inf)
        self.pin_probe = np.zeros(len(faces), dtype=bool)
        self.classified = 0
        self._edges = None
        self.use_chord, self.use_skeleton = chord_and_skeleton(settings.pin_split_mode)
        # A truncated candidate set cuts thin regions apart, so a region end could
        # look free: the skeleton then judges nothing (its faces stay walls).
        self.use_skeleton = self.use_skeleton and not self.truncated
        self.skeleton = (
            SkeletonClassifier(
                mesh, scene, settings, self.c["faceIds"], self.c["values"], check_time
            )
            if self.use_skeleton
            else None
        )
        self.skeleton_faces = set()

    def _classify(self, faces):
        """Classify every stored probe of these faces in one vectorised pass."""
        if not self.use_chord:
            return
        todo = [f for f in dict.fromkeys(faces) if f not in self.strength]
        if not todo:
            return
        self.check_time()
        spans = [self.rows.get(f) for f in todo]
        offsets, parts, size = [], [], 0
        for span in spans:
            offsets.append(size)
            if span is not None:
                parts.append(np.arange(*span))
                size += span[1] - span[0]
        rows = np.concatenate(parts) if parts else np.zeros(0, dtype=np.int64)
        strong = pin = np.zeros(0, dtype=bool)
        if len(rows):
            values = self.c["values"][rows]
            pin, width = pin_probes(
                self.scene,
                self.c["points"][rows],
                -self.c["normals"][rows],
                values,
                self.settings,
            )
            self.check_time()
            # Only the four interior probes may be strong evidence: a probe near
            # a face corner sees a plate corner as thin in two directions.
            interior = self.c["probeIndex"][rows] < INTERIOR_PROBES
            strong = pin & interior & (width <= self.settings.pin_width_ratio * values)
            self.width[rows] = width
            self.pin_probe[rows] = pin
            self.classified += len(rows)
        for face, span, offset in zip(todo, spans, offsets):
            if span is None:
                self.strength[face] = (False, False)
                continue
            part = slice(offset, offset + span[1] - span[0])
            self.strength[face] = (bool(strong[part].any()), bool(pin[part].any()))

    def _neighbours(self, face):
        if self._edges is None:
            edges = {}
            for f in self.rows:
                tri = self.mesh.faces[f]
                for i in range(3):
                    key = tuple(sorted((int(tri[i]), int(tri[(i + 1) % 3]))))
                    edges.setdefault(key, []).append(f)
            self._edges = edges
        tri = self.mesh.faces[face]
        found = set()
        for i in range(3):
            key = tuple(sorted((int(tri[i]), int(tri[(i + 1) % 3]))))
            found.update(self._edges.get(key, ()))
        found.discard(face)
        return sorted(found)

    def is_pin_face(self, face):
        face = int(face)
        if face not in self.decided:
            strong = False
            if self.use_chord:
                self._classify([face])
                strong, weak = self.strength[face]
                if not strong and weak:
                    neighbours = self._neighbours(face)
                    self._classify(neighbours)
                    strong = any(self.strength[g][0] for g in neighbours)
            if not strong and self.use_skeleton and self.skeleton.is_pin(face):
                strong = True
                self.skeleton_faces.add(face)
            self.decided[face] = strong
        return self.decided[face]

    def classify_faces(self, faces):
        """Bound temporary ray arrays while avoiding one scene call per face."""
        faces = list(dict.fromkeys(int(f) for f in faces))
        for start in range(0, len(faces), self.BLOCK):
            self._classify(faces[start : start + self.BLOCK])

    def first_wall(self, mask):
        """Smallest stored probe in mask that is not on a pin face.

        Returns its row index, or None when every stored probe in the mask is a
        pin. Raises when the answer may lie in probes that were not stored.
        """
        rows = np.flatnonzero(mask)
        rows = rows[np.argsort(self.c["values"][rows], kind="stable")]
        faces = self.c["faceIds"]
        for begin in range(0, len(rows), self.BLOCK):
            block = rows[begin : begin + self.BLOCK]
            self._classify([int(f) for f in faces[block]])
            for row in block:
                if not self.is_pin_face(faces[row]):
                    return int(row)
        if self.truncated:
            raise PinSplitAbandoned("PIN_CANDIDATE_LIMIT")
        return None

    def pin_faces(self):
        return {face for face, pin in self.decided.items() if pin}

    def minimum_pin_width(self):
        faces = self.c["faceIds"]
        decided = np.fromiter(
            (
                self.decided.get(int(f), False) and int(f) not in self.skeleton_faces
                for f in faces
            ),
            dtype=bool,
            count=len(faces),
        )
        rows = np.flatnonzero(decided & self.pin_probe)
        found = []
        if len(rows):
            best = rows[int(np.argmin(self.width[rows]))]
            found.append((float(self.width[best]), self.c["points"][best].tolist()))
        if self.skeleton_faces:
            found += [
                (float(w), p)
                for f in self.skeleton_faces
                for pin, w, p in [self.skeleton.decided[f]]
                if pin and w is not None
            ]
        return min(found, key=lambda item: item[0]) if found else None


def split_p01(value, record, samples, splitter, settings):
    """Recompute P01 without samples on pin faces (265); otherwise unchanged.

    Samples below the cutoff on faces the local split did not reach are
    classified too, so a pin cannot keep P01 low through an unvisited face.
    """
    record["pinSplit"] = {"state": "NOT_APPLIED", "excludedSampleCount": 0}
    if value is None or splitter is None or not samples:
        return value, record
    faces, values = samples["faceIds"], samples["values"]
    low = np.unique(faces[values < settings.pin_candidate_max_mm])
    try:
        splitter.classify_faces(low)
        for face in low:
            splitter.is_pin_face(face)
    except PinSplitAbandoned as exc:
        record["pinSplit"] = {
            "state": "ABANDONED",
            "reasonCode": exc.code,
            "excludedSampleCount": 0,
        }
        return value, record
    pins = splitter.pin_faces()
    on_pin = np.isin(faces, np.fromiter(pins, dtype=np.int64, count=len(pins)))
    if not on_pin.any() or on_pin.all():
        record["pinSplit"]["state"] = "NOT_NEEDED" if not on_pin.any() else "ABANDONED"
        if on_pin.all():
            record["pinSplit"]["reasonCode"] = "NO_WALL_LEFT"
        return value, record
    kept = values[~on_pin]
    p01 = float(np.quantile(kept, 0.01, method="linear"))
    evidence = record["evidence"]
    record["pinSplit"] = {
        "state": "APPLIED",
        "excludedSampleCount": int(on_pin.sum()),
        "unsplitP01Mm": value,
        "unsplitSampleMinMm": evidence.get("sampleMinMm"),
    }
    evidence.update(sampleP01Mm=p01, sampleMinMm=float(kept.min()))
    return p01, record
