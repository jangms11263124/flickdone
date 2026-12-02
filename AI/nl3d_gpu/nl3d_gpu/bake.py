"""BAKING: decoder output of TRELLIS.2 or Alchemy3D -> textured baked.glb (bundle 22 setting v3)."""

import time

# Both decoders work in the unit cube; the bake samples their attribute volume over it.
AABB = [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]]
# A lowered remesh grid stays finer than the CPU stage's voxels (at most 384 per longest side).
MIN_REMESH_SIDE = 512
# Bundle 44 remeshed at most 37.7M faces on a lowered grid (11.3 GiB or more free); on the full
# grid 56.9M faces left 1.55 GiB. Above this the bake is untested, so it is logged.
REMESHED_FACES_TESTED = 40_000_000


def _halves_to_base(side):
    """CuMesh's remesh halves the side down to 32 or less and needs it even on the way."""
    while side > 32:
        if side % 2:
            return False
        side //= 2
    return True


def remesh_side(grid, decoder_faces, face_cap):
    """Remesh grid side: the decoder grid, or below it for a decoder mesh over face_cap faces.

    The remesh's memory grows with the grid area, so the side is scaled by sqrt(face_cap / faces):
    the area shrinks by the ratio the decoder mesh is over the cap. This lowers the remesh's memory;
    it does not hold the remeshed faces to face_cap (bundle 44: 1.25-1.89 times face_cap).
    The side is rounded down to a multiple of 32 that CuMesh can halve and kept at
    MIN_REMESH_SIDE or more.
    """
    if not face_cap or decoder_faces <= face_cap:
        return grid
    side = max(
        int(grid * (face_cap / decoder_faces) ** 0.5) // 32 * 32, MIN_REMESH_SIDE
    )
    while side > 32 and not _halves_to_base(side):
        side -= 32
    return min(side, grid)


def remesh_warnings(grid, side, remeshed_faces):
    """Codes for a remesh outside what the GPU tests covered, logged before CuMesh simplifies."""
    codes = []
    if remeshed_faces > REMESHED_FACES_TESTED:
        codes.append("REMESHED_FACES_ABOVE_TESTED")
    if side == MIN_REMESH_SIDE < grid:
        codes.append("REMESH_AT_MIN_SIDE")
    return codes


def bake(mesh, folder, settings):
    """Write folder/baked.glb (and raw.glb when settings.export_raw). Returns timing fields."""
    from .glb_bake import BakeOptions, to_glb

    if settings.export_raw:
        import trimesh

        trimesh.Trimesh(
            mesh.vertices.detach().float().cpu().numpy(),
            mesh.faces.detach().long().cpu().numpy(),
            process=False,
        ).export(folder / "raw.glb")
    timings, raster = {}, {}
    remesh = {"face_cap": settings.bake_face_cap}
    glb = to_glb(
        vertices=mesh.vertices,
        faces=mesh.faces,
        attr_volume=mesh.attrs,
        coords=mesh.coords,
        attr_layout=mesh.layout,
        voxel_size=mesh.voxel_size,
        aabb=AABB,
        options=BakeOptions(
            decimation_target=settings.decimation_target,
            texture_size=settings.texture_size,
            remesh=True,
            remesh_band=1,
            remesh_project=0,
            fill=settings.fill,
            face_cap=settings.bake_face_cap,
        ),
        timings=timings,
        raster_stats=raster,
        info=remesh,
    )
    clock = time.perf_counter()
    glb.export(folder / "baked.glb")
    timings["glb_write"] = round(time.perf_counter() - clock, 3)
    return {
        "bake_stages": timings,
        "decoder_faces": int(mesh.faces.shape[0]),
        "remesh": remesh,
        "shell": shell_stats(glb.vertices, glb.faces),
    }


def shell_stats(vertices, faces):
    """The baked surface as the CPU stage will see it, for diagnosis.

    The remesh wraps the decoder surface in a thin double shell (about two decoder voxels). The
    CPU stage fills the inside only when that shell is closed; an opening wider than about
    2.6 mm left a 0.7 mm hollow shell (11/16). parts: connected pieces by area share (a closed
    double shell is two pieces near 0.5 each, one piece holding both walls means they meet at an
    opening); openEdges: edges used by one face only.
    """
    try:
        import numpy as np
        import trimesh

        mesh = trimesh.Trimesh(np.asarray(vertices), np.asarray(faces), process=True)
        pieces = trimesh.graph.connected_components(
            mesh.face_adjacency, nodes=np.arange(len(mesh.faces)), min_len=1
        )
        areas = sorted((float(mesh.area_faces[p].sum()) for p in pieces), reverse=True)
        total = sum(areas) or 1.0
        edges = np.sort(mesh.edges, axis=1)
        _, counts = np.unique(edges, axis=0, return_counts=True)
        return {
            "parts": len(pieces),
            "partShares": [round(a / total, 4) for a in areas[:4]],
            "openEdges": int((counts == 1).sum()),
            "watertight": bool(mesh.is_watertight),
            "extents": [round(float(v), 4) for v in mesh.extents],
        }
    except Exception as error:  # diagnosis must not fail the job
        return {"error": type(error).__name__}
