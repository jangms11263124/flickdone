"""Real worker contract for 110 feature results (MR !121 agreement, S15P31D110-219).

A well-formed unfinished feature status is stored without retry and BE judges it as
incomplete. Copying an observed number or the module's top-level quoteReady=false
into the worker result is still rejected.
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
    def test_partial_positive_and_absence_candidate_are_stored_without_retry(self):
        for mesh in (compound_prisms(), trimesh.creation.box()):
            feature = inspect_feature_geometry(mesh, "MM")
            # Only the status object goes into the integrated result; other fields
            # come from an accepted BE fixture.
            value = _fixtures.measurement() | {
                "minFeatureMm": feature["minFeatureMm"],
                "measurementStatus": feature["measurementStatus"],
            }
            self.assertIs(validate_measurements(value), value)

    def test_copying_module_quote_ready_is_rejected(self):
        feature = inspect_feature_geometry(compound_prisms(), "MM")
        value = _fixtures.measurement() | {
            "minFeatureMm": feature["minFeatureMm"],
            "measurementStatus": feature["measurementStatus"],
            "quoteReady": feature["quoteReady"],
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
