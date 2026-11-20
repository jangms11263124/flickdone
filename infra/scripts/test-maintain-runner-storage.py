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

    def test_retains_only_latest_three_across_commits_without_age_grace(self):
        old = self.release(1, age=0)
        versioned = self.release(2, age=0, tag='0.1.0')
        pending = self.release(3, age=0)
        (pending / '.awaiting-rollout').touch()
        other = self.root / ('b' * 40) / '7'
        other.mkdir(parents=True)
        (other / 'backend-image.txt').write_text('d110-backend:other')
        latest = [self.release(n, age=10) for n in [5, 6]] + [other]
        self.assertEqual(set(module.obsolete_releases(self.root)), {old, versioned, pending})
        self.assertTrue(all(p.exists() for p in latest))

    def test_deployment_markers_do_not_extend_three_archive_limit(self):
        old = [self.release(n) for n in [1, 2]]
        for n in [3, 4, 5]:
            self.release(n)
        marker = self.root / '.deployed-dev'
        self.assertEqual(set(module.obsolete_releases(self.root)), set(old))
        marker.unlink()
        self.assertEqual(set(module.obsolete_releases(self.root)), set(old))

    def test_prune_only_deletes_old_archives_even_with_low_free_space(self):
        old = [self.release(n) for n in [1, 2]]
        latest = [self.release(n) for n in [3, 4, 5]]
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.return_value.free = 2 * 1024**3
            module.main(prune_archives=True)
        self.assertTrue(all(not p.exists() for p in old))
        self.assertTrue(all(p.exists() for p in latest))
        run.assert_not_called()
        self.assertEqual(module.obsolete_releases(self.root), [])

    def test_fewer_than_three_archives_are_retained(self):
        self.release(1)
        self.release(2)
        self.assertEqual(module.obsolete_releases(self.root), [])

    def test_symlink_and_unknown_metadata_are_preserved(self):
        candidate = self.release(1)
        (candidate / 'external').symlink_to(self.home, target_is_directory=True)
        malformed = self.release(2, tag='invalid/tag')
        for n in [3, 4, 5]:
            self.release(n)
        self.assertEqual(module.obsolete_releases(self.root), [])
        self.assertTrue(malformed.exists())
        self.root.rename(self.home / 'real-archives')
        self.root.symlink_to(self.home / 'real-archives', target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlink'):
            module.obsolete_releases(self.root)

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
                    self.assertEqual(run.call_args.args[0], ['docker', 'buildx', 'prune', '--all', '--force', '--filter', 'type!=exec.cachemount', '--max-used-space', '3GB', '--min-free-space', str(12 * 1024**3)])

    def test_unreachable_cleanup_target_does_not_raise_when_build_minimum_is_met(self):
        for free in [7 * 1024**3, 7 * 1024**3 + 1, 8186 * 1024**2]:
            with self.subTest(free=free), patch.dict(os.environ, {'CI': 'true'}), \
                    patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                    patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
                usage.return_value.free = free
                module.main(require_free=True)
                run.assert_called_once()
                self.assertIn('type!=exec.cachemount', run.call_args.args[0])

    def test_emergency_cleanup_only_when_selective_cleanup_is_below_minimum(self):
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.side_effect = [SimpleNamespace(free=n * 1024**3) for n in [9, 6, 8]]
            module.main(require_free=True)
        self.assertEqual(run.call_count, 2)
        self.assertIn('type!=exec.cachemount', run.call_args_list[0].args[0])
        self.assertEqual(run.call_args_list[1].args[0],
                         ['docker', 'buildx', 'prune', '--all', '--force', '--max-used-space', '3GB', '--min-free-space', str(12 * 1024**3)])

    def test_emergency_cleanup_failure_is_propagated(self):
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home), \
                patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.return_value.free = 6 * 1024**3
            run.side_effect = [None, module.subprocess.CalledProcessError(1, 'docker')]
            with self.assertRaises(module.subprocess.CalledProcessError):
                module.main(require_free=True)
        self.assertEqual(run.call_count, 2)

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
            self.assertEqual(run.call_count, 2)

    def test_reclaim_after_build_cleans_like_require_free(self):
        old = [self.release(n) for n in [1, 2]]
        latest = [self.release(n) for n in [3, 4, 5]]
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home),                 patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.side_effect = [SimpleNamespace(free=9 * 1024**3), SimpleNamespace(free=12 * 1024**3)]
            module.main(reclaim=True)
        self.assertTrue(all(not p.exists() for p in old))
        self.assertTrue(all(p.exists() for p in latest))
        run.assert_called_once()
        self.assertIn('type!=exec.cachemount', run.call_args.args[0])

    def test_reclaim_does_not_fail_the_job_when_space_stays_low(self):
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home),                 patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.return_value.free = 7 * 1024**3 - 1
            module.main(reclaim=True)
            self.assertEqual(run.call_count, 2)

    def test_reclaim_skips_cache_cleanup_at_target(self):
        with patch.dict(os.environ, {'CI': 'true'}), patch.object(module.pathlib.Path, 'home', return_value=self.home),                 patch.object(module.shutil, 'disk_usage') as usage, patch.object(module.subprocess, 'run') as run:
            usage.return_value.free = 12 * 1024**3
            module.main(reclaim=True)
            run.assert_not_called()

    def test_reclaim_only_runs_in_ci(self):
        with patch.dict(os.environ, {'CI': 'false'}):
            with self.assertRaises(ValueError):
                module.main(reclaim=True)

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
