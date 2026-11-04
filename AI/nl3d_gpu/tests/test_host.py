"""Plan C placement: FLUX stays, TRELLIS.2 and Alchemy3D take turns on the GPU."""

import unittest

import _paths  # noqa: F401
from fakes import OutOfMemoryError, fake_host


class ModelHostTests(unittest.TestCase):
    def setUp(self):
        self.host = fake_host()
        self.trellis, self.alchemy = (
            self.host.models["trellis"],
            self.host.models["alchemy"],
        )

    def test_starts_with_flux_on_the_gpu_and_the_3d_models_parked(self):
        self.assertEqual(self.host.flux_device, "cuda")
        self.assertEqual((self.trellis.device, self.alchemy.device), ("cpu", "cpu"))
        self.assertIsNone(self.host.active)
        self.assertIsNone(self.host.loaded)
        self.assertEqual(
            set(self.host.loads), {"flux_seconds", "trellis_seconds", "alchemy_seconds"}
        )

    def test_one_3d_model_on_the_gpu_at_a_time(self):
        self.host.use("trellis")
        self.assertEqual((self.trellis.device, self.alchemy.device), ("cuda", "cpu"))
        self.assertEqual(self.host.loaded, "TRELLIS")
        releases = self.host.cuda.releases
        self.host.use("alchemy")
        self.assertEqual((self.trellis.device, self.alchemy.device), ("cpu", "cuda"))
        self.assertEqual(self.host.loaded, "ALCHEMY")
        # freed before loading the other
        self.assertGreater(self.host.cuda.releases, releases)
        self.assertEqual(self.host.use("alchemy"), 0.0)

    def test_a_model_not_on_the_gpu_cannot_be_used(self):
        self.host.use("trellis")
        self.assertIs(self.host.model("trellis"), self.trellis)
        with self.assertRaises(RuntimeError):
            self.host.model("alchemy")
        with self.assertRaises(ValueError):
            self.host.use("flux")

    def test_a_failed_swap_leaves_nothing_marked_on_the_gpu(self):
        # MR !151 review: TRELLIS went to RAM, Alchemy3D ran out of memory on the way up, and the
        # host still said TRELLIS was on the GPU, so the next use("trellis") skipped the move.
        self.host.use("trellis")
        self.alchemy.move_error = OutOfMemoryError("CUDA out of memory")
        with self.assertRaises(OutOfMemoryError):
            self.host.use("alchemy")
        self.assertIsNone(self.host.active)
        self.assertIsNone(self.host.loaded)
        # the half-moved model is parked again; the other one waits in RAM
        self.assertEqual((self.trellis.device, self.alchemy.device), ("cpu", "cpu"))
        self.host.use("trellis")
        self.assertEqual(self.trellis.device, "cuda")
        self.assertEqual(self.host.loaded, "TRELLIS")
        self.alchemy.move_error = None
        self.host.use("alchemy")
        self.assertEqual((self.trellis.device, self.alchemy.device), ("cpu", "cuda"))

    def test_a_failed_flux_move_is_tried_again(self):
        self.host.flux_to("cpu")
        self.host.flux.move_error = OutOfMemoryError("CUDA out of memory")
        with self.assertRaises(OutOfMemoryError):
            self.host.flux_to("cuda")
        self.assertIsNone(self.host.flux_device)
        self.assertEqual(self.host.flux.device, "cpu")
        self.host.flux.move_error = None
        self.host.flux_to("cuda")
        self.assertEqual(
            (self.host.flux_device, self.host.flux.device), ("cuda", "cuda")
        )

    def test_flux_can_be_parked_and_brought_back(self):
        self.host.flux_to("cpu")
        self.assertEqual((self.host.flux_device, self.host.flux.device), ("cpu", "cpu"))
        self.assertEqual(self.host.flux_to("cpu"), 0.0)
        self.host.flux_to("cuda")
        self.assertEqual(self.host.flux.device, "cuda")


if __name__ == "__main__":
    unittest.main()
