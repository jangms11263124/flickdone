"""Geometric witness and retriangulation probes; no universal wall truth labels."""

import argparse
import hashlib
import json
from pathlib import Path
import time

import numpy as np
import trimesh

from mesh_measurement.measurement import (
    Limits,
    load_geometry_file,
    normalize_geometry_mm,
)
from mesh_measurement.inspection_settings import InspectionSettings
from mesh_measurement.wall_analysis import _inspect_wall
from mesh_measurement.wall_settings import WallSettings


def prism(section):
    n = len(section)
    vertices = [[x, y, z] for y in (-10, 10) for x, z in section]
    faces = []
    for k in range(1, n - 1):
        faces.extend(((0, k, k + 1), (n, n + k + 1, n + k)))
    for a in range(n):
        b = (a + 1) % n
        faces.extend(((a, a + n, b), (b, a + n, b + n)))
    mesh = trimesh.Trimesh(vertices, faces, process=False)
    mesh.fix_normals()
    return mesh


def witness_geometry(mesh, witness):
    if witness is None:
        return None
    source = witness["sourceFaceId"]
    point = np.asarray(witness["hitPointMm"])
    closest = trimesh.triangles.closest_point(
        mesh.triangles, np.repeat(point[None, :], len(mesh.faces), axis=0)
    )
    distances = np.linalg.norm(closest - point, axis=1)
    hit = int(distances.argmin())
    return {
        "nearestHitFaceId": hit,
        "distanceToHitTriangleMm": float(distances[hit]),
        "sourceTriangleMm": mesh.triangles[source].tolist(),
        "hitTriangleMm": mesh.triangles[hit].tolist(),
        "sharedVertexIds": sorted(
            map(int, set(mesh.faces[source]) & set(mesh.faces[hit]))
        ),
        "normalDot": float(mesh.face_normals[source] @ mesh.face_normals[hit]),
        "meaning": "Nearest triangle evidence, not an angle-based acceptance filter",
    }


def cases(dome):
    chamfer = [
        (0, 0.2),
        (0.2, 0),
        (19.8, 0),
        (20, 0.2),
        (20, 0.8),
        (19.8, 1),
        (0.2, 1),
        (0, 0.8),
    ]
    meshes = [
        ("uniform-1mm-plate", trimesh.creation.box(extents=(20, 20, 1))),
        ("chamfered-1mm-prism", prism(chamfer)),
        ("sharp-wedge", prism([(0, 0), (20, 0), (20, 1)])),
        ("official-hemisphere", dome),
    ]
    for name, original in meshes:
        mesh = original.copy()
        for level in range(3 if name != "official-hemisphere" else 2):
            yield name, level, original, mesh
            mesh = mesh.subdivide()


def evaluate(dome_path):
    dome, _ = normalize_geometry_mm(load_geometry_file(dome_path, "MM")[0], "MM")
    results = []
    for name, level, original, mesh in cases(dome):
        started = time.perf_counter()
        result, target = _inspect_wall(
            mesh, "MM", WallSettings(), InspectionSettings(), Limits()
        )
        local = result["localWallInspection"]
        results.append(
            {
                "case": name,
                "subdivision": level,
                "triangleCount": len(mesh.faces),
                "samePiecewiseLinearSurface": bool(
                    np.isclose(mesh.area, original.area, rtol=1e-12)
                    and np.isclose(mesh.volume, original.volume, rtol=1e-12)
                ),
                "areaMm2": float(mesh.area),
                "volumeMm3": float(mesh.volume),
                "p01Mm": result["wallThicknessP01Mm"],
                "local": local,
                "witnessGeometry": witness_geometry(target, local["witness"]),
                "totalSeconds": time.perf_counter() - started,
                "wholeDfmVerdict": None,
            }
        )
    return {
        "planned": 11,
        "executed": len(results),
        "results": results,
        "domeSourceSha256": hashlib.sha256(dome_path.read_bytes()).hexdigest(),
        "scope": "Witness localization and surface-preserving subdivision, not universal manufacturing truth",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dome", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output must be new")
    report = evaluate(args.dome)
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
    print(json.dumps({"executed": report["executed"]}))


if __name__ == "__main__":
    main()
