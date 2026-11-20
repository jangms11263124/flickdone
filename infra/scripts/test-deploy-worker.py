"""Worker rollout regression checks. No real Docker or cloud service is used."""
import hashlib
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest


class WorkerDeploymentTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='d110-worker-test-')
        self.addCleanup(temporary.cleanup)
        self.root = pathlib.Path(temporary.name)
        self.release = self.root / 'releases' / ('a' * 40) / '100'
        self.release.mkdir(parents=True)
        self.script = self.release / 'deploy-worker-release.sh'
        shutil.copyfile(pathlib.Path(__file__).with_name('deploy-worker-release.sh'), self.script)
        for name in ['analysis.env', 'nl3d.env']:
            (self.root / name).write_text('FIXTURE=true\n')
        self.old = 'CPU_WORKER_IMAGE=d110-cpu-worker:old\n'
        (self.root / 'worker.compose.env').write_text(self.old)
        data = b'fixture'
        (self.release / 'cpu-worker-image.tar.gz').write_bytes(data)
        (self.release / 'cpu-worker-image.tar.gz.sha256').write_text(f'{hashlib.sha256(data).hexdigest()}  cpu-worker-image.tar.gz\n')
        (self.release / 'cpu-worker-image.txt').write_text('d110-cpu-worker:new\n')
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        docker = self.bin / 'docker'
        docker.write_text('''#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$TEST_ROOT/docker.log"
if [[ $1 == save ]]; then printf archive; exit "${MOCK_SAVE_EXIT:-0}"; fi
if [[ " $* " == *" --check-config "* && -f "$TEST_ROOT/fail-config" ]]; then exit 1; fi
if [[ " $* " == *" up "* && -f "$TEST_ROOT/fail-up" ]]; then rm "$TEST_ROOT/fail-up"; exit 1; fi
if [[ " $* " == *" ps "* ]]; then printf 'analysis-worker\\nnl3d-worker\\n'; fi
''')
        docker.chmod(0o700)

    def run_deploy(self):
        return subprocess.run(['bash', str(self.script), 'new', '100'], capture_output=True, text=True,
                              env={**os.environ, 'TEST_ROOT': str(self.root), 'PATH': f'{self.bin}:{os.environ["PATH"]}'}, timeout=20)

    def test_checks_both_configs_before_starting(self):
        result = self.run_deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        log = (self.root / 'docker.log').read_text()
        self.assertIn('python -m analysis_worker --check-config', log)
        self.assertIn('python -m nl3d_worker --check-config', log)
        self.assertLess(log.rindex('--check-config'), log.index(' up '))
        self.assertEqual((self.root / '.deployed-pipeline').read_text(), '100\n')

    def test_invalid_config_preserves_current_workers(self):
        (self.root / 'fail-config').touch()
        self.assertNotEqual(self.run_deploy().returncode, 0)
        self.assertEqual((self.root / 'worker.compose.env').read_text(), self.old)
        self.assertNotIn(' up ', (self.root / 'docker.log').read_text())

    def test_start_failure_restores_previous_image(self):
        (self.root / 'fail-up').touch()
        self.assertNotEqual(self.run_deploy().returncode, 0)
        self.assertEqual((self.root / 'worker.compose.env').read_text(), self.old)
        self.assertIn('--env-file worker.compose.env up', (self.root / 'docker.log').read_text())

    def test_first_deployment_failure_stops_new_workers(self):
        (self.root / 'worker.compose.env').unlink()
        (self.root / 'fail-up').touch()
        self.assertNotEqual(self.run_deploy().returncode, 0)
        self.assertFalse((self.root / 'worker.compose.env').exists())
        self.assertIn(' stop analysis-worker nl3d-worker', (self.root / 'docker.log').read_text())

    def test_missing_environment_stops_before_docker(self):
        (self.root / 'nl3d.env').unlink()
        self.assertNotEqual(self.run_deploy().returncode, 0)
        self.assertFalse((self.root / 'docker.log').exists())

    def test_runner_uses_verified_jump_host_and_stops_on_ssh_failure(self):
        for name in ['web-key', 'worker-key', 'known-hosts']:
            (self.root / name).write_text('fixture-only\n')
        ssh = self.bin / 'ssh'
        ssh.write_text('''#!/usr/bin/env bash
set -eu
cp "$2" "$TEST_ROOT/ssh-config"
printf '%s\\n' "$*" >> "$TEST_ROOT/ssh.log"
if [[ $* == *"python3 - worker 'aaaaaaaa' '100'"* ]]; then exit "${MOCK_CLEANUP_EXIT:-0}"; fi
exit "${MOCK_SSH_EXIT:-0}"
''')
        ssh.chmod(0o700)
        scp = self.bin / 'scp'
        scp.write_text('#!/usr/bin/env bash\nexit 0\n')
        scp.chmod(0o700)
        checksum = self.bin / 'gzip'
        checksum.write_text('''#!/usr/bin/env bash
if [[ $1 == -t && ${MOCK_ARCHIVE_EXIT:-0} != 0 ]]; then exit "$MOCK_ARCHIVE_EXIT"; fi
command -p gzip "$@"
''')
        checksum.chmod(0o700)
        python = self.bin / 'python3'
        python.write_text('''#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$TEST_ROOT/maintenance.log"
if [[ $* == *--reclaim* ]]; then exit "${MOCK_RECLAIM_EXIT:-0}"; fi
exit "${MOCK_MAINT_EXIT:-0}"
''')
        python.chmod(0o700)
        environment = {**os.environ, 'TEST_ROOT': str(self.root), 'PATH': f'{self.bin}:{os.environ["PATH"]}',
                       'HOME': str(self.root), 'CI_COMMIT_REF_PROTECTED': 'true', 'CI_COMMIT_SHA': 'a' * 40,
                       'CI_COMMIT_SHORT_SHA': 'aaaaaaaa', 'CI_COMMIT_BRANCH': 'develop', 'CI_COMMIT_TAG': '',
                       'DEPLOY_HOST': 'web.invalid', 'WORKER_DEPLOY_HOST': 'worker.invalid',
                       'WORKER_DEPLOY_USER': 'deploy', 'DEPLOY_SSH_KEY': str(self.root / 'web-key'),
                       'WORKER_DEPLOY_SSH_KEY': str(self.root / 'worker-key'),
                       'SSH_KNOWN_HOSTS': str(self.root / 'known-hosts')}
        script = pathlib.Path(__file__).with_name('deploy-worker-from-runner.sh')
        for code, save_code, checksum_code, maintenance_code, cleanup_code in [
                (0, 0, 0, 0, 0), (42, 0, 0, 0, 0), (0, 43, 0, 0, 0),
                (0, 0, 44, 0, 0), (0, 0, 0, 45, 0), (0, 0, 0, 0, 46)]:
            (self.root / 'docker.log').unlink(missing_ok=True)
            (self.root / 'maintenance.log').unlink(missing_ok=True)
            result = subprocess.run(['bash', str(script), 'dev', '100'], capture_output=True, text=True,
                                    env={**environment, 'MOCK_SSH_EXIT': str(code),
                                         'MOCK_SAVE_EXIT': str(save_code),
                                         'MOCK_ARCHIVE_EXIT': str(checksum_code),
                                         'MOCK_CLEANUP_EXIT': str(cleanup_code),
                                         'MOCK_MAINT_EXIT': str(maintenance_code)}, timeout=20)
            self.assertEqual(result.returncode, code or cleanup_code or maintenance_code or save_code or checksum_code, result.stderr)
            if not code and not cleanup_code and not maintenance_code:
                self.assertTrue((self.root / 'maintenance.log').read_text().rstrip().endswith('--reclaim'))
            config = (self.root / 'ssh-config').read_text()
            self.assertIn('ProxyJump jump', config)
            self.assertIn('StrictHostKeyChecking yes', config)
            if code or cleanup_code or maintenance_code:
                self.assertFalse((self.root / 'docker.log').exists())
            elif save_code or checksum_code:
                self.assertNotIn('image rm ', (self.root / 'docker.log').read_text())
            else:
                docker_log = (self.root / 'docker.log').read_text()
                self.assertIn('maintain-runner-storage.py --require-free', (self.root / 'maintenance.log').read_text())
                self.assertIn('image rm d110-cpu-worker:aaaaaaaa', docker_log)
                self.assertNotIn('image rm -f', docker_log)
                self.assertLess(docker_log.index('save d110-cpu-worker:aaaaaaaa'), docker_log.index('image rm '))
                log = (self.root / 'ssh.log').read_text()
                self.assertIn('cat d110-deploy/.deployed-pipeline', log)
                self.assertIn("python3 - worker 'dev'", log)
                cleanup_command = "python3 - worker 'aaaaaaaa' '100'"
                self.assertLess(log.index(cleanup_command), log.index("python3 - worker 'dev'"))
                self.assertIn('deploy-worker-release.sh', log)

        # 끝난 뒤 정리(--reclaim)가 실패해도 배포 결과를 바꾸지 않는다: 성공은 성공, 실패는 원래 코드 (MR !452 리뷰 P4)
        # 성공(0)과, 끝난 뒤 정리가 걸린 다음의 실패(이미지 저장 실패 43)
        for code in [0, 43]:
            (self.root / 'docker.log').unlink(missing_ok=True)
            (self.root / 'maintenance.log').unlink(missing_ok=True)
            result = subprocess.run(['bash', str(script), 'dev', '100'], capture_output=True, text=True,
                                    env={**environment, 'MOCK_SAVE_EXIT': str(code), 'MOCK_RECLAIM_EXIT': '47'},
                                    timeout=20)
            self.assertEqual(result.returncode, code, result.stderr)
            self.assertTrue((self.root / 'maintenance.log').read_text().rstrip().endswith('--reclaim'))
            self.assertIn('Runner 정리 실패(배포 결과와 무관)', result.stderr)


if __name__ == '__main__':
    unittest.main()
