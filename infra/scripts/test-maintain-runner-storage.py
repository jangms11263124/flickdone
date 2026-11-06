"""Archive retention and low-space cache cleanup use temporary files and mock Docker."""
import importlib.util
import datetime
import json
import os
import pathlib
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('maintenance', pathlib.Path(__file__).with_name('maintain-runner-storage.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
NOW = 2_000_000_000


class MaintenanceTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = pathlib.Path(temporary.name)
        self.root = self.home / 'd110-images'
        self.root.mkdir()
        (self.root / '.deployed-dev').write_text('a' * 40 + '/1\n')
        self.release(1)

    def release(self, number, age=10, tag='deadbeef'):
        path = self.root / ('a' * 40) / str(number)
        path.mkdir(parents=True, exist_ok=True)
        metadata = path / 'backend-image.txt'
        metadata.write_text('d110-backend:' + tag)
        stamp = NOW - age * 86400
        os.utime(metadata, (stamp, stamp))
        os.utime(path, (stamp, stamp))
        return path

    def test_retains_current_latest_three_recent_and_versioned(self):
        current = self.release(1)
        expired = self.release(2)
        versioned = self.release(3, tag='0.1.0')
        recent = self.release(4, age=1)
        latest = [self.release(n) for n in [5, 6, 7]]
        self.assertEqual(module.expired_releases(self.root, NOW), [expired])
        self.assertTrue(all(p.exists() for p in [current, versioned, recent, *latest]))

    def test_missing_or_invalid_marker_cannot_delete_archives(self):
        for n in range(1, 6):
            self.release(n)
        marker = self.root / '.deployed-dev'
        marker.unlink()
        self.assertEqual(module.expired_releases(self.root, NOW), [])
        marker.write_text('../outside')
        with self.assertRaises(ValueError):
            module.expired_releases(self.root, NOW)

    def test_main_deletes_only_expired_nonpending_archives(self):
        current = self.release(1)
        expired = self.release(2)
        pending = self.release(3)
        (pending / '.awaiting-rollout').touch()
        for n in [4, 5, 6]:
            self.release(n)
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.time, 'time', return_value=NOW), patch.object(module.shutil, 'disk_usage') as usage:
            usage.return_value.free = 8 * 1024**3
            module.main()
        self.assertFalse(expired.exists())
        self.assertTrue(current.exists())
        self.assertTrue(pending.exists())

    def test_symlink_and_unknown_metadata_are_preserved(self):
        candidate = self.release(2)
        (candidate / 'external').symlink_to(self.home, target_is_directory=True)
        malformed = self.release(3, tag='invalid/tag')
        for n in [4, 5, 6]:
            self.release(n)
        self.assertEqual(module.expired_releases(self.root, NOW), [])
        self.assertTrue(malformed.exists())

    def test_main_only_prunes_cache_under_pressure_and_only_in_ci(self):
        with patch.dict(os.environ, {'CI': 'false'}):
            with self.assertRaises(ValueError):
                module.main()
        for free in [8 * 1024**3, 2 * 1024**3]:
            with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                    patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
                usage.side_effect = [SimpleNamespace(free=free), SimpleNamespace(free=8 * 1024**3)]
                module.main()
                self.assertEqual(run.call_count, int(free < 8 * 1024**3))
                if run.called:
                    self.assertEqual(run.call_args.args[0], ['docker', 'buildx', 'prune', '--force', '--max-used-space', '3GB', '--min-free-space', str(8 * 1024**3)])

    def test_insufficient_disk_after_cleanup_fails_before_build(self):
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.return_value.free = 2 * 1024**3
            with self.assertRaisesRegex(RuntimeError, '8 GiB'):
                module.main()
            run.assert_called_once()

    def image(self, tag, age=10, repository='d110-backend'):
        created = datetime.datetime.fromtimestamp(NOW - age * 86400, datetime.timezone.utc).isoformat()
        return {'Id': 'sha256:' + tag, 'Created': created, 'RepoTags': [f'{repository}:{tag}']}

    def test_images_keep_latest_three_archived_recent_and_noncommit_tags(self):
        images = [self.image(f'{number:08x}', age=20-number) for number in range(1, 8)]
        images += [self.image('00000008', age=1), self.image('0.1.0'), self.image('mr-deadbeef-1'),
                   self.image('00000009', repository='other-app')]
        protected = {'d110-backend:00000001'}
        self.assertEqual(module.expired_images(images, protected, NOW),
                         [f'd110-backend:{number:08x}' for number in range(2, 6)])

    def test_images_keep_latest_three_per_repository(self):
        images = [self.image(f'{n:08x}', age=20-n, repository=repo)
                  for repo in ['d110-backend', 'd110-frontend', 'd110-cpu-worker'] for n in range(1, 5)]
        self.assertEqual(module.expired_images(images, set(), NOW),
                         ['d110-backend:00000001', 'd110-cpu-worker:00000001', 'd110-frontend:00000001'])

    def test_image_cleanup_skips_unknown_environment_and_invalid_metadata(self):
        with patch.object(module.subprocess, 'check_output') as output:
            module.cleanup_images(self.root, NOW)
            output.assert_not_called()
            current = self.release(1)
            (self.root / '.deployed-qa').write_text('a' * 40 + '/1\n')
            (current / 'backend-image.txt').write_text('invalid/tag')
            with self.assertRaisesRegex(ValueError, 'Invalid image metadata'):
                module.cleanup_images(self.root, NOW)
            output.assert_not_called()

    def test_cleanup_preserves_archives_containers_and_current_pipeline(self):
        self.release(1, tag='00000001')
        (self.root / '.deployed-qa').write_text('a' * 40 + '/1\n')
        images = [self.image(f'{n:08x}', age=20-n) for n in range(1, 9)]
        refs = '\n'.join(image['RepoTags'][0] for image in images)
        with patch.dict(os.environ, {'CI_COMMIT_SHORT_SHA': '00000003'}), \
                patch.object(module.subprocess, 'check_output', side_effect=[
                    'd110-backend:00000002\nsha256:00000004\n', refs, json.dumps(images)]), \
                patch.object(module.subprocess, 'run') as run:
            module.cleanup_images(self.root, NOW)
        run.assert_called_once_with(['docker', 'image', 'rm', 'd110-backend:00000005'], check=True)

    def test_cleanup_preserves_pending_rollout_images(self):
        self.release(1, tag='00000001')
        pending = self.release(2, tag='00000002')
        (pending / '.awaiting-rollout').touch()
        (self.root / '.deployed-qa').write_text('a' * 40 + '/1\n')
        images = [self.image(f'{n:08x}', age=20-n) for n in range(1, 6)]
        with patch.object(module.subprocess, 'check_output', side_effect=[
                '', '\n'.join(image['RepoTags'][0] for image in images), json.dumps(images)]), \
                patch.object(module.subprocess, 'run') as run:
            module.cleanup_images(self.root, NOW)
        run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
