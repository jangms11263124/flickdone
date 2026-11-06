"""Linux self-check: Docker is mocked; no running containers or database are used."""
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='d110-deploy-test-')
        self.addCleanup(self.temporary.cleanup)
        self.root = pathlib.Path(self.temporary.name)
        self.release = self.root / 'releases' / ('a' * 40) / '100'
        self.release.mkdir(parents=True)
        self.script = self.release / 'deploy-release.sh'
        shutil.copyfile(pathlib.Path(__file__).with_name('deploy-release.sh'), self.script)
        shutil.copyfile(pathlib.Path(__file__).with_name('release-context.sh'), self.release / 'release-context.sh')
        self.plan = {'version': 1, 'approvalHash': 'a' * 64, 'applied': 1, 'total': 1, 'pending': []}
        self.write_plan()
        self.original = 'FRONTEND_IMAGE=d110-frontend:old\nBACKEND_IMAGE=d110-backend:old\nJWT_SECRET=fixture-only\n'
        (self.root / 'dev.compose.env').write_text(self.original)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        docker = self.bin / 'docker'
        docker.write_text('''#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$TEST_ROOT/docker.log"
if [[ " $* " == *" tools/migration-plan.cjs "* ]]; then
  if [[ " $* " == *" --apply "* ]]; then
    [[ ! -f "$TEST_ROOT/fail-migration" ]] || exit 1
    cp "$TEST_ROOT/completed-plan.json" "$TEST_ROOT/live-plan.json"
  fi
  cat "$TEST_ROOT/live-plan.json"
fi
if [[ " $* " == *" up "* && -f "$TEST_ROOT/fail-next-up" ]]; then
  rm "$TEST_ROOT/fail-next-up"
  exit 1
fi
''')
        docker.chmod(0o700)
        for image in ['frontend', 'backend', 'backend-migration']:
            stem = f'{image}-image'
            data = f'fixture-{image}'.encode()
            (self.release / f'{stem}.tar.gz').write_bytes(data)
            (self.release / f'{stem}.tar.gz.sha256').write_text(
                f'{hashlib.sha256(data).hexdigest()}  {stem}.tar.gz\n')
            (self.release / f'{stem}.txt').write_text(f'd110-{image}:new\n')

    def write_plan(self):
        (self.release / 'migration-plan.json').write_text(json.dumps(self.plan))
        (self.root / 'live-plan.json').write_text(json.dumps(self.plan))
        (self.root / 'completed-plan.json').write_text(json.dumps({**self.plan, 'applied': self.plan['total'], 'pending': []}))

    def run_deploy(self, tag='new', approval=''):
        return subprocess.run(['bash', str(self.script), 'dev.compose.env', tag, '100', approval],
                              env={**os.environ, 'PATH': f'{self.bin}:{os.environ["PATH"]}',
                                   'TEST_ROOT': str(self.root)}, capture_output=True, text=True,
                              timeout=20)

    def test_success_preserves_other_variables(self):
        result = self.run_deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        content = (self.root / 'dev.compose.env').read_text()
        self.assertIn('FRONTEND_IMAGE=d110-frontend:new', content)
        self.assertIn('JWT_SECRET=fixture-only', content)
        self.assertEqual((self.root / '.deployed-pipeline').read_text(), '100\n')
        log = (self.root / 'docker.log').read_text()
        self.assertNotIn('--apply', log)
        self.assertIn('nginx -s reload', log)

    def test_health_failure_restores_previous_images(self):
        (self.root / 'fail-next-up').touch()
        result = self.run_deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.root / 'dev.compose.env').read_text(), self.original)
        self.assertFalse((self.root / '.deployed-pipeline').exists())
        self.assertEqual((self.root / 'docker.log').read_text().count(' up '), 2)

    def test_bad_checksum_does_not_load_images(self):
        (self.release / 'frontend-image.tar.gz').write_bytes(b'corrupt')
        self.assertNotEqual(self.run_deploy().returncode, 0)
        self.assertNotIn('load --input', (self.root / 'docker.log').read_text())
        self.assertEqual((self.root / 'dev.compose.env').read_text(), self.original)

    def test_older_pipeline_is_rejected(self):
        (self.root / '.deployed-pipeline').write_text('101\n')
        self.assertNotEqual(self.run_deploy().returncode, 0)
        self.assertFalse((self.root / 'docker.log').exists())

    def test_invalid_tag_is_rejected(self):
        self.assertEqual(self.run_deploy('bad;tag').returncode, 2)
        self.assertFalse((self.root / 'docker.log').exists())

    def pending_plan(self):
        self.plan.update(applied=0, pending=[{'tag': '0000_init', 'sql': 'CREATE TABLE fixture(id int);'}])
        self.write_plan()

    def test_pending_migration_requires_approval(self):
        self.pending_plan()
        result = self.run_deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('MIGRATION_APPROVAL_REQUIRED', result.stderr)
        self.assertNotIn(' up ', (self.root / 'docker.log').read_text())
        self.assertEqual((self.root / 'dev.compose.env').read_text(), self.original)

    def test_approved_migration_runs_before_application_replacement(self):
        self.pending_plan()
        result = self.run_deploy(approval=self.plan['approvalHash'])
        self.assertEqual(result.returncode, 0, result.stderr)
        log = (self.root / 'docker.log').read_text()
        self.assertLess(log.index('--apply'), log.index(' up '))

    def test_changed_plan_is_rejected(self):
        (self.root / 'live-plan.json').write_text(json.dumps({**self.plan, 'approvalHash': 'b' * 64}))
        result = self.run_deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('MIGRATION_PLAN_CHANGED', result.stderr)
        self.assertNotIn(' up ', (self.root / 'docker.log').read_text())

    def test_migration_failure_leaves_application_unchanged(self):
        self.pending_plan()
        (self.root / 'fail-migration').touch()
        self.assertNotEqual(self.run_deploy(approval=self.plan['approvalHash']).returncode, 0)
        self.assertNotIn(' up ', (self.root / 'docker.log').read_text())
        self.assertEqual((self.root / 'dev.compose.env').read_text(), self.original)


if __name__ == '__main__':
    unittest.main()
