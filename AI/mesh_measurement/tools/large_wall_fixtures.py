"""Recreate synthetic load probes; none substitutes for a real product model."""

import argparse
import hashlib
import json
from pathlib import Path

import trimesh

from tools.opposing_wall_fixtures import attached_tetrahedral_tip


def fixtures():
    for thickness in (0.3, 0.5, 1.0):
        mesh = trimesh.creation.box(extents=(20, 20, thickness))
        for _ in range(6):
            mesh = mesh.subdivide()
        yield (
            f"plate-{thickness}-49152",
            mesh,
            thickness,
            "SYNTHETIC_SUBDIVIDIDED_PLATE",
        )
    mesh = attached_tetrahedral_tip()
    for _ in range(5):
        mesh = mesh.subdivide()
    yield "attached-tip-subdivided", mesh, None, "SYNTHETIC_SUBDIVIDED_TETRAHEDRAL_TIP"
    for major, minor in ((150, 150), (400, 400), (1000, 500)):
        mesh = trimesh.creation.torus(
            major_radius=10, minor_radius=2, major_sections=major, minor_sections=minor
        )
        yield f"torus-{len(mesh.faces)}", mesh, None, "SYNTHETIC_TORUS"


def generate(root):
    cases = []
    root.mkdir(parents=True, exist_ok=True)
    for case_id, mesh, reference, kind in fixtures():
        data = mesh.export(file_type="stl")
        path = root / f"{case_id}.stl"
        with path.open("xb") as stream:
            stream.write(data)
        cases.append(
            {
                "caseId": case_id,
                "source": path.name,
                "sha256": hashlib.sha256(data).hexdigest(),
                "fileBytes": len(data),
                "binaryTriangleCount": len(mesh.faces),
                "provenance": {"kind": kind},
                "wallGroundTruth": reference,
                "semanticShapeType": "SYNTHETIC_NOT_REAL_MODEL",
            }
        )
    return {
        "suite": "108-large-synthetic-inputs-v1",
        "sourceRoot": root.as_posix(),
        "origin": "Generated analytic fixtures; subdivision does not add geometric detail",
        "cases": cases,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    args = parser.parse_args()
    if args.manifest.exists() or args.root.exists():
        parser.error("Use new root and manifest paths to preserve evidence")
    report = generate(args.root)
    with args.manifest.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2)
        stream.write("\n")


if __name__ == "__main__":
    main()
