import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("setup-runner-metrics.sh").resolve()
REPO = SCRIPT.parents[2]


@unittest.skipUnless(os.name == "posix", "Requires Linux bash")
class RunnerMetricsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.secret = self.root / "file-variable"
        self.secret.write_text("local-test-password")
        self.calls = self.root / "calls.jsonl"
        binary = self.root / "bin"
        binary.mkdir()
        docker = binary / "docker"
        docker.write_text(
            "#!/usr/bin/env python3\nimport json,os,sys\n"
            "with open(os.environ['DOCKER_CALLS'],'a') as f: f.write(json.dumps(sys.argv[1:])+'\\n')\n"
        )
        docker.chmod(0o700)
        self.env = {**os.environ, "HOME": str(self.root), "PATH": str(binary) + ":" + os.environ["PATH"],
                    "CI": "true", "CI_COMMIT_BRANCH": "develop", "CI_COMMIT_REF_PROTECTED": "true",
                    "CI_PIPELINE_SOURCE": "push", "CI_RUNNER_ID": "2197",
                    "RUNNER_METRICS_WRITE_URL": "https://monitor.example.test/runner-metrics/api/v1/write",
                    "RUNNER_METRICS_PASSWORD": str(self.secret), "DOCKER_CALLS": str(self.calls)}

    def run_setup(self, **changes):
        return subprocess.run(["bash", str(SCRIPT)], cwd=REPO, env={**self.env, **changes},
                              capture_output=True, text=True)

    def test_only_protected_develop_on_expected_runner(self):
        for values in ({"CI_COMMIT_BRANCH": "feature/test"}, {"CI_COMMIT_REF_PROTECTED": "false"},
                       {"CI_PIPELINE_SOURCE": "merge_request_event"}, {"CI_RUNNER_ID": "9999"}):
            with self.subTest(values=values):
                self.assertEqual(self.run_setup(**values).returncode, 2)
                self.assertFalse(self.calls.exists())

    def test_https_and_file_variable_required(self):
        for values in ({"RUNNER_METRICS_WRITE_URL": "http://monitor.example.test/metrics/api/v1/write"},
                       {"RUNNER_METRICS_WRITE_URL": "https://monitor.example.test/metrics/api/v1/write"},
                       {"RUNNER_METRICS_WRITE_URL": "https://user:password@monitor.example.test/metrics/api/v1/write"},
                       {"RUNNER_METRICS_PASSWORD": "raw-password"}):
            with self.subTest(values=values):
                self.assertEqual(self.run_setup(**values).returncode, 2)
                self.assertFalse(self.calls.exists())

    def test_secret_symlink_rejected(self):
        deploy = self.root / "d110-runner-metrics"
        (deploy / "secrets").mkdir(parents=True)
        (deploy / "secrets/metrics-password").symlink_to(self.secret)
        self.assertEqual(self.run_setup().returncode, 2)
        self.assertEqual(self.secret.read_text(), "local-test-password")

    def test_installs_private_files_and_only_restarts_collector(self):
        result = self.run_setup()
        self.assertEqual(result.returncode, 0, result.stderr)
        deploy = self.root / "d110-runner-metrics"
        self.assertEqual((deploy / "secrets/metrics-password").stat().st_mode & 0o777, 0o600)
        self.assertEqual(deploy.stat().st_mode & 0o777, 0o700)
        self.assertEqual((deploy / "runner-metrics.config").stat().st_mode & 0o777, 0o644)
        self.assertEqual((deploy / "runner-metrics.compose.yml").stat().st_mode & 0o777, 0o600)
        self.assertNotIn(self.secret.read_text(), result.stdout + result.stderr)
        calls = [json.loads(line) for line in self.calls.read_text().splitlines()]
        self.assertIn(["up", "-d", "--no-deps", "--force-recreate", "metrics"], [c[-5:] for c in calls])
        self.assertTrue(any("validate" in c for c in calls))
        prepare = next(i for i, c in enumerate(calls) if c[-1] == "prepare")
        validate = next(i for i, c in enumerate(calls) if "validate" in c)
        self.assertLess(prepare, validate)
        self.assertFalse(any("prune" in c or "down" in c for c in calls))


if __name__ == "__main__":
    unittest.main()
