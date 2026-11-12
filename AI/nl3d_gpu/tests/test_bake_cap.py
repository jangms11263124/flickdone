"""Big decoder meshes are remeshed on a coarser grid so the remesh needs less memory (bundle 43)."""

import unittest

import _paths  # noqa: F401
from nl3d_gpu.bake import MIN_REMESH_SIDE, REMESHED_FACES_TESTED, remesh_side, remesh_warnings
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
            # The grid area (the remesh's memory) shrinks at least by the share of the decoder
            # faces under the cap. The remeshed faces are not held to the cap.
            self.assertLessEqual((side / 1024) ** 2, CAP / faces)

    def test_the_grid_never_drops_below_the_floor(self):
        self.assertEqual(remesh_side(1024, 500_000_000, CAP), MIN_REMESH_SIDE)

    def test_no_cap_keeps_the_grid(self):
        self.assertEqual(remesh_side(1024, 40_000_000, 0), 1024)


class RemeshWarningTests(unittest.TestCase):
    def test_bundle_44_remeshes_need_no_warning(self):
        # grid 800 and 832 with 31.8M and 37.7M remeshed faces baked with 11 GiB or more free
        self.assertEqual(remesh_warnings(1024, 800, 31_808_612), [])
        self.assertEqual(remesh_warnings(1024, 832, 37_728_088), [])
        self.assertEqual(remesh_warnings(1024, 1024, 22_573_768), [])

    def test_more_remeshed_faces_than_tested_are_flagged(self):
        self.assertEqual(
            remesh_warnings(1024, 1024, REMESHED_FACES_TESTED + 1), ["REMESHED_FACES_ABOVE_TESTED"]
        )

    def test_a_grid_held_at_the_floor_is_flagged(self):
        self.assertEqual(
            remesh_warnings(1024, MIN_REMESH_SIDE, 30_000_000), ["REMESH_AT_MIN_SIDE"]
        )
        self.assertEqual(remesh_warnings(MIN_REMESH_SIDE, MIN_REMESH_SIDE, 30_000_000), [])


if __name__ == "__main__":
    unittest.main()
