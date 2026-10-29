from pathlib import Path
import unittest
from unittest.mock import patch

from tools.benchmark_worker_capacity import passed, run_batch


class CapacityTests(unittest.TestCase):
    def test_partial_or_missing_success_is_not_counted(self):
        valid = dict(
            completed=True,
            diagnosticsComplete=True,
            partialResultRejected=True,
            quoteReady=False,
        )
        self.assertTrue(passed(valid))
        for field in ("completed", "diagnosticsComplete", "partialResultRejected"):
            self.assertFalse(passed({**valid, field: False}))
        self.assertFalse(passed({**valid, "quoteReady": True}))
        self.assertFalse(passed({}))

    def test_parallel_batch_keeps_both_inputs_and_failed_job(self):
        def fake(source, unit, deadline):
            return dict(
                source=str(source),
                completed=source.name == "a.stl",
                diagnosticsComplete=True,
                partialResultRejected=True,
                quoteReady=False,
            )

        with (
            patch("tools.benchmark_worker_capacity.benchmark", side_effect=fake),
            patch("tools.benchmark_worker_capacity._cgroup_memory", return_value={}),
        ):
            result = run_batch([Path("a.stl"), Path("b.stl")], 2, 300)
        self.assertEqual(result["planned"], 2)
        self.assertEqual(result["executed"], 2)
        self.assertEqual(result["passed"], 1)
        self.assertEqual([job["source"] for job in result["jobs"]], ["a.stl", "b.stl"])


if __name__ == "__main__":
    unittest.main()
