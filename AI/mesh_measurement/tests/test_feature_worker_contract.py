"""Current BE gate until its agreed incomplete-feature acceptance is deployed.

MR !121 accepts changing this gate in BE first. These tests describe the current
consumer, not the desired post-deployment contract; update them with that BE change.
"""

import importlib
import importlib.util
from pathlib import Path
import sys
import unittest

import trimesh

from mesh_measurement.feature_analysis import inspect_feature_geometry
from tools.feature_adversarial_cases import compound_prisms

WORKER = Path(__file__).resolve().parents[3] / "backend/worker"
sys.path.insert(0, str(WORKER))
WorkerError = importlib.import_module("analysis_worker.models").WorkerError
validate_measurements = importlib.import_module(
    "analysis_worker.results"
).validate_measurements

_spec = importlib.util.spec_from_file_location(
    "feature_worker_reference", WORKER / "tests/fixtures.py"
)
if _spec is None or _spec.loader is None:
    raise RuntimeError("Worker validation fixture unavailable")
_fixtures = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_fixtures)


class FeatureWorkerContractTests(unittest.TestCase):
    def test_partial_positive_and_absence_candidate_are_not_complete_worker_results(
        self,
    ):
        validate_measurements(_fixtures.measurement())
        for mesh in (compound_prisms(), trimesh.creation.box()):
            feature = inspect_feature_geometry(mesh, "MM")
            # Fill other fields with an accepted BE fixture so the feature state is
            # what prevents success, rather than the absence of unrelated fields.
            value = _fixtures.measurement() | {
                "minFeatureMm": feature["minFeatureMm"],
                "measurementStatus": feature["measurementStatus"],
            }
            with self.assertRaises(WorkerError) as failure:
                validate_measurements(value)
            self.assertEqual(failure.exception.code, "INCOMPLETE_MEASUREMENTS")

    def test_copying_observed_number_into_unfinished_feature_is_rejected(self):
        feature = inspect_feature_geometry(compound_prisms(), "MM")
        value = _fixtures.measurement() | {
            "minFeatureMm": feature["minimumAttachedFeatureMm"],
            "measurementStatus": feature["measurementStatus"],
        }
        with self.assertRaises(WorkerError) as failure:
            validate_measurements(value)
        self.assertEqual(failure.exception.code, "INVALID_MEASUREMENT_STATUS")


if __name__ == "__main__":
    unittest.main()
