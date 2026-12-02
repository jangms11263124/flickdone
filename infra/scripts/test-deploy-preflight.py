"""Preflight failures must be safe, specific, and happen before image building."""
import contextlib
import importlib.util
import io
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

SCRIPT = pathlib.Path(__file__).with_name('check-deploy-target.py')
SPEC = importlib.util.spec_from_file_location('preflight', SCRIPT)
preflight = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preflight)


class TargetPreflightTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='d110-preflight-')
        self.addCleanup(temporary.cleanup)
        self.home = pathlib.Path(temporary.name)
        self.root = self.home / 'd110-deploy'
        (self.root / 'infra/nginx').mkdir(parents=True)
        for name in ['dev.compose.env', 'qa.compose.env', 'backend.env', 'infra/compose.base.yml',
                     'infra/compose.server.yml', 'infra/nginx/default.conf', 'infra/nginx/https.conf']:
            (self.root / name).write_text('FIXTURE_SECRET=must-not-print\n')
        self.worker = self.home / 'd110-worker-deploy'
        self.worker.mkdir()
        for name in ['analysis.env', 'nl3d.env']:
            (self.worker / name).write_text('FIXTURE_SECRET=must-not-print\n')
        self.addCleanup(mock.patch.stopall)
        mock.patch.object(pathlib.Path, 'home', return_value=self.home).start()
        self.disk = mock.patch.object(shutil, 'disk_usage', return_value=shutil._ntuple_diskusage(30 * 1024**3, 10 * 1024**3, 20 * 1024**3)).start()
        self.run = mock.patch.object(subprocess, 'run', side_effect=self.command).start()
        self.config = {'services': {'backend': {'env_file': [{'path': str(self.root / 'backend.env')}]}}}

    def command(self, arguments, **kwargs):
        if arguments[:2] == ['docker', 'info']:
            return subprocess.CompletedProcess(arguments, 0, str(self.home), '')
        return subprocess.CompletedProcess(arguments, 0, json.dumps(self.config), '')

    def check(self, role='web', environment='dev'):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            preflight.check(role, environment)
        self.assertNotIn('must-not-print', output.getvalue())
        return output.getvalue()

    def test_dev_and_qa_check_compose_without_output_or_mutation(self):
        before = {path: path.read_bytes() for path in self.root.rglob('*') if path.is_file()}
        for environment in ['dev', 'qa']:
            self.assertIn('PREFLIGHT_OK', self.check(environment=environment))
        self.assertEqual(before, {path: path.read_bytes() for path in self.root.rglob('*') if path.is_file()})
        self.assertTrue(any(call.args[0][-2:] == ['config', '--quiet'] for call in self.run.call_args_list))
        self.assertFalse(any('up' in call.args[0] or 'run' in call.args[0] for call in self.run.call_args_list))

    def test_backend_acl_denied_is_reported_before_full_compose_config(self):
        actual_access = os.access
        with mock.patch.object(os, 'access', side_effect=lambda path, mode: False if pathlib.Path(path).name == 'backend.env' else actual_access(path, mode)):
            with self.assertRaisesRegex(preflight.PreflightError, '^BACKEND_ENV_UNREADABLE$'):
                self.check()
        self.assertFalse(any(call.args[0][-2:] == ['config', '--quiet'] for call in self.run.call_args_list))

    def test_missing_backend_env_is_reported(self):
        (self.root / 'backend.env').unlink()
        with self.assertRaisesRegex(preflight.PreflightError, '^BACKEND_ENV_UNREADABLE$'):
            self.check()

    def test_missing_backend_env_setting_is_unresolved(self):
        self.config['services']['backend'].pop('env_file')
        with self.assertRaisesRegex(preflight.PreflightError, '^BACKEND_ENV_UNRESOLVED$'):
            self.check()

    def test_read_only_nginx_directory_stops_before_docker(self):
        actual_access = os.access
        with mock.patch.object(os, 'access', side_effect=lambda path, mode: False if pathlib.Path(path) == self.root / 'infra/nginx' else actual_access(path, mode)):
            with self.assertRaisesRegex(preflight.PreflightError, r'^DEPLOY_DIRECTORY_ACCESS_DENIED \(infra/nginx\)$'):
                self.check()
        self.run.assert_not_called()

    def test_either_filesystem_below_floor_is_rejected(self):
        ample = shutil._ntuple_diskusage(30 * 1024**3, 10 * 1024**3, 20 * 1024**3)
        low = ample._replace(free=7 * 1024**3 - 1)
        for values in [[low], [ample, low]]:
            with self.subTest(values=values):
                self.disk.side_effect = values
                with self.assertRaisesRegex(preflight.PreflightError, '^DISK_FREE_BELOW_7_GIB$'):
                    self.check()

    def test_disk_floor_is_inclusive(self):
        self.disk.return_value = self.disk.return_value._replace(free=7 * 1024**3)
        self.assertIn('PREFLIGHT_OK', self.check())

    def test_invalid_target_is_rejected_before_docker(self):
        for role, environment in [('web', 'production'), ('unknown', 'dev')]:
            with self.assertRaisesRegex(preflight.PreflightError, '^INVALID_ARGUMENTS$'):
                self.check(role, environment)
        self.run.assert_not_called()

    def test_docker_error_and_timeout_do_not_disclose_stderr(self):
        for result in [subprocess.CompletedProcess([], 1, '', 'FIXTURE_SECRET=must-not-print'), subprocess.TimeoutExpired('docker', 20)]:
            with self.subTest(result=result):
                self.run.side_effect = result if isinstance(result, Exception) else None
                self.run.return_value = result
                with mock.patch.object(preflight.sys, 'argv', ['check', 'web', 'dev']), contextlib.redirect_stderr(io.StringIO()) as output:
                    self.assertEqual(preflight.main(), 1)
                self.assertIn('DOCKER_UNAVAILABLE', output.getvalue())
                self.assertNotIn('must-not-print', output.getvalue())

    def test_compose_error_hides_secret_values(self):
        def fail_config(arguments, **kwargs):
            if 'config' in arguments:
                return subprocess.CompletedProcess(arguments, 1, '', 'FIXTURE_SECRET=must-not-print')
            return self.command(arguments, **kwargs)
        self.run.side_effect = fail_config
        with mock.patch.object(preflight.sys, 'argv', ['check', 'web', 'dev']), contextlib.redirect_stderr(io.StringIO()) as output:
            self.assertEqual(preflight.main(), 1)
        self.assertIn('COMPOSE_CONFIG_INVALID', output.getvalue())
        self.assertNotIn('must-not-print', output.getvalue())

    def test_worker_requires_both_environment_files(self):
        self.assertIn('PREFLIGHT_OK', self.check('worker'))
        (self.worker / 'nl3d.env').unlink()
        with self.assertRaisesRegex(preflight.PreflightError, '^WORKER_ENV_UNREADABLE$'):
            self.check('worker')

    def test_worker_checks_current_compose_without_starting_containers(self):
        (self.worker / '.deployed-pipeline').write_text('100\n')
        (self.worker / 'worker.compose.env').write_text('CPU_WORKER_IMAGE=fixture\n')
        release = self.worker / 'releases' / ('a' * 40) / '100'
        release.mkdir(parents=True)
        (release / 'compose.worker.yml').write_text('services: {}\n')
        self.check('worker')
        self.assertTrue(any(call.args[0][-2:] == ['config', '--quiet'] for call in self.run.call_args_list))


class RunnerPreflightTest(unittest.TestCase):
    def test_ssh_failure_prevents_web_build(self):
        source = SCRIPT.parent
        with tempfile.TemporaryDirectory(prefix='d110-preflight-runner-') as temporary:
            root = pathlib.Path(temporary)
            scripts = root / 'infra/scripts'
            scripts.mkdir(parents=True)
            for name in ['check-deploy-from-runner.sh', 'check-deploy-target.py', 'cleanup-deploy-images.py']:
                shutil.copyfile(source / name, scripts / name)
            (scripts / 'build-release.sh').write_text('touch build-started\n')
            for name in ['key', 'known-hosts']:
                (root / name).write_text('fixture-only\n')
            binary = root / 'bin'
            binary.mkdir()
            ssh = binary / 'ssh'
            ssh.write_text('#!/usr/bin/env bash\nexit 42\n')
            ssh.chmod(0o700)
            result = subprocess.run(['bash', '-e', '-c', 'bash infra/scripts/check-deploy-from-runner.sh dev\nbash infra/scripts/build-release.sh'], cwd=root, capture_output=True, text=True, timeout=10,
                                    env={**os.environ, 'PATH': f'{binary}:{os.environ["PATH"]}', 'CI_COMMIT_REF_PROTECTED': 'true', 'CI_COMMIT_SHORT_SHA': 'aaaaaaaa', 'CI_PIPELINE_ID': '100', 'DEPLOY_HOST': 'fixture.invalid', 'DEPLOY_SSH_KEY': str(root / 'key'), 'SSH_KNOWN_HOSTS': str(root / 'known-hosts')})
            self.assertEqual(result.returncode, 42, result.stderr)
            self.assertFalse((root / 'build-started').exists())


if __name__ == '__main__':
    unittest.main()
