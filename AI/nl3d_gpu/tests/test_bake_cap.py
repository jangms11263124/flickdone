"""Big decoder meshes are remeshed on a coarser grid so CuMesh's simplify has room (bundle 43)."""

import unittest

import _paths  # noqa: F401
from nl3d_gpu.bake import MIN_REMESH_SIDE, remesh_side
from nl3d_gpu.settings import GpuSettings

CAP = GpuSettings().bake_face_cap


def halves_evenly(side):
    while side > 32:
        if side % 2:
            return False
        side //= 2
    return True


class RemeshSideTests(unittest.TestCase):
    def test_meshes_up_to_the_cap_keep_the_decoder_grid(self):
        self.assertEqual(remesh_side(1024, 3_550_000, CAP), 1024)
        self.assertEqual(remesh_side(1024, CAP, CAP), 1024)

    def test_bundle_43_meshes_that_ran_out_of_memory_get_a_coarser_grid(self):
        for faces in (29_100_000, 32_320_000):
            side = remesh_side(1024, faces, CAP)
            self.assertLess(side, 1024)
            self.assertEqual(side % 32, 0)
            self.assertTrue(halves_evenly(side))
            # remeshed faces grow with the side squared: back to about the cap
            self.assertLessEqual(faces * (side / 1024) ** 2, CAP)

    def test_the_grid_never_drops_below_the_floor(self):
        self.assertEqual(remesh_side(1024, 500_000_000, CAP), MIN_REMESH_SIDE)

    def test_no_cap_keeps_the_grid(self):
        self.assertEqual(remesh_side(1024, 40_000_000, 0), 1024)


if __name__ == "__main__":
    unittest.main()
