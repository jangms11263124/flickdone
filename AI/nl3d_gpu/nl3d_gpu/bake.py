"""BAKING: decoder output of TRELLIS.2 or Alchemy3D -> textured baked.glb (bundle 22 setting v3)."""

import time

# Both decoders work in the unit cube; the bake samples their attribute volume over it.
AABB = [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]]


def bake(mesh, folder, settings):
    """Write folder/baked.glb (and raw.glb when settings.export_raw). Returns timing fields."""
    from .glb_bake import to_glb

    if settings.export_raw:
        import trimesh

        trimesh.Trimesh(
            mesh.vertices.detach().float().cpu().numpy(),
            mesh.faces.detach().long().cpu().numpy(),
            process=False,
        ).export(folder / "raw.glb")
    timings, raster = {}, {}
    glb = to_glb(
        vertices=mesh.vertices,
        faces=mesh.faces,
        attr_volume=mesh.attrs,
        coords=mesh.coords,
        attr_layout=mesh.layout,
        voxel_size=mesh.voxel_size,
        aabb=AABB,
        decimation_target=settings.decimation_target,
        texture_size=settings.texture_size,
        remesh=True,
        remesh_band=1,
        remesh_project=0,
        timings=timings,
        raster_stats=raster,
        fill=settings.fill,
    )
    clock = time.perf_counter()
    glb.export(folder / "baked.glb")
    timings["glb_write"] = round(time.perf_counter() - clock, 3)
    return {"bake_stages": timings, "decoder_faces": int(mesh.faces.shape[0])}
