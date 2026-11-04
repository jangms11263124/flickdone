from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools.benchmark_container_workers import command, execute, parse_record, summarize
from tools.benchmark_spatial_worker import _cpu_evidence


class ContainerCapacityTests(unittest.TestCase):
    def test_command_keeps_paths_as_arguments_and_applies_individual_limits(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "repo with spaces"
            args = command(Path(folder) / "docker", repo, repo / "part.stl", "probe")
        self.assertIn("--cpus=2", args)
        self.assertIn("--memory=5g", args)
        self.assertIn("--memory-swap=5g", args)
        self.assertIn("--network=none", args)
        self.assertIn("--pull=never", args)
        self.assertEqual(sum("type=bind" in arg for arg in args), 1)
        self.assertNotIn("--env-file", args)

    def test_source_outside_mount_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with self.assertRaises(ValueError):
                command(root / "docker", root / "repo", root / "outside.stl", "probe")

    def test_missing_or_corrupt_output_is_never_success(self):
        self.assertFalse(parse_record("warning\n{broken json\n[]")["completed"])
        self.assertFalse(parse_record('{"unrelated":true}')["completed"])
        self.assertEqual(
            parse_record('warning\n{"completed":false}'), {"completed": False}
        )

    def test_summary_retains_failure_and_does_not_claim_simultaneous_peak(self):
        jobs = [
            {
                "exitCode": 0,
                "result": {
                    "completed": True,
                    "diagnosticsComplete": True,
                    "partialResultRejected": True,
                    "quoteReady": False,
                    "cgroupMemory": {"peakBytes": 100},
                },
            },
            {
                "exitCode": 1,
                "result": {"completed": False, "cgroupMemory": {"peakBytes": 200}},
            },
        ]
        record = summarize(jobs, 5)
        self.assertEqual(record["passed"], 1)
        self.assertEqual(record["planned"], 2)
        self.assertEqual(record["executed"], 2)
        self.assertEqual(record["sumIndividualPeaksUpperBoundBytes"], 300)
        self.assertIsNone(summarize(jobs[:1], 1)["sumIndividualPeaksUpperBoundBytes"])

    def test_timeout_removes_only_its_own_uuid_named_container(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            error = subprocess.TimeoutExpired("test", 420)
            with patch(
                "tools.benchmark_container_workers.subprocess.run",
                side_effect=[error, subprocess.CompletedProcess([], 0)],
            ) as run:
                result = execute(root / "docker", root, root / "source.stl")
        self.assertFalse(result["result"]["completed"])
        self.assertIsNone(result["exitCode"])
        launch, cleanup = [call.args[0] for call in run.call_args_list]
        name = launch[launch.index("--name") + 1]
        self.assertTrue(name.startswith("orinu-170-probe-"))
        self.assertEqual(cleanup, [launch[0], "rm", "-f", name])

    def test_missing_memory_evidence_is_not_summed_as_zero(self):
        job = {"exitCode": 1, "result": {"completed": False}}
        self.assertIsNone(summarize([job, job], 1)["sumIndividualPeaksUpperBoundBytes"])

    def test_cpu_measurement_uses_usage_delta_not_configured_threads(self):
        before = {"usageUsec": 1_000_000, "cpuMax": "400000 100000"}
        after = {"usageUsec": 4_000_000, "cpuMax": "400000 100000"}
        result = _cpu_evidence(before, after, 2)
        self.assertEqual(result["cpuSeconds"], 3)
        self.assertEqual(result["averageCpusUsed"], 1.5)

    def test_cpu_evidence_is_unknown_off_linux(self):
        absent = {"usageUsec": None, "cpuMax": None}
        self.assertIsNone(_cpu_evidence(absent, absent, 2)["averageCpusUsed"])
