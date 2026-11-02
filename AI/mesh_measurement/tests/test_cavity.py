"""Topology, winding, provenance, and fail-closed semantics for sealed cavities."""

import hashlib
import json
import math
from pathlib import Path
import tempfile
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.cavity_analysis import (
    inspect_cavity_geometry,
    inspect_cavity_file,
)
from mesh_measurement.cavity_settings import CavitySettings, cavity_settings_hash
from mesh_measurement import cavity_containment
from mesh_measurement.cavity_containment import shell_inside
from mesh_measurement.measurement import Limits
from tools.cavity_fixtures import (
    closed_box,
    cup,
    vented_housing,
    two_cavities,
    island_in_cavity,
)
from tools.cavity_rule_preview import preview_cavity_rule


class CavityTests(unittest.TestCase):
    def test_bbox_inclusion_does_not_prove_geometric_containment(self):
        ring = trimesh.creation.torus(
            major_radius=3, minor_radius=0.5, major_sections=24, minor_sections=12
        )
        inner = trimesh.creation.box(extents=[0.5, 0.5, 0.5])
        self.assertTrue(np.all(inner.bounds[0] > ring.bounds[0]))
        self.assertTrue(np.all(inner.bounds[1] < ring.bounds[1]))
        inside, proof = shell_inside(
            inner, ring, CavitySettings(), time.monotonic() + 30
        )
        self.assertFalse(inside)
        self.assertEqual(proof["method"], "FLOAT64_WINDING")
        result = inspect_cavity_geometry(trimesh.util.concatenate((ring, inner)), "MM")
        self.assertEqual(result["state"], "MEASURED")
        self.assertFalse(result["hasEnclosedCavity"])
        self.assertEqual(sorted(r["depth"] for r in result["shells"]), [0, 0])

    def test_four_alternating_shells_have_two_void_boundaries(self):
        shells = []
        for i, size in enumerate((8, 6, 4, 2)):
            mesh = trimesh.creation.box(extents=[size] * 3)
            if i % 2:
                mesh.invert()
            shells.append(mesh)
        result = inspect_cavity_geometry(trimesh.util.concatenate(shells), "MM")
        self.assertEqual(result["state"], "MEASURED")
        self.assertEqual(result["cavityCount"], 2)
        self.assertEqual(sorted(r["depth"] for r in result["shells"]), [0, 1, 2, 3])

    def test_policy_comparison_is_only_the_cavity_rule(self):
        policy = {"dfm_rules": {"enclosed_cavity": {"result": "WARN"}}}
        result = inspect_cavity_geometry(closed_box(), "MM")
        self.assertEqual(preview_cavity_rule(result, policy), "WARN")
        self.assertFalse(result["quoteReady"])
        clear = inspect_cavity_geometry(cup(), "MM")
        self.assertEqual(preview_cavity_rule(clear, policy), "PASS_RULE_ONLY")
        self.assertFalse(clear["quoteReady"])
        result.update(state="NOT_RUN", hasEnclosedCavity=None)
        self.assertEqual(preview_cavity_rule(result, policy), "INCOMPLETE")

    def test_diagnostic_budget_exhaustion_remains_unknown(self):
        mesh = trimesh.creation.cylinder(radius=1, height=2, sections=2200)
        result = inspect_cavity_geometry(mesh, "MM")
        self.assertEqual(result["state"], "NOT_RUN")
        self.assertEqual(result["reasonCode"], "CAVITY_DIAGNOSTICS_INCOMPLETE")
        self.assertIsNone(result["hasEnclosedCavity"])

    def test_clearance_parameter_changes_unknown_not_to_false(self):
        mesh = closed_box(inner_extent=6 - 0.0001)
        normal = inspect_cavity_geometry(mesh, "MM")
        conservative = inspect_cavity_geometry(
            mesh, "MM", CavitySettings(clearance_mm=0.0001)
        )
        self.assertTrue(normal["hasEnclosedCavity"])
        self.assertEqual(conservative["state"], "NOT_RUN")
        self.assertIsNone(conservative["hasEnclosedCavity"])

    def test_solid_and_sealed_are_both_watertight_but_differ(self):
        for mesh, expected in ((trimesh.creation.box(), False), (closed_box(), True)):
            result = inspect_cavity_geometry(mesh, "MM")
            self.assertEqual(result["state"], "MEASURED")
            self.assertTrue(result["diagnostics"]["isWatertight"])
            self.assertEqual(result["hasEnclosedCavity"], expected)
            self.assertFalse(result["quoteReady"])

    def test_disjoint_parts_are_not_cavities(self):
        a, b = trimesh.creation.box(), trimesh.creation.box()
        b.apply_translation([3, 0, 0])
        result = inspect_cavity_geometry(trimesh.util.concatenate((a, b)), "MM")
        self.assertEqual(result["state"], "MEASURED")
        self.assertEqual(len(result["shells"]), 2)
        self.assertFalse(result["hasEnclosedCavity"])

    def test_open_cup_and_small_drains_are_not_sealed(self):
        for mesh in (cup(), vented_housing(0.2), vented_housing(0.001)):
            result = inspect_cavity_geometry(mesh, "MM")
            self.assertEqual(result["state"], "MEASURED")
            self.assertTrue(result["diagnostics"]["isWatertight"])
            self.assertFalse(result["hasEnclosedCavity"])
            self.assertFalse(result["drainageManufacturabilityVerified"])

    def test_torus_hole_is_connected_to_outside(self):
        mesh = trimesh.creation.torus(
            major_radius=2, minor_radius=0.5, major_sections=24, minor_sections=12
        )
        result = inspect_cavity_geometry(mesh, "MM")
        self.assertEqual(result["state"], "MEASURED")
        self.assertFalse(result["hasEnclosedCavity"])

    def test_multiple_voids_and_nested_material_island(self):
        for mesh, count, depths in (
            (two_cavities(), 2, [0, 1, 1]),
            (island_in_cavity(), 1, [0, 1, 2]),
        ):
            result = inspect_cavity_geometry(mesh, "MM")
            self.assertEqual(result["state"], "MEASURED")
            self.assertEqual(result["cavityCount"], count)
            self.assertEqual(sorted(r["depth"] for r in result["shells"]), depths)

    def test_same_orientation_nested_shells_are_ambiguous(self):
        result = inspect_cavity_geometry(closed_box(inner_outward=True), "MM")
        self.assertEqual(result["state"], "NOT_RUN")
        self.assertEqual(result["reasonCode"], "CAVITY_ORIENTATION_AMBIGUOUS")
        self.assertIsNone(result["hasEnclosedCavity"])

    def test_near_coincident_shells_are_not_declared_clear(self):
        result = inspect_cavity_geometry(closed_box(inner_extent=6 - 1e-6), "MM")
        self.assertNotEqual(result["state"], "MEASURED")
        self.assertIsNone(result["hasEnclosedCavity"])

    def test_touching_and_broken_meshes_are_not_negative_results(self):
        broken = trimesh.creation.box()
        broken.update_faces(list(range(11)))
        outer, inner = (
            trimesh.creation.box(extents=[6, 6, 6]),
            trimesh.creation.box(extents=[2, 2, 2]),
        )
        inner.apply_translation([2, 0, 0])
        inner.invert()
        for mesh in (broken, trimesh.util.concatenate((outer, inner))):
            result = inspect_cavity_geometry(mesh, "MM")
            self.assertNotEqual(result["state"], "MEASURED")
            self.assertIsNone(result["hasEnclosedCavity"])

    def test_rotation_refinement_and_input_preservation(self):
        mesh = closed_box()
        mesh.apply_transform(trimesh.transformations.rotation_matrix(0.71, [1, 2, 3]))
        mesh.apply_translation([11, -7, 5])
        for target in (mesh, mesh.subdivide()):
            vertices, faces = target.vertices.copy(), target.faces.copy()
            result = inspect_cavity_geometry(target, "MM")
            self.assertTrue(result["hasEnclosedCavity"])
            self.assertEqual(result["state"], "MEASURED")
            np.testing.assert_array_equal(vertices, target.vertices)
            np.testing.assert_array_equal(faces, target.faces)
            json.dumps(result, allow_nan=False)

    def test_files_units_and_source_hash(self):
        with tempfile.TemporaryDirectory() as directory:
            for unit in ("MM", "INCH"):
                mesh = closed_box()
                if unit == "INCH":
                    mesh.apply_scale(1 / 25.4)
                for extension in ("stl", "obj"):
                    path = Path(directory) / f"source-{unit}.{extension}"
                    mesh.export(path)
                    before = hashlib.sha256(path.read_bytes()).hexdigest()
                    result = inspect_cavity_file(path, unit)
                    self.assertTrue(result["hasEnclosedCavity"])
                    self.assertEqual(result["sourceSha256"], before)
                    self.assertEqual(
                        hashlib.sha256(path.read_bytes()).hexdigest(), before
                    )

    def test_limits_and_failures_do_not_leave_boolean(self):
        for settings, reason in (
            (CavitySettings(max_triangles=1), "CAVITY_TRIANGLE_LIMIT_EXCEEDED"),
            (CavitySettings(max_shells=1), "CAVITY_SHELL_LIMIT_EXCEEDED"),
        ):
            result = inspect_cavity_geometry(closed_box(), "MM", settings)
            self.assertEqual(result["reasonCode"], reason)
            self.assertIsNone(result["hasEnclosedCavity"])
        with patch(
            "mesh_measurement.cavity_analysis.classify_shells", side_effect=RuntimeError
        ):
            result = inspect_cavity_geometry(closed_box(), "MM")
        self.assertEqual(result["state"], "FAILED")
        self.assertIsNone(result["hasEnclosedCavity"])

    def _with_deadline_clock(self, real_calls):
        """Deadline checks see the real clock for real_calls checks, then a passed
        deadline. Only cavity_containment's clock is replaced, so the result does
        not depend on the platform clock resolution (MR !115 review)."""
        calls = []

        def monotonic():
            calls.append(None)
            return time.monotonic() if len(calls) <= real_calls else math.inf

        clock = SimpleNamespace(monotonic=monotonic)
        with patch.object(cavity_containment, "time", clock):
            result = inspect_cavity_geometry(closed_box(), "MM")
        return result, len(calls)

    def test_deadline_passed_before_shell_stage_is_not_run(self):
        result, calls = self._with_deadline_clock(real_calls=0)
        self.assertEqual(calls, 1)  # stopped at the check after diagnostics
        self.assertEqual(result["state"], "NOT_RUN")
        self.assertEqual(result["reasonCode"], "CAVITY_TIMEOUT")
        self.assertIsNone(result["hasEnclosedCavity"])
        self.assertIsNone(result["cavityCount"])
        self.assertEqual(result["shells"], [])
        self.assertIsNotNone(result["diagnostics"])

    def test_deadline_passed_during_shell_stage_is_not_run(self):
        result, calls = self._with_deadline_clock(real_calls=1)
        self.assertEqual(calls, 2)  # passed diagnostics, stopped in classify_shells
        self.assertEqual(result["state"], "NOT_RUN")
        self.assertEqual(result["reasonCode"], "CAVITY_TIMEOUT")
        self.assertIsNone(result["hasEnclosedCavity"])
        self.assertEqual(result["containmentEvidence"], [])

    def test_real_clock_with_default_budget_completes(self):
        result, calls = self._with_deadline_clock(real_calls=10**6)
        self.assertGreater(calls, 2)
        self.assertEqual(result["state"], "MEASURED")
        self.assertTrue(result["hasEnclosedCavity"])

    def test_no_cavity_only_face_cap_beyond_common_limits(self):
        self.assertEqual(CavitySettings().max_triangles, Limits().max_triangles)
        mesh = closed_box().subdivide().subdivide().subdivide().subdivide()
        mesh = mesh.subdivide().subdivide()
        self.assertGreater(len(mesh.faces), 20_000)
        result = inspect_cavity_geometry(mesh, "MM")
        self.assertEqual(result["state"], "MEASURED")
        self.assertTrue(result["hasEnclosedCavity"])
        self.assertEqual(result["cavityCount"], 1)

    def test_settings_validation_and_hash(self):
        for kwargs in (
            {"max_shells": 65},
            {"triangle_batch_size": 4097},
            {"max_triangles": True},
            {"max_triangles": Limits().max_triangles + 1},
            {"clearance_mm": float("nan")},
            {"winding_tolerance": 0.5},
        ):
            with self.assertRaises(ValueError):
                CavitySettings(**kwargs)
        self.assertNotEqual(
            cavity_settings_hash(CavitySettings(), Limits()),
            cavity_settings_hash(CavitySettings(clearance_mm=0.001), Limits()),
        )


if __name__ == "__main__":
    unittest.main()
