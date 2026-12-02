"""GLB export with baked PBR textures, without nvdiffrast (BAKING stage).

Copied from experiment bundle 26 (commercial_glb.py; only reformatted), where it baked every result of
runs 2 and 3 on the L40S; bundle 21 matched it against nvdiffrast (99.9% of texels, mean colour
difference 0.1/255). Needs CUDA and the server packages CuMesh and FlexGEMM.


Derived from o_voxel.postprocess.to_glb in microsoft/TRELLIS.2 @ 75fbf018 (MIT License,
Copyright (c) Microsoft Corporation). Change: the UV-space rasterization that used
nvdiffrast (dr.rasterize + dr.interpolate) is replaced by `rasterize_uv`, a PyTorch
implementation. Mesh cleanup, remeshing and UV unwrapping (CuMesh, MIT), volume sampling
(FlexGEMM, MIT), inpainting (OpenCV, Apache-2.0) and the material layout are unchanged.

Bundle 21: `rasterize_uv` walks each triangle row by row instead of testing its whole
bounding box (bundle 20, kept as `rasterize_uv_bbox` for diagnosis), and `to_glb` is split
into prepare / rasterize / sample / assemble steps that can record their GPU time.

Bundle 22: `fill="nearest"` fills texels outside the UV charts with the nearest covered texel
(one distance transform shared by all maps) instead of OpenCV inpainting each map.

11/25(Sonar S107): 상류 to_glb가 낱개 인자로 받던 굽기 설정(decimation_target·texture_size·
remesh·remesh_band·remesh_project·fill·face_cap·mesh_cluster_*)을 `BakeOptions` 하나로 묶었다.
기본값과 굽기 단계·계산은 그대로다. 호출부는 저장소 안 bake.bake() 하나뿐이다.
"""

from dataclasses import dataclass
import time
from typing import Dict, Optional, Union

import numpy as np
import torch


@dataclass(frozen=True)
class BakeOptions:
    """굽기 설정 묶음. 기본값은 o_voxel.postprocess.to_glb(TRELLIS.2 @ 75fbf018)의 기본값과 같다.

    fill·face_cap은 이 모듈에서 더한 설정이다(sample_maps, bake.remesh_side 참고)."""

    decimation_target: int = 1000000
    texture_size: int = 2048
    remesh: bool = True
    remesh_band: float = 1
    remesh_project: float = 0
    fill: str = "inpaint"
    face_cap: Optional[int] = None
    mesh_cluster_threshold_cone_half_angle_rad: float = np.radians(90.0)
    mesh_cluster_refine_iterations: int = 0
    mesh_cluster_global_iterations: int = 1
    mesh_cluster_smooth_strength: float = 1


def _lap(timings, name, clock):
    """Add the GPU-synchronized time since `clock` to timings[name]; returns a new clock."""
    if torch.cuda.is_available():
        torch.cuda.synchronize()
    now = time.perf_counter()
    if timings is not None:
        timings[name] = round(timings.get(name, 0.0) + now - clock, 3)
    return now


def _spans(counts, limit):
    """Consecutive index ranges whose summed counts stay within limit (at least one item each)."""
    cumulative = torch.cumsum(counts, 0)
    start, total = 0, counts.numel()
    while start < total:
        offset = (
            cumulative[start - 1]
            if start
            else torch.zeros((), dtype=cumulative.dtype, device=counts.device)
        )
        stop = int(torch.searchsorted(cumulative, offset + limit, right=True).item())
        stop = max(stop, start + 1)
        yield start, stop
        start = stop


def _triangles(uvs, faces, size):
    """Corners in texel-center units, clamped texel bounding boxes and signed doubled areas."""
    corners = uvs.float()[faces.long()] * size - 0.5
    low = torch.ceil(corners.amin(dim=1)).clamp(0, size - 1).long()
    high = torch.floor(corners.amax(dim=1)).clamp(0, size - 1).long()
    a, b, c = corners[:, 0], corners[:, 1], corners[:, 2]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (
        c[:, 0] - a[:, 0]
    )
    return corners, low, high, area


def _write_hits(face_id, weights, size, owner, px, py, corners, area):
    """Edge-function test for candidate texels; on a texel hit twice the later face wins."""
    p = torch.stack([px, py], dim=1).float()
    pa, pb, pc = corners[owner, 0], corners[owner, 1], corners[owner, 2]
    denominator = area[owner]
    w0 = (
        (pb[:, 0] - p[:, 0]) * (pc[:, 1] - p[:, 1])
        - (pb[:, 1] - p[:, 1]) * (pc[:, 0] - p[:, 0])
    ) / denominator
    w1 = (
        (pc[:, 0] - p[:, 0]) * (pa[:, 1] - p[:, 1])
        - (pc[:, 1] - p[:, 1]) * (pa[:, 0] - p[:, 0])
    ) / denominator
    w2 = 1 - w0 - w1
    inside = (w0 >= -1e-6) & (w1 >= -1e-6) & (w2 >= -1e-6)
    # A texel on a shared edge is hit twice; keep one hit so id and weights stay paired.
    texel = (py * size + px)[inside]
    ordered, permutation = torch.sort(texel, stable=True)
    last = torch.ones_like(ordered, dtype=torch.bool)
    last[:-1] = ordered[1:] != ordered[:-1]
    keep = permutation[last]
    face_id.view(-1)[texel[keep]] = owner[inside][keep]
    weights.view(-1, 3)[texel[keep]] = torch.stack([w0, w1, w2], dim=1)[inside][keep]
    return int(inside.sum().item())


def bbox_candidates(uvs, faces, size):
    """Number of texels the bounding-box rasterizer (bundle 20) would test."""
    _, low, high, area = _triangles(uvs, faces, size)
    counts = (high[:, 0] - low[:, 0] + 1).clamp(min=0) * (
        high[:, 1] - low[:, 1] + 1
    ).clamp(min=0)
    return int(
        torch.where(area.abs() > 1e-12, counts, torch.zeros_like(counts)).sum().item()
    )


def rasterize_uv_bbox(uvs, faces, size, max_candidates=8_000_000, stats=None):
    """Bundle 20 rasterizer: tests every texel of each triangle's bounding box. Kept for diagnosis."""
    device = uvs.device
    face_id = torch.full((size, size), -1, dtype=torch.int64, device=device)
    weights = torch.zeros((size, size, 3), dtype=torch.float32, device=device)
    corners, low, high, area = _triangles(uvs, faces, size)
    width = (high[:, 0] - low[:, 0] + 1).clamp(min=0)
    counts = width * (high[:, 1] - low[:, 1] + 1).clamp(min=0)
    counts = torch.where(area.abs() > 1e-12, counts, torch.zeros_like(counts))
    order = torch.nonzero(counts > 0).squeeze(1)
    tested = hits = chunks = 0
    for start, stop in _spans(counts[order], max_candidates):
        chunk = order[start:stop]
        n = counts[chunk]
        owner = torch.repeat_interleave(chunk, n)
        local = torch.arange(owner.numel(), device=device) - torch.repeat_interleave(
            torch.cumsum(n, 0) - n, n
        )
        hits += _write_hits(
            face_id,
            weights,
            size,
            owner,
            low[owner, 0] + local % width[owner],
            low[owner, 1] + local // width[owner],
            corners,
            area,
        )
        tested += owner.numel()
        chunks += 1
    if stats is not None:
        stats.update(method="bbox", candidates=tested, hits=hits, chunks=chunks)
    return face_id, weights


def _row_spans(corners, owner, y, low_x, high_x):
    """Texel columns to test on row y: the triangle's span on that line, widened by one texel."""
    lo = torch.full_like(y, float("inf"))
    hi = torch.full_like(y, float("-inf"))
    for i, j in [(0, 1), (1, 2), (2, 0)]:
        p, q = corners[owner, i], corners[owner, j]
        dy = q[:, 1] - p[:, 1]
        hit = (y >= torch.minimum(p[:, 1], q[:, 1])) & (
            y <= torch.maximum(p[:, 1], q[:, 1])
        )
        x = p[:, 0] + (y - p[:, 1]) / torch.where(dy == 0, torch.ones_like(dy), dy) * (
            q[:, 0] - p[:, 0]
        )
        flat = dy == 0  # a horizontal edge on this row covers both of its endpoints
        lo = torch.where(
            hit,
            torch.minimum(lo, torch.where(flat, torch.minimum(p[:, 0], q[:, 0]), x)),
            lo,
        )
        hi = torch.where(
            hit,
            torch.maximum(hi, torch.where(flat, torch.maximum(p[:, 0], q[:, 0]), x)),
            hi,
        )
    empty = ~(torch.isfinite(lo) & torch.isfinite(hi))
    lo = torch.where(empty, high_x.float() + 1, lo)
    hi = torch.where(empty, high_x.float(), hi)
    first = torch.maximum(torch.ceil(lo) - 1, low_x.float()).long()
    last = torch.minimum(torch.floor(hi) + 1, high_x.float()).long()
    return first, (last - first + 1).clamp(min=0)


def rasterize_uv(uvs, faces, size, max_candidates=8_000_000, stats=None):
    """Find, for every texel center, the UV triangle that covers it.

    Texel (row r, column c) has its center at u=(c+0.5)/size, v=(r+0.5)/size, the same
    mapping nvdiffrast uses for clip-space uv*2-1 (row 0 is v=0). Returns face ids
    (size, size, int64, -1 where empty) and barycentric weights (size, size, 3).
    Charts from the UV unwrap do not overlap; on a shared edge the later face wins.
    Candidates are each row's span of the triangle plus one texel per side, so a long thin
    triangle costs about its height, not its bounding-box area. Same result as the bbox version.
    """
    device = uvs.device
    face_id = torch.full((size, size), -1, dtype=torch.int64, device=device)
    weights = torch.zeros((size, size, 3), dtype=torch.float32, device=device)
    corners, low, high, area = _triangles(uvs, faces, size)
    rows = (high[:, 1] - low[:, 1] + 1).clamp(min=0)
    rows = torch.where(area.abs() > 1e-12, rows, torch.zeros_like(rows))
    order = torch.nonzero(rows > 0).squeeze(1)
    tested = hits = chunks = 0
    for start, stop in _spans(rows[order], max_candidates):
        chunk = order[start:stop]
        n = rows[chunk]
        owner = torch.repeat_interleave(chunk, n)
        y = (
            low[owner, 1]
            + torch.arange(owner.numel(), device=device)
            - torch.repeat_interleave(torch.cumsum(n, 0) - n, n)
        )
        first, width = _row_spans(
            corners, owner, y.float(), low[owner, 0], high[owner, 0]
        )
        for row_start, row_stop in _spans(width, max_candidates):
            m = width[row_start:row_stop]
            pick = torch.arange(row_start, row_stop, device=device)
            pair = torch.repeat_interleave(pick, m)
            local = torch.arange(pair.numel(), device=device) - torch.repeat_interleave(
                torch.cumsum(m, 0) - m, m
            )
            hits += _write_hits(
                face_id,
                weights,
                size,
                owner[pair],
                first[pair] + local,
                y[pair],
                corners,
                area,
            )
            tested += pair.numel()
            chunks += 1
    if stats is not None:
        stats.update(method="scanline", candidates=tested, hits=hits, chunks=chunks)
    return face_id, weights


def prepare_uv_mesh(
    vertices: torch.Tensor,
    faces: torch.Tensor,
    aabb,
    voxel_size: Union[float, list, tuple, np.ndarray, torch.Tensor],
    options: BakeOptions = BakeOptions(),
    timings=None,
    info=None,
):
    """Cleanup, remesh/simplify and UV unwrap, unchanged from TRELLIS.2. Returns what baking needs.

    A decoder mesh over `options.face_cap` faces is remeshed on a coarser grid (bake.remesh_side);
    `info` (dict) receives the decoder grid side, the remesh grid side, the remeshed faces and
    any bake.remesh_warnings codes, which are also printed before the simplify.
    설정값(decimation_target·remesh·remesh_band·remesh_project·face_cap·mesh_cluster_*)은
    `options`(BakeOptions, 바꿀 수 없는 값이라 기본 인자로 둔다)에서 읽는다."""
    from .bake import remesh_side, remesh_warnings

    import cumesh

    decimation_target, remesh = options.decimation_target, options.remesh
    remesh_band, remesh_project = options.remesh_band, options.remesh_project
    face_cap = options.face_cap

    clock = _lap(None, "", time.perf_counter())
    aabb = torch.tensor(np.asarray(aabb), dtype=torch.float32, device="cuda")
    if isinstance(voxel_size, (int, float)):
        voxel_size = [voxel_size] * 3
    voxel_size = torch.tensor(
        np.asarray(voxel_size), dtype=torch.float32, device="cuda"
    )
    grid_size = ((aabb[1] - aabb[0]) / voxel_size).round().int()

    vertices = vertices.cuda()
    faces = faces.cuda()
    mesh = cumesh.CuMesh()
    mesh.init(vertices, faces)
    mesh.fill_holes(max_hole_perimeter=3e-2)
    vertices, faces = mesh.read()
    bvh = cumesh.cuBVH(vertices, faces)
    clock = _lap(timings, "fill_holes_bvh", clock)

    if not remesh:
        mesh.simplify(decimation_target * 3)
        for _ in range(2):
            mesh.remove_duplicate_faces()
            mesh.repair_non_manifold_edges()
            mesh.remove_small_connected_components(1e-5)
            mesh.fill_holes(max_hole_perimeter=3e-2)
            if _ == 0:
                mesh.simplify(decimation_target)
        mesh.unify_face_orientations()
    else:
        center = aabb.mean(dim=0)
        scale = (aabb[1] - aabb[0]).max().item()
        grid = int(grid_size.max().item())
        resolution = remesh_side(grid, int(faces.shape[0]), face_cap)
        remeshed = cumesh.remeshing.remesh_narrow_band_dc(
            vertices,
            faces,
            center=center,
            scale=(resolution + 3 * remesh_band) / resolution * scale,
            resolution=resolution,
            band=remesh_band,
            project_back=remesh_project,
            bvh=bvh,
        )
        remeshed_faces = int(remeshed[1].shape[0])
        warnings = remesh_warnings(grid, int(resolution), remeshed_faces)
        if info is not None:
            info.update(
                grid=grid,
                remesh_resolution=int(resolution),
                remeshed_faces=remeshed_faces,
            )
            if warnings:
                info["warnings"] = warnings
        if warnings:
            # Printed now so the numbers reach the worker log even if the simplify runs out of memory.
            from .worker_files import log_event

            log_event(
                {},
                "BAKING",
                "BAKE_REMESH_WARNING",
                warnings=warnings,
                inputFaces=int(faces.shape[0]),
                grid=grid,
                remeshResolution=int(resolution),
                remeshedFaces=remeshed_faces,
            )
        mesh.init(*remeshed)
        del remeshed
        # The remesh works in PyTorch tensors that stay in its cache after they are freed;
        # simplify allocates in CuMesh, outside that cache (bundle 43: both OOMs were here).
        torch.cuda.empty_cache()
        mesh.simplify(decimation_target)
    clock = _lap(timings, "remesh_simplify", clock)

    out_vertices, out_faces, out_uvs, out_vmaps = mesh.uv_unwrap(
        compute_charts_kwargs={
            "threshold_cone_half_angle_rad": options.mesh_cluster_threshold_cone_half_angle_rad,
            "refine_iterations": options.mesh_cluster_refine_iterations,
            "global_iterations": options.mesh_cluster_global_iterations,
            "smooth_strength": options.mesh_cluster_smooth_strength,
        },
        return_vmaps=True,
    )
    out_vertices, out_faces, out_uvs, out_vmaps = (
        t.cuda() for t in (out_vertices, out_faces, out_uvs, out_vmaps)
    )
    mesh.compute_vertex_normals()
    out_normals = mesh.read_vertex_normals()[out_vmaps]
    _lap(timings, "uv_unwrap", clock)
    return {
        "vertices": vertices,
        "faces": faces,
        "bvh": bvh,
        "aabb": aabb,
        "voxel_size": voxel_size,
        "grid_size": grid_size,
        "remesh": remesh,
        "out_vertices": out_vertices,
        "out_faces": out_faces,
        "out_uvs": out_uvs,
        "out_normals": out_normals,
    }


def texel_positions(prepared, face_id, weights):
    """3D position (on the simplified mesh) of every covered texel, as dr.interpolate gives it."""
    mask = face_id >= 0
    triangles = prepared["out_vertices"][prepared["out_faces"][face_id[mask]].long()]
    return mask, (triangles * weights[mask].unsqueeze(-1)).sum(dim=1)


def nearest_fill(maps, missing):
    """Copy the nearest covered texel into every uncovered one. `missing` is (H, W) uint8/bool."""
    from scipy import ndimage

    rows, cols = ndimage.distance_transform_edt(
        missing.astype(bool), return_distances=False, return_indices=True
    )
    return {name: value[rows, cols] for name, value in maps.items()}


def sample_maps(
    prepared,
    attr_volume,
    coords,
    attr_layout,
    mask,
    positions,
    timings=None,
    fill="inpaint",
):
    """Project texels onto the original surface, sample the attribute volume, fill empty texels.

    fill="inpaint" is the TRELLIS.2 behaviour (OpenCV Telea per map); "nearest" copies the nearest
    covered texel, which only matters for texture filtering across chart borders."""
    from flex_gemm.ops.grid_sample import grid_sample_3d

    clock = _lap(None, "", time.perf_counter())
    texture_size = mask.shape[0]
    vertices, faces, aabb, voxel_size = (
        prepared["vertices"],
        prepared["faces"],
        prepared["aabb"],
        prepared["voxel_size"],
    )
    _, nearest, uvw = prepared["bvh"].unsigned_distance(positions, return_uvw=True)
    positions = (vertices[faces[nearest.long()]] * uvw.unsqueeze(-1)).sum(dim=1)
    attrs = torch.zeros(texture_size, texture_size, attr_volume.shape[1], device="cuda")
    attrs[mask] = grid_sample_3d(
        attr_volume,
        torch.cat([torch.zeros_like(coords[:, :1]), coords], dim=-1),
        shape=torch.Size([1, attr_volume.shape[1], *prepared["grid_size"].tolist()]),
        grid=((positions - aabb[0]) / voxel_size).reshape(1, -1, 3),
        mode="trilinear",
    )
    clock = _lap(timings, "project_sample", clock)

    mask = mask.cpu().numpy()
    raw = {
        name: np.clip(attrs[..., attr_layout[name]].cpu().numpy() * 255, 0, 255).astype(
            np.uint8
        )
        for name in ["base_color", "metallic", "roughness", "alpha"]
    }
    maps = fill_maps(raw, (~mask).astype(np.uint8), fill)
    _lap(timings, "inpaint", clock)
    return maps


def fill_maps(raw, missing, fill):
    """raw: name -> (H, W, channels) uint8 as sliced from the attribute grid (base_color 3, others 1).

    Returns the same shapes with uncovered texels filled: (H, W, 3) and (H, W, 1)."""
    if fill == "nearest":
        return nearest_fill(raw, missing)
    if fill == "inpaint":
        import cv2

        # cv2.inpaint drops a single channel axis, so the 1-channel maps get it back.
        return {
            "base_color": cv2.inpaint(raw["base_color"], missing, 3, cv2.INPAINT_TELEA),
            **{
                name: cv2.inpaint(raw[name], missing, 1, cv2.INPAINT_TELEA)[..., None]
                for name in ["metallic", "roughness", "alpha"]
            },
        }
    raise ValueError("fill은 inpaint 또는 nearest입니다: " + str(fill))


def assemble(prepared, maps, timings=None):
    import trimesh
    import trimesh.visual
    from PIL import Image

    clock = time.perf_counter()
    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=Image.fromarray(
            np.concatenate([maps["base_color"], maps["alpha"]], axis=-1)
        ),
        baseColorFactor=np.array([255, 255, 255, 255], dtype=np.uint8),
        metallicRoughnessTexture=Image.fromarray(
            np.concatenate(
                [np.zeros_like(maps["metallic"]), maps["roughness"], maps["metallic"]],
                axis=-1,
            )
        ),
        metallicFactor=1.0,
        roughnessFactor=1.0,
        alphaMode="OPAQUE",
        doubleSided=not prepared["remesh"],
    )
    vertices_np = prepared["out_vertices"].cpu().numpy()
    normals_np = prepared["out_normals"].cpu().numpy()
    uvs_np = prepared["out_uvs"].cpu().numpy()
    vertices_np[:, 1], vertices_np[:, 2] = vertices_np[:, 2], -vertices_np[:, 1]
    normals_np[:, 1], normals_np[:, 2] = normals_np[:, 2], -normals_np[:, 1]
    uvs_np[:, 1] = 1 - uvs_np[:, 1]
    result = trimesh.Trimesh(
        vertices=vertices_np,
        faces=prepared["out_faces"].cpu().numpy(),
        vertex_normals=normals_np,
        process=False,
        visual=trimesh.visual.TextureVisuals(uv=uvs_np, material=material),
    )
    _lap(timings, "assemble", clock)
    return result


def to_glb(
    vertices: torch.Tensor,
    faces: torch.Tensor,
    attr_volume: torch.Tensor,
    coords: torch.Tensor,
    attr_layout: Dict[str, slice],
    aabb,
    voxel_size: Union[float, list, tuple, np.ndarray, torch.Tensor],
    options: BakeOptions = BakeOptions(),
    timings=None,
    raster_stats=None,
    info=None,
):
    """Same output as o_voxel.postprocess.to_glb for the remesh/simplify paths.

    상류의 낱개 설정 인자는 `options`(BakeOptions, 기본값 같음)로 받는다.
    `timings` (dict) receives seconds per step; `raster_stats` (dict) receives candidate counts;
    `options.fill` chooses how texels outside the UV charts are filled (see sample_maps);
    `options` and `info` are passed to prepare_uv_mesh.
    """
    texture_size = options.texture_size
    prepared = prepare_uv_mesh(
        vertices,
        faces,
        aabb,
        voxel_size,
        options,
        timings=timings,
        info=info,
    )
    clock = _lap(None, "", time.perf_counter())
    face_id, weights = rasterize_uv(
        prepared["out_uvs"], prepared["out_faces"], texture_size, stats=raster_stats
    )
    mask, positions = texel_positions(prepared, face_id, weights)
    _lap(timings, "rasterize", clock)
    if raster_stats is not None:
        raster_stats.update(
            faces=int(prepared["out_faces"].shape[0]),
            covered_texels=int(mask.sum().item()),
            bbox_candidates=bbox_candidates(
                prepared["out_uvs"], prepared["out_faces"], texture_size
            ),
        )
    maps = sample_maps(
        prepared,
        attr_volume.cuda(),
        coords.cuda(),
        attr_layout,
        mask,
        positions,
        timings=timings,
        fill=options.fill,
    )
    return assemble(prepared, maps, timings=timings)
