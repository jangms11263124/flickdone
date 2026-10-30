"""Partial or absent official runs cannot claim overall agreement."""

import json
from pathlib import Path
import tempfile
import unittest

from tools.evaluate_wall import official_cases
from tools.faceted_wall_reference import parallel_side_reference
import numpy as np
import trimesh


class WallEvaluationTests(unittest.TestCase):
    def test_parallel_face_probe_matches_independent_polygon_formula(self):
        mesh = trimesh.creation.annulus(r_min=4, r_max=5, height=30, sections=64)
        result = parallel_side_reference(mesh)
        self.assertAlmostEqual(result["referenceMm"], np.cos(np.pi / 64), delta=1e-10)
        self.assertFalse(result["independentManufacturingTruth"])
        with self.assertRaises(ValueError):
            parallel_side_reference(trimesh.creation.box())

    def test_missing_and_wrong_archive_have_no_overall_agreement(self):
        manifest = Path(__file__).parent / "fixtures/official-dataset-v1.json"
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "wrong.zip"
            for exists in (False, True):
                with self.subTest(exists=exists):
                    if exists:
                        path.write_bytes(b"not the official archive")
                    result = official_cases(path, manifest)
                    self.assertEqual(result["planned"], 100)
                    self.assertEqual(result["executed"], 0)
                    self.assertEqual(result["unexecuted"], 100)
                    self.assertEqual(result["completion"], "INCOMPLETE")
                    self.assertIsNone(result["referenceAgreementRate"])
                    self.assertIsNone(result["globalDfmAccuracy"])
                    json.dumps(result, allow_nan=False)
