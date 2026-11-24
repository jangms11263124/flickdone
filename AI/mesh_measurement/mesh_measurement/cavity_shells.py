"""Closed non-intersecting shell hierarchy; orientation defines material/void."""

import numpy as np
import trimesh

from .cavity_containment import check_cavity_deadline, shell_inside
from .measurement import MeasurementError


def split_shells(mesh, settings):
    groups = trimesh.graph.connected_components(
        mesh.face_adjacency, nodes=np.arange(len(mesh.faces)), min_len=1, engine="scipy"
    )
    if len(groups) > settings.max_shells:
        raise MeasurementError("CAVITY_SHELL_LIMIT_EXCEEDED")
    shells = []
    for group in groups:
        shell = trimesh.Trimesh(
            vertices=mesh.vertices.copy(), faces=mesh.faces[group], process=False
        )
        shell.remove_unreferenced_vertices()
        if not shell.is_watertight or not shell.is_winding_consistent:
            raise MeasurementError("CAVITY_INVALID_MESH")
        shells.append((shell, list(map(int, group))))
    return shells


def classify_shells(mesh, settings, deadline):
    shells = split_shells(mesh, settings)
    contains, evidence = _containment(shells, settings, deadline)
    depths = contains.sum(axis=1)
    rows = [
        _shell_row(index, shell, face_ids, contains, depths)
        for index, (shell, face_ids) in enumerate(shells)
    ]
    check_cavity_deadline(deadline)
    return rows, evidence


def _containment(shells, settings, deadline):
    contains = np.zeros((len(shells), len(shells)), dtype=bool)
    evidence = []
    for child, (inner, _) in enumerate(shells):
        for parent, (outer, _) in enumerate(shells):
            check_cavity_deadline(deadline)
            if child == parent:
                continue
            inside, proof = shell_inside(inner, outer, settings, deadline)
            contains[child, parent] = inside
            if inside:
                evidence.append(
                    {"innerShellId": child, "outerShellId": parent, **proof}
                )
    return contains, evidence


def _shell_row(index, shell, face_ids, contains, depths):
    parents = np.flatnonzero(contains[index])
    depth = int(depths[index])
    if sorted(map(int, depths[parents])) != list(range(depth)):
        raise MeasurementError("CAVITY_INCONSISTENT_CONTAINMENT")
    parent = next((int(p) for p in parents if depths[p] == depth - 1), None)
    shifted = shell.copy()
    shifted.apply_translation(-shell.vertices.mean(axis=0))
    volume = float(shifted.volume)
    expected_sign = 1 if depth % 2 == 0 else -1
    if not np.isfinite(volume) or volume == 0:
        raise MeasurementError("CAVITY_NUMERIC_AMBIGUOUS")
    if np.sign(volume) != expected_sign:
        raise MeasurementError("CAVITY_ORIENTATION_AMBIGUOUS")
    return {
        "shellId": index,
        "parentShellId": parent,
        "depth": depth,
        "role": "VOID_BOUNDARY" if depth % 2 else "MATERIAL_BOUNDARY",
        "signedBoundaryVolumeMm3": volume,
        "originalFaceIds": face_ids,
    }
