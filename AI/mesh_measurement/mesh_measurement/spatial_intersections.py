"""Bounded original-mesh BVH + small Open3D blocks + exact positive confirmation.

Adapted from the supplied robust_geometry_validator.py, with a separate bounded
shared-contact pass. Nonshared native negatives are not an all-pairs certificate.
"""

from dataclasses import dataclass
import time

import numpy as np

from .exact_intersections import triangles_intersect_exact
from .shared_intersections import SharedLimit, check_shared_pairs

METHOD = "aabb-shared-interval-exact-o3d019-v2"


class _Limit(Exception):
    pass


@dataclass
class _Node:
    low: np.ndarray
    high: np.ndarray
    count: int
    ids: object = None
    left: object = None
    right: object = None


class _Search:
    def __init__(self, vertices, faces, backend, settings, clock):
        self.vertices, self.faces = vertices, faces
        self.backend, self.settings, self.clock = backend, settings, clock
        self.started = clock()
        self.nodes = []
        self.checked = set()
        self.record = {
            "method": METHOD,
            "state": "NOT_RUN",
            "reasonCode": None,
            "triangleCount": len(faces),
            "triangleLimit": settings.self_intersection_max_triangles,
            "nodePairsVisited": 0,
            "leafBlocksChecked": 0,
            "exactPairsChecked": 0,
            "nativePositivePairsRejected": 0,
            "intersectionPair": None,
            "negativeSearchComplete": False,
            "sharedVertexPairsExcluded": False,
            "negativePredicateVerifiedExactly": False,
            "inputSimplified": False,
            "workingMemoryEstimateIsRssLimit": False,
        }

    def guard(self):
        if self.clock() - self.started >= self.settings.intersection_timeout_seconds:
            raise _Limit("INTERSECTION_TIME_LIMIT")

    def build(self, ids):
        self.guard()
        if len(self.nodes) >= self.settings.intersection_max_tree_nodes:
            raise _Limit("INTERSECTION_TREE_LIMIT")
        index = len(self.nodes)
        node = _Node(self.lows[ids].min(axis=0), self.highs[ids].max(axis=0), len(ids))
        self.nodes.append(node)
        if len(ids) <= self.settings.intersection_leaf_size:
            node.ids = ids
        else:
            axis = int(np.ptp(self.centers[ids], axis=0).argmax())
            middle = len(ids) // 2
            order = np.argpartition(self.centers[ids, axis], middle)
            node.left = self.build(ids[order[:middle]])
            node.right = self.build(ids[order[middle:]])
        return index

    def block(self, a, b):
        self.guard()
        if (
            self.record["leafBlocksChecked"]
            >= self.settings.intersection_max_leaf_blocks
        ):
            raise _Limit("INTERSECTION_BLOCK_LIMIT")
        ids = a.ids if a is b else np.concatenate([a.ids, b.ids])
        used, inverse = np.unique(self.faces[ids], return_inverse=True)
        mesh = self.backend.geometry.TriangleMesh(
            self.backend.utility.Vector3dVector(self.vertices[used]),
            self.backend.utility.Vector3iVector(
                inverse.reshape(-1, 3).astype(np.int32)
            ),
        )
        pairs = np.asarray(mesh.get_self_intersecting_triangles())
        self.record["leafBlocksChecked"] += 1
        self.guard()
        return self.confirm_pairs(ids, pairs)

    def confirm_pairs(self, ids, pairs):
        """Deduplicate and confirm positives without changing candidate order."""
        for pair in pairs:
            self.guard()
            original = tuple(sorted(map(int, ids[pair])))
            if original in self.checked:
                continue
            if (
                self.record["exactPairsChecked"]
                >= self.settings.intersection_max_exact_pairs
            ):
                raise _Limit("INTERSECTION_EXACT_PAIR_LIMIT")
            self.checked.add(original)
            self.record["exactPairsChecked"] += 1
            first, second = (self.vertices[self.faces[i]] for i in original)
            if triangles_intersect_exact(first, second):
                self.record["intersectionPair"] = list(original)
                return True
            self.record["nativePositivePairsRejected"] += 1
        return False

    def traverse(self, root):
        stack = [(root, root)]
        while stack:
            self.guard()
            if (
                self.record["nodePairsVisited"]
                >= self.settings.intersection_max_node_pairs
            ):
                raise _Limit("INTERSECTION_NODE_PAIR_LIMIT")
            ia, ib = stack.pop()
            a, b = self.nodes[ia], self.nodes[ib]
            self.record["nodePairsVisited"] += 1
            if np.any(a.high < b.low) or np.any(b.high < a.low):
                continue
            if self.visit_overlapping_nodes(ia, ib, a, b, stack):
                return True
        self.record["negativeSearchComplete"] = True
        return False

    def visit_overlapping_nodes(self, ia, ib, a, b, stack):
        """Keep the original LIFO traversal and early-positive semantics."""
        if a.ids is not None and b.ids is not None:
            return self.block(a, b)
        if ia == ib:
            stack.extend([(a.left, a.left), (a.left, a.right), (a.right, a.right)])
        elif b.ids is not None or (a.ids is None and a.count >= b.count):
            stack.extend([(a.left, ib), (a.right, ib)])
        else:
            stack.extend([(ia, b.left), (ia, b.right)])
        return False

    def run(self):
        # Conservative reservation guard, not a hard process-memory boundary.
        estimate = len(self.faces) * 440 + len(self.vertices) * 88
        self.record["workingMemoryEstimateBytes"] = estimate
        if estimate > self.settings.intersection_max_working_bytes:
            raise _Limit("INTERSECTION_MEMORY_ESTIMATE_LIMIT")
        self.guard()
        shared_started = self.clock()
        pair = check_shared_pairs(
            self.vertices, self.faces, self.settings, self.record, self.guard
        )
        self.record["sharedPairElapsedSeconds"] = self.clock() - shared_started
        if pair is not None:
            self.record["intersectionPair"] = pair
            return True
        self.guard()
        triangles = self.vertices[self.faces]
        self.lows, self.highs = triangles.min(axis=1), triangles.max(axis=1)
        del triangles
        self.centers = (self.lows + self.highs) * 0.5
        root = self.build(np.arange(len(self.faces), dtype=np.int32))
        return self.traverse(root)


def check_spatial_intersection(
    vertices, faces, backend, settings, clock=time.monotonic
):
    """Return bool only for a detected pair or a completed negative search."""
    search = _Search(vertices, faces, backend, settings, clock)
    value = None
    try:
        if not len(faces):
            raise _Limit("EMPTY_INTERSECTION_INPUT")
        value = search.run()
        search.guard()
        search.record.update(state="MEASURED")
    except (_Limit, SharedLimit) as exc:
        value = None
        search.record.update(reasonCode=str(exc), negativeSearchComplete=False)
    except MemoryError:
        value = None
        search.record.update(
            reasonCode="INTERSECTION_MEMORY_LIMIT", negativeSearchComplete=False
        )
    except (ValueError, RuntimeError, IndexError, OverflowError):
        value = None
        search.record.update(
            state="FAILED",
            reasonCode="SPATIAL_INTERSECTION_FAILED",
            negativeSearchComplete=False,
        )
    search.record["elapsedSeconds"] = search.clock() - search.started
    return value, search.record
