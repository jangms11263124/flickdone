"""꼭짓점에 붙은 면 번호를 면 수에 비례하는 메모리로 찾는다 (S15P31D110-436).

trimesh의 `mesh.vertex_faces`는 (꼭짓점 수 × 한 꼭짓점에 붙은 면의 최대 개수) 크기의 꽉 찬 int64 표를 만든다.
원통 뚜껑·원뿔 끝처럼 한 점에 면이 수백 개 모이면 이 표가 수 GB가 되어 워커 메모리 상한을 넘었다
(꼭짓점 33만 개·차수 512에서 약 3.8GiB). 같은 이웃 목록(오름차순·중복 없음)을 정렬한 면 번호로 찾는다.
"""

import weakref

import numpy as np
import trimesh

_INDEX = weakref.WeakKeyDictionary()


def _index(mesh):
    faces = np.asarray(mesh.faces)
    cached = _INDEX.get(mesh)
    if cached is not None and cached[0] is faces:
        return cached[1], cached[2]
    flat = faces.ravel()
    order = np.argsort(flat, kind="stable")
    face_ids = order // faces.shape[1]
    starts = np.searchsorted(flat[order], np.arange(len(mesh.vertices) + 1))
    _INDEX[mesh] = (faces, face_ids, starts)
    return face_ids, starts


def vertex_face_neighbors(mesh, vertices):
    """`np.unique(mesh.vertex_faces[vertices])`에서 -1을 뺀 것과 같은 1차원 배열."""
    if not isinstance(mesh, trimesh.Trimesh):
        # 시험용 대역 객체는 vertex_faces를 직접 준다
        neighbors = np.unique(np.asarray(mesh.vertex_faces)[np.asarray(vertices)])
        return neighbors[neighbors >= 0]
    face_ids, starts = _index(mesh)
    vertices = np.asarray(vertices, dtype=np.int64).ravel()
    parts = [face_ids[starts[v] : starts[v + 1]] for v in vertices]
    if not parts:
        return np.zeros(0, dtype=np.int64)
    return np.unique(np.concatenate(parts))
