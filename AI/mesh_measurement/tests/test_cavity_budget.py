"""216: small-file parity, bounded large budgets, and fail-closed timeouts."""

import hashlib
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import trimesh

from mesh_measurement import cavity_analysis, cavity_containment
from mesh_measurement.cavity_analysis import (
    inspect_cavity_file,
    inspect_cavity_geometry,
)
from mesh_measurement.cavity_budget import cavity_time_budget
from mesh_measurement.cavity_settings import CavitySettings, cavity_settings_hash
from mesh_measurement.measurement import Limits, MeasurementError, load_geometry_file
from tools.cavity_fixtures import closed_box

MIB = 1024 * 1024


class CavityBudgetTests(unittest.TestCase):
    def test_source_byte_boundaries_and_cap(self):
        for size, seconds in (
            (1, 30),
            (10 * MIB - 1, 30),
            (10 * MIB, 30),
            (10 * MIB + 1, 60),
            (20 * MIB, 60),
            (20 * MIB + 1, 90),
            (30 * MIB, 90),
            (50 * MIB, 150),
            (100 * MIB, 300),
        ):
            with self.subTest(size=size):
                budget = cavity_time_budget(12, CavitySettings(), Limits(), size)
                self.assertEqual(budget["effectiveSeconds"], seconds)
                self.assertEqual(budget["basis"], "SOURCE_BYTES")
                self.assertFalse(budget["hardDeadlineEnforced"])

    def test_geometry_uses_explicit_binary_equivalent_not_unknown_file_size(self):
        for faces, expected in ((209713, 30), (209714, 60), (2097150, 300)):
            budget = cavity_time_budget(faces, CavitySettings(), Limits())
            self.assertEqual(budget["effectiveSeconds"], expected)
            self.assertEqual(budget["basis"], "BINARY_STL_EQUIVALENT")
            self.assertEqual(budget["sizeBytes"], 84 + 50 * faces)

    def test_small_source_keeps_30_even_for_dense_obj_like_geometry(self):
        budget = cavity_time_budget(300000, CavitySettings(), Limits(), 10 * MIB)
        self.assertEqual(budget["effectiveSeconds"], 30)

    def test_explicit_fixed_cap_and_custom_base_are_respected(self):
        fixed = cavity_time_budget(
            12, CavitySettings(max_timeout_seconds=30), Limits(), 100 * MIB
        )
        self.assertEqual(fixed["effectiveSeconds"], 30)
        bounded = cavity_time_budget(
            12,
            CavitySettings(timeout_seconds=10, max_timeout_seconds=50),
            Limits(),
            100 * MIB,
        )
        self.assertEqual(bounded["effectiveSeconds"], 50)

    def test_invalid_time_settings_and_metadata_cannot_bypass_cap(self):
        for kwargs in (
            {"max_timeout_seconds": 301},
            {"max_timeout_seconds": 29},
            {"max_timeout_seconds": True},
            {"max_timeout_seconds": float("inf")},
            {"timeout_seconds": 301},
        ):
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError):
                CavitySettings(**kwargs)
        for size in (0, -1, True, 1.0, 100 * MIB + 1):
            with self.subTest(size=size), self.assertRaises(MeasurementError):
                cavity_time_budget(12, CavitySettings(), Limits(), size)

    def test_time_policy_is_in_settings_hash(self):
        self.assertNotEqual(
            cavity_settings_hash(CavitySettings()),
            cavity_settings_hash(CavitySettings(max_timeout_seconds=30)),
        )

    def _at_elapsed_50(
        self, mesh, settings=CavitySettings(), source_size_bytes=25 * MIB
    ):
        with (
            patch.object(
                cavity_analysis, "time", SimpleNamespace(monotonic=lambda: 100.0)
            ),
            patch.object(
                cavity_containment, "time", SimpleNamespace(monotonic=lambda: 150.0)
            ),
        ):
            return inspect_cavity_geometry(
                mesh, "MM", settings, source_size_bytes=source_size_bytes
            )

    def test_large_file_can_finish_after_old_30_without_changing_detection(self):
        for mesh, expected in ((closed_box(), True), (trimesh.creation.box(), False)):
            result = self._at_elapsed_50(mesh)
            self.assertEqual(result["state"], "MEASURED")
            self.assertEqual(result["hasEnclosedCavity"], expected)
            self.assertEqual(result["timeBudget"]["effectiveSeconds"], 90)
            self.assertFalse(result["quoteReady"])
            old = self._at_elapsed_50(mesh, CavitySettings(max_timeout_seconds=30))
            self.assertEqual(old["reasonCode"], "CAVITY_TIMEOUT")
            self.assertIsNone(old["hasEnclosedCavity"])

    def test_small_source_still_times_out_after_30(self):
        result = self._at_elapsed_50(closed_box(), source_size_bytes=10 * MIB)
        self.assertEqual(result["reasonCode"], "CAVITY_TIMEOUT")
        self.assertEqual(result["state"], "NOT_RUN")
        self.assertIsNone(result["hasEnclosedCavity"])
        self.assertEqual(result["shells"], [])

    def test_new_large_deadline_expiry_clears_partial_results(self):
        with (
            patch.object(
                cavity_analysis, "time", SimpleNamespace(monotonic=lambda: 100.0)
            ),
            patch.object(
                cavity_containment, "time", SimpleNamespace(monotonic=lambda: 401.0)
            ),
        ):
            result = inspect_cavity_geometry(
                closed_box(), "MM", source_size_bytes=100 * MIB
            )
        self.assertEqual(result["reasonCode"], "CAVITY_TIMEOUT")
        self.assertIsNone(result["hasEnclosedCavity"])
        self.assertIsNone(result["cavityCount"])
        self.assertEqual(result["containmentEvidence"], [])

    def test_file_size_is_from_same_bytes_as_hash_and_source_is_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "sealed.stl"
            closed_box().export(path)
            before = path.read_bytes()
            _, metadata = load_geometry_file(path, "MM")
            self.assertEqual(metadata["sourceSizeBytes"], len(before))
            result = inspect_cavity_file(path, "MM")
            self.assertTrue(result["hasEnclosedCavity"])
            self.assertEqual(result["timeBudget"]["basis"], "SOURCE_BYTES")
            self.assertEqual(result["timeBudget"]["sizeBytes"], len(before))
            self.assertEqual(result["sourceSha256"], hashlib.sha256(before).hexdigest())
            self.assertEqual(path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
