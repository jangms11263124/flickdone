"""A performance target must not silently become a measurement cutoff."""

from dataclasses import replace
from itertools import chain, repeat
import unittest

import trimesh

from mesh_measurement.inspection import inspect_geometry
from mesh_measurement.local_wall import inspect_local_wall
from mesh_measurement.wall_settings import WallSettings, wall_settings_hash


class WallTimePolicyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mesh = trimesh.creation.box()
        cls.inspection = inspect_geometry(cls.mesh, "MM")

    def measure(self, elapsed, settings=WallSettings()):
        clock = chain((0,), repeat(elapsed)).__next__
        return inspect_local_wall(self.mesh, self.inspection, settings, clock)

    def test_completed_probes_after_performance_target_are_retained(self):
        result = self.measure(31)
        self.assertEqual(WallSettings().local_timeout_seconds, 120)
        self.assertEqual(result["state"], "PROBED")
        self.assertEqual(result["minimumObservedMm"], 1.0)
        self.assertTrue(result["allFaceProbesCompleted"])
        self.assertFalse(result["globalCoverageVerified"])

    def test_explicit_old_cutoff_still_expires(self):
        result = self.measure(31, WallSettings(local_timeout_seconds=30))
        self.assertEqual(result["state"], "FAILED")
        self.assertEqual(result["reasonCode"], "LOCAL_WALL_TIME_LIMIT")
        self.assertIsNone(result["minimumObservedMm"])

    def test_resource_limit_still_expires_at_boundary(self):
        for elapsed in (120, 121):
            with self.subTest(elapsed=elapsed):
                result = self.measure(elapsed)
                self.assertEqual(result["state"], "FAILED")
                self.assertEqual(result["reasonCode"], "LOCAL_WALL_TIME_LIMIT")
                self.assertIsNone(result["minimumObservedMm"])
                self.assertIsNone(result["witness"])
                self.assertFalse(result["allFaceProbesCompleted"])

    def test_batch_that_finishes_late_cannot_publish_partial_measurement(self):
        clock = iter((0, 0, 0, 121)).__next__
        result = inspect_local_wall(self.mesh, self.inspection, WallSettings(), clock)
        self.assertEqual(result["reasonCode"], "LOCAL_WALL_TIME_LIMIT")
        self.assertIsNone(result["minimumObservedMm"])
        self.assertIsNone(result["excludedObservation"])
        self.assertFalse(result["allFaceProbesCompleted"])

    def test_timeout_is_versioned_in_settings_hash_and_remains_bounded(self):
        settings = WallSettings()
        self.assertNotEqual(
            wall_settings_hash("inspection", settings),
            wall_settings_hash(
                "inspection", replace(settings, local_timeout_seconds=30)
            ),
        )
        for value in (True, 0, -1, 121, float("inf"), float("nan")):
            with self.subTest(value=value), self.assertRaises(ValueError):
                WallSettings(local_timeout_seconds=value)


if __name__ == "__main__":
    unittest.main()
