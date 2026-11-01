"""Service limits the CPU stage output must respect (contract docs/ai/213-nl3d-contract.md)."""

from itertools import permutations

BUILD_VOLUME_MM = (200.0, 125.0, 210.0)
# A result is registered as an ordinary upload (backend MAX_FILE_BYTES = 100 MiB). Binary STL is an
# 84-byte header plus 50 bytes per triangle, so 100 MiB holds 2,097,150 triangles.
MAX_STL_BYTES = 100 * 1024 * 1024
MAX_STL_FACES = (MAX_STL_BYTES - 84) // 50


def stl_bytes(faces):
    return 84 + 50 * int(faces)


def _original_need(extents, volume):
    """Scale over the build volume in the original orientation; x and y may swap (+Z stays up)."""
    x, y, z = map(float, extents)
    bx, by, bz = volume
    return max(z / bz, min(max(x / bx, y / by), max(y / bx, x / by)))


def fits_build_volume(extents, volume=BUILD_VOLUME_MM):
    """True if one of the 6 axis-aligned orientations fits (otherwise the service FAILs)."""
    return any(
        all(e <= v for e, v in zip(p, volume))
        for p in permutations(map(float, extents))
    )


def build_volume_verdict(extents, volume=BUILD_VOLUME_MM):
    """The service's BUILD_VOLUME (backend build-orientation.ts chooseBuildOrientation):
    PASS in the original orientation (x·y swap allowed), WARN if only a rotation fits, else FAIL."""
    if _original_need(extents, volume) <= 1.0:
        return "PASS"
    return "WARN" if fits_build_volume(extents, volume) else "FAIL"


def fit_factor(extents, volume=BUILD_VOLUME_MM, margin=0.99):
    """Uniform scale (<= 1) that fits the original orientation, so a generated result passes
    BUILD_VOLUME without a rotation (+Z is the way the model stands)."""
    need = _original_need(extents, volume)
    return 1.0 if need <= 1.0 else margin / need
