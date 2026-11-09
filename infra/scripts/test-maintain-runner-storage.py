"""Archive retention and low-space cache cleanup use temporary files and mock Docker."""
import importlib.util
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

    def release(self, number, age=10, tag='deadbeef'):
        path = self.root / ('a' * 40) / str(number)
        path.mkdir(parents=True)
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
            usage.return_value.free = 12 * 1024**3
            module.main(require_free=True)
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
                module.main(require_free=True)
        for free in [12 * 1024**3, 12 * 1024**3 - 1, 9 * 1024**3, 8186 * 1024**2, 2 * 1024**3]:
            with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                    patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
                usage.side_effect = [SimpleNamespace(free=free), SimpleNamespace(free=12 * 1024**3)]
                module.main(require_free=True)
                self.assertEqual(run.call_count, int(free < 12 * 1024**3))
                if run.called:
                    self.assertEqual(run.call_args.args[0], ['docker', 'buildx', 'prune', '--all', '--force', '--max-used-space', '3GB', '--min-free-space', str(12 * 1024**3)])

    def test_unreachable_cleanup_target_does_not_raise_when_build_minimum_is_met(self):
        for free in [7 * 1024**3, 7 * 1024**3 + 1, 8186 * 1024**2]:
            with self.subTest(free=free), patch.dict(os.environ, {'CI': 'true'}), \
                    patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                    patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
                usage.return_value.free = free
                module.main(require_free=True)
                run.assert_called_once()

    def test_cache_cleanup_failure_is_not_ignored(self):
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.return_value.free = 9 * 1024**3
            run.side_effect = module.subprocess.CalledProcessError(1, 'docker')
            with self.assertRaises(module.subprocess.CalledProcessError):
                module.main(require_free=True)

    def test_insufficient_disk_after_cleanup_fails_before_build(self):
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.return_value.free = 7 * 1024**3 - 1
            with self.assertRaisesRegex(RuntimeError, '7 GiB'):
                module.main(require_free=True)
            run.assert_called_once()

    def test_report_only_does_not_clean_or_fail_when_space_is_low(self):
        for number in range(1, 6):
            self.release(number)
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.shutil, 'disk_usage') as usage, \
                patch.object(module.subprocess, 'run') as run, patch.object(module.shutil, 'rmtree') as remove:
            usage.return_value.free = 2 * 1024**3
            module.main()
            run.assert_not_called()
            remove.assert_not_called()

if __name__ == '__main__':
    unittest.main()
