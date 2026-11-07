"""Release configuration transfer uses fixtures and mock SSH, never live servers."""
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest


class ReleaseConfigTest(unittest.TestCase):
    def test_dev_and_qa_package_only_public_configuration(self):
        source = pathlib.Path(__file__).resolve().parents[2]
        for environment in ['dev', 'qa']:
            with self.subTest(environment=environment), tempfile.TemporaryDirectory(prefix='d110-config-test-') as temporary:
                root = pathlib.Path(temporary)
                (root / 'infra/scripts').mkdir(parents=True)
                (root / 'infra/nginx').mkdir()
                for name in ['deploy-from-runner.sh', 'create-rollout.py']:
                    shutil.copyfile(source / 'infra/scripts' / name, root / 'infra/scripts' / name)
                for name in ['compose.base.yml', 'compose.server.yml', 'nginx/default.conf', 'nginx/https.conf']:
                    shutil.copyfile(source / 'infra' / name, root / 'infra' / name)
                (root / 'backend.env').write_text('SECRET=must-not-transfer\n')
                tag = '0.1.0' if environment == 'qa' else 'aaaaaaaa'
                output = root / 'd110-images' / ('a' * 40) / '100'
                output.mkdir(parents=True)
                for image in ['frontend', 'backend', 'backend-migration']:
                    for extension in ['tar.gz', 'tar.gz.sha256', 'txt']:
                        (output / f'{image}-image.{extension}').write_text('fixture\n')
                for name in ['key', 'known-hosts']:
                    (root / name).write_text('fixture-only\n')
                binary = root / 'bin'
                binary.mkdir()
                plan = {'version': 1, 'approvalHash': 'a' * 64, 'applied': 1, 'total': 1, 'pending': []}
                (root / 'fixture-plan.json').write_text(json.dumps(plan))
                mocks = {
                    'ssh': '#!/usr/bin/env bash\nif [[ ${RELEASE_ALREADY_PREPARED:-0} == 1 && $* == *"test -r"* ]]; then bash -c "${@: -1}"; else exit 0; fi\n',
                    'git': '#!/usr/bin/env bash\nif [[ $1 == rev-parse ]]; then printf "%040d\\n" 0 | tr 0 a; fi\n',
                    'scp': '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$HOME/scp.log"\nif [[ ${@: -1} == deployment-plan.json ]]; then cp "$HOME/fixture-plan.json" deployment-plan.json; fi\n',
                }
                for name, content in mocks.items():
                    executable = binary / name
                    executable.write_text(content)
                    executable.chmod(0o700)
                variables = {**os.environ, 'HOME': str(root), 'PATH': f'{binary}:{os.environ["PATH"]}',
                                             'CI_COMMIT_SHA': 'a' * 40, 'CI_PIPELINE_ID': '100',
                                             'CI_COMMIT_REF_PROTECTED': 'true', 'CI_COMMIT_BRANCH': 'develop',
                                             'CI_COMMIT_SHORT_SHA': tag, 'CI_COMMIT_TAG': 'v0.1.0' if environment == 'qa' else '',
                                             'DEPLOY_HOST': 'fixture.invalid', 'DEPLOY_SSH_KEY': str(root / 'key'),
                                             'SSH_KNOWN_HOSTS': str(root / 'known-hosts')}
                result = subprocess.run(['bash', 'infra/scripts/deploy-from-runner.sh', environment],
                                        cwd=root, capture_output=True, text=True, timeout=20, env=variables)
                self.assertEqual(result.returncode, 0, result.stderr)
                config = output / 'config'
                records = (output / 'config.sha256').read_text().splitlines()
                self.assertEqual(len(records), 4)
                for record in records:
                    digest, filename = record.split('  ')
                    self.assertEqual(hashlib.sha256((config / filename).read_bytes()).hexdigest(), digest)
                https = (config / 'infra/nginx/https.conf').read_text()
                self.assertIn(f'{environment}.flickdone.co.kr', https)
                if environment == 'qa':
                    self.assertNotIn('dev.flickdone.co.kr', https)
                self.assertNotIn('backend.env', (root / 'scp.log').read_text())
                self.assertFalse(any(path.name.endswith('.env') for path in config.rglob('*')))
                remote = root / 'd110-deploy' / 'releases' / ('a' * 40) / '100'
                remote.mkdir(parents=True)
                (remote / 'migration-plan.json').write_text('{}')
                (root / 'd110-deploy' / f'{environment}.compose.env').write_text('fixture')
                repeated = subprocess.run(result.args, cwd=root, capture_output=True, text=True, timeout=20,
                                          env={**variables, 'RELEASE_ALREADY_PREPARED': '1'})
                self.assertNotEqual(repeated.returncode, 0)
                self.assertIn('An immutable migration plan already exists; use a new pipeline.', repeated.stderr)


if __name__ == '__main__':
    unittest.main()
