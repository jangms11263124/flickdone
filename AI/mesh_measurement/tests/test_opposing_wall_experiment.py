from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement import local_wall, wall_rays
from mesh_measurement.wall_analysis import inspect_wall_geometry
from tools.evaluate_opposing_wall import summarize_official
from tools.opposing_wall_fixtures import attached_tetrahedral_tip
from tools.opposing_wall_trace import (
    LocalRayTrace,
    filtered_observation,
    refined_target_dots,
)


class OpposingExperimentTests(unittest.TestCase):
    def fake_mesh(self):
        return SimpleNamespace(
            face_normals=np.array([[1.0, 0, 0], [0, 1.0, 0], [-1.0, 0, 0]]),
            faces=np.array([[0, 1, 2], [0, 1, 3], [0, 2, 3]]),
            vertex_faces=np.tile([0, 1, 2], (4, 1)),
        )

    def recover(self, options, valid):
        with patch(
            "mesh_measurement.wall_rays._candidate_distances",
            side_effect=[
                (np.array([3.0]), np.array([False])),
                (np.array(options), np.array(valid)),
            ],
        ):
            return refined_target_dots(
                self.fake_mesh(),
                np.zeros((1, 3)),
                np.ones((1, 3)),
                np.array([2]),
                np.array([0]),
                np.array([2.0]),
            )

    def test_refined_neighbor_normal_replaces_initial_hit_normal(self):
        data = self.recover([3.0, 2.0, 4.0], [False, True, False])
        self.assertEqual(data["initialDots"][0], -1)
        self.assertEqual(data["maxDots"][0], 0)
        self.assertEqual(data["fallbackRays"], 1)
        self.assertEqual(data["refinedHitCandidates"][0], [1])

    def test_equal_distance_fallback_keeps_normal_ambiguity(self):
        data = self.recover([2.0, 2.0, 4.0], [True, True, False])
        self.assertEqual(data["minDots"][0], -1)
        self.assertEqual(data["maxDots"][0], 0)
        self.assertEqual(data["ambiguousFallbackRays"], 1)
        self.assertEqual(data["refinedHitCandidates"][0], [0, 1])

    def test_unresolved_distance_cannot_fabricate_a_target_normal(self):
        with self.assertRaises(ValueError):
            self.recover([3.0, 4.0, 5.0], [True, True, True])

    def test_no_qualified_observation_is_unknown_not_zero_or_pass(self):
        trace = LocalRayTrace()
        trace.data = {"maxDots": np.array([-0.3])}
        result = filtered_observation(trace, -0.5)
        self.assertEqual(result["state"], "NOT_RUN")
        self.assertEqual(result["reasonCode"], "NO_OPPOSING_HIT")
        self.assertIsNone(result["minimumMm"])

    def test_cutoff_includes_boundary_without_weakening_it(self):
        trace = LocalRayTrace()
        trace.data = {
            "maxDots": np.array([-0.5, -0.4999, -0.5001]),
            "minDots": np.array([-0.5, -0.4999, -0.5001]),
            "values": np.array([0.3, 0.1, 0.4]),
            "sourceIds": np.array([0, 1, 2]),
            "points": np.zeros((3, 3)),
            "directions": np.tile([0, 0, 1.0], (3, 1)),
            "initialHitIds": np.array([3, 4, 5]),
            "refinedHitCandidates": {},
        }
        observed = filtered_observation(trace, -0.5)
        self.assertEqual(observed["minimumMm"], 0.3)
        self.assertEqual(observed["acceptedProbeCount"], 2)

    def test_context_restores_runtime_callables_even_on_error(self):
        ray, refine = local_wall.ray_thickness, wall_rays._refine_hits
        with self.assertRaises(RuntimeError):
            with LocalRayTrace():
                raise RuntimeError("stop")
        self.assertIs(local_wall.ray_thickness, ray)
        self.assertIs(wall_rays._refine_hits, refine)

    def test_observation_trace_preserves_actual_measurements_and_settings_hash(self):
        mesh = trimesh.creation.box(extents=(20, 20, 0.3))
        plain = inspect_wall_geometry(mesh, "MM")
        with LocalRayTrace() as trace:
            observed = inspect_wall_geometry(mesh, "MM")
        self.assertIsNone(trace.error)
        for key in (
            "wallThicknessP01Mm",
            "localWallInspection",
            "settingsHash",
            "quoteReady",
        ):
            self.assertEqual(observed[key], plain[key])
        self.assertAlmostEqual(filtered_observation(trace, -0.5)["minimumMm"], 0.3)

    def test_regular_tetra_can_have_no_opposing_hit_despite_valid_raw_probes(self):
        mesh = trimesh.Trimesh(
            np.array([[1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]]) * 0.1,
            [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]],
            process=False,
        )
        mesh.fix_normals()
        with LocalRayTrace() as trace:
            result = inspect_wall_geometry(mesh, "MM")
        self.assertEqual(result["localWallInspection"]["state"], "NOT_RUN")
        self.assertGreater(result["localWallInspection"]["rawMinimumObservedMm"], 0)
        self.assertEqual(
            filtered_observation(trace, -0.5)["reasonCode"], "NO_OPPOSING_HIT"
        )

    def test_partial_official_execution_cannot_claim_completion(self):
        report = {"planned": 100, "official": [], "runError": "INTERRUPTED"}
        summarize_official(report)
        self.assertEqual(report["completion"], "INCOMPLETE")
        self.assertEqual(report["unexecuted"], 100)

    def test_opposing_filter_can_remove_tip_evidence_while_body_stays_probed(self):
        mesh = attached_tetrahedral_tip()
        self.assertTrue(mesh.is_watertight)
        with LocalRayTrace() as trace:
            result = inspect_wall_geometry(mesh, "MM")
        self.assertAlmostEqual(result["wallThicknessP01Mm"], 1)
        self.assertLess(result["localWallInspection"]["rawMinimumObservedMm"], 0.4)
        strict = filtered_observation(trace, -0.5)
        self.assertEqual(strict["state"], "PROBED")
        self.assertAlmostEqual(strict["minimumMm"], 1)
        self.assertLess(filtered_observation(trace, -0.2)["minimumMm"], 0.4)
