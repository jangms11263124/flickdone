"""꼭짓점에 붙은 면 번호를 면 수에 비례하는 메모리로 찾는다 (S15P31D110-436).

trimesh의 `mesh.vertex_faces`는 (꼭짓점 수 × 한 꼭짓점에 붙은 면의 최대 개수) 크기의 꽉 찬 int64 표를 만든다.
원통 뚜껑·원뿔 끝처럼 한 점에 면이 수백 개 모이면 이 표가 수 GB가 되어 워커 메모리 상한을 넘었다
(꼭짓점 33만 개·차수 512에서 약 3.8GiB). 같은 이웃 목록(오름차순·중복 없음)을 정렬한 면 번호로 찾는다.
"""

import numpy as np
import trimesh

# 메시 객체에 (면 배열 객체, 꼭짓점 수, 색인)을 붙여 둔다. 면을 새로 넣으면(mesh.faces = …) 객체가 바뀌어 다시 만든다.
# 분석 경로는 면을 제자리에서 고치지 않는다.
# - np.asarray(mesh.faces)는 부를 때마다 새 객체라 이것으로 비교하면 캐시가 한 번도 맞지 않는다(MR !442 리뷰)
# - WeakKeyDictionary·mesh._cache[...]는 찾을 때마다 메시 내용 해시를 다시 계산해 호출당 1ms 이상 든다
_ATTRIBUTE = "_s15p31d110_vertex_face_index"


def _index(mesh):
    tracked = mesh.faces
    cached = mesh.__dict__.get(_ATTRIBUTE)
    if (
        cached is not None
        and cached[0] is tracked
        and cached[1] == len(mesh.vertices)
    ):
        return cached[2], cached[3]
    faces = np.asarray(tracked)
    flat = faces.ravel()
    order = np.argsort(flat, kind="stable")
    face_ids = order // faces.shape[1]
    starts = np.searchsorted(flat[order], np.arange(len(mesh.vertices) + 1))
    mesh.__dict__[_ATTRIBUTE] = (tracked, len(mesh.vertices), face_ids, starts)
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
