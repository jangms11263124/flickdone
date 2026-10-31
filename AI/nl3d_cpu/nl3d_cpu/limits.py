"""Service limits the CPU stage output must respect (contract docs/ai/213-nl3d-contract.md)."""

from itertools import permutations

BUILD_VOLUME_MM = (200.0, 125.0, 210.0)
# A result is registered as an ordinary upload (backend MAX_FILE_BYTES = 100 MiB). Binary STL is an
# 84-byte header plus 50 bytes per triangle, so 100 MiB holds 2,097,150 triangles.
MAX_STL_BYTES = 100 * 1024 * 1024
MAX_STL_FACES = (MAX_STL_BYTES - 84) // 50


def stl_bytes(faces):
    return 84 + 50 * int(faces)


def fits_build_volume(extents, volume=BUILD_VOLUME_MM):
    """True if one of the 6 axis-aligned orientations fits (pricing policy: allow_rotation)."""
    return any(
        all(e <= v for e, v in zip(p, volume))
        for p in permutations(map(float, extents))
    )


def fit_factor(extents, volume=BUILD_VOLUME_MM, margin=0.99):
    """Uniform scale (<= 1) that makes the best orientation fit the build volume."""
    need = min(
        max(e / v for e, v in zip(p, volume)) for p in permutations(map(float, extents))
    )
    return 1.0 if need <= 1.0 else margin / need
