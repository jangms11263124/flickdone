"""Image retention uses fake Docker responses and temporary deployment metadata."""
import contextlib
import importlib.util
import io
import json
import os
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location('cleanup', pathlib.Path(__file__).with_name('cleanup-deploy-images.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ImageCleanupTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = pathlib.Path(temporary.name)
        self.root = self.home / 'd110-deploy'
        self.root.mkdir()
        self.rows = []
        self.containers = []
        self.removed = []
        self.command = patch.object(module, 'docker', side_effect=self.docker).start()
        self.addCleanup(patch.stopall)

    def image(self, repository, tag, image_id=None):
        image_id = image_id or f'{repository}-{tag}'
        self.rows.append({'Repository': repository, 'Tag': tag, 'ID': image_id})
        return image_id

    def docker(self, *arguments):
        if arguments == ('ps', '-aq', '--no-trunc'):
            return 'container' if self.containers else ''
        if arguments[0] == 'inspect':
            return json.dumps(self.containers)
        if arguments[:2] == ('image', 'ls'):
            return '\n'.join(json.dumps(row) for row in self.rows)
        self.assertEqual(arguments[:2], ('image', 'rm'))
        self.removed.append(arguments[2])
        return ''

    def clean(self, role='web', tag='new', pipeline='100'):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            module.cleanup(self.root, role, tag, pipeline)
        return output.getvalue()

    def test_web_keeps_target_and_current_including_migration_image(self):
        (self.root / 'dev.compose.env').write_text('FRONTEND_IMAGE=d110-frontend:current\nBACKEND_IMAGE=d110-backend:current\nJWT_SECRET=must-not-print\n')
        for repo in sorted(module.REPOSITORIES['web']):
            for tag in ['obsolete', 'current', 'new']:
                self.image(repo, tag)
        for repo in ['nginx', 'grafana/alloy', 'certbot/certbot', 'd110-cpu-worker']:
            self.image(repo, 'old')
        output = self.clean()
        self.assertEqual(set(self.removed), {repo + ':obsolete' for repo in module.REPOSITORIES['web']})
        self.assertNotIn('must-not-print', output)

    def test_worker_protects_configured_previous_image_without_running_containers(self):
        (self.root / 'worker.compose.env').write_text('CPU_WORKER_IMAGE=d110-cpu-worker:current\n')
        for tag in ['obsolete', 'current', 'new']:
            self.image('d110-cpu-worker', tag)
        self.image('d110-backend', 'obsolete')
        self.clean('worker')
        self.assertEqual(self.removed, ['d110-cpu-worker:obsolete'])

    def test_all_container_images_and_aliases_are_preserved(self):
        image_id = self.image('d110-backend', 'in-use')
        self.image('d110-backend', 'alias', image_id)
        self.image('d110-backend', 'old')
        self.containers = [{'Image': image_id, 'Config': {'Image': 'd110-backend:in-use'}}]
        self.clean()
        self.assertEqual(self.removed, ['d110-backend:old'])

    def test_older_pipeline_and_invalid_input_do_not_invoke_docker(self):
        (self.root / '.deployed-pipeline').write_text('101\n')
        for args in [('web', 'new', '100'), ('other', 'new', '102'),
                     ('web', 'new;command', '102'), ('web', 'new', '../102')]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.clean(*args)
        self.command.assert_not_called()

    def test_failed_inspection_never_starts_removal(self):
        self.command.side_effect = subprocess.CalledProcessError(1, 'docker')
        with self.assertRaises(subprocess.CalledProcessError):
            self.clean()
        self.assertEqual(self.removed, [])

    def test_invalid_current_image_blocks_deletion(self):
        (self.root / 'dev.compose.env').write_text('BACKEND_IMAGE=invalid/value\n')
        with self.assertRaisesRegex(ValueError, 'INVALID_CURRENT_IMAGE'):
            self.clean()
        self.command.assert_not_called()

    @unittest.skipUnless(os.name == 'posix', 'Deployment locking requires Linux flock')
    def test_another_deployment_lock_blocks_cleanup(self):
        import fcntl
        with (self.root / '.deploy.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                    patch.object(module.sys, 'argv', ['cleanup', 'web', 'new', '100']):
                with self.assertRaises(BlockingIOError):
                    module.main()
        self.command.assert_not_called()

    def test_failed_removal_is_propagated(self):
        self.image('d110-backend', 'old')
        original = self.docker
        def command(*args):
            if args[:2] == ('image', 'rm'):
                raise subprocess.CalledProcessError(1, 'docker')
            return original(*args)
        self.command.side_effect = command
        with self.assertRaises(subprocess.CalledProcessError):
            self.clean()

    def test_first_deployment_and_repeated_cleanup_are_safe(self):
        self.image('d110-backend', 'new')
        self.image('d110-backend', '<none>')
        self.clean()
        self.clean()
        self.assertEqual(self.removed, [])


if __name__ == '__main__':
    unittest.main()
