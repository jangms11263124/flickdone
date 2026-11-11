"""Backup safety checks use only fixtures and mock Docker."""
import importlib.util
import io
import pathlib
import subprocess
import tempfile
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('db_backup', pathlib.Path(__file__).with_name('backup-dev-database.py'))
backup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(backup)


class DatabaseBackupTest(unittest.TestCase):
    def test_password_file_escaping_and_no_password_in_service_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            backup.connection_files('postgresql://fixture:p%3Aa%5Css@db.invalid:5432/fixture?sslmode=require', root)
            self.assertEqual((root / 'pgpass').read_text(), 'db.invalid:5432:fixture:fixture:p\\:a\\\\ss\n')
            service = (root / 'pg_service.conf').read_text()
            self.assertIn('sslmode=require\n', service)
            self.assertNotIn('p:a', service)
            self.assertEqual((root / 'pgpass').stat().st_mode & 0o777, 0o600)
            self.assertEqual((root / 'pg_service.conf').stat().st_mode & 0o777, 0o600)

    def test_unsupported_or_injected_connections_are_rejected(self):
        urls = ['https://fixture.invalid', 'postgres://fixture@db.invalid/fixture',
                'postgres://fixture:secret@db.invalid/fixture?service=other',
                'postgres://fixture:sec%0Aret@db.invalid/fixture']
        with tempfile.TemporaryDirectory() as directory:
            for url in urls:
                with self.subTest(url=url), self.assertRaises((RuntimeError, ValueError)):
                    backup.connection_files(url, pathlib.Path(directory))

    def test_identifier_quoting(self):
        self.assertEqual(backup.quoted_identifier('table"name'), '"table""name"')

    def test_node_ssl_mode_retains_tls_in_libpq(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            backup.connection_files('postgres://fixture:secret@db.invalid/fixture?sslmode=no-verify', root)
            self.assertIn('sslmode=require\n', (root / 'pg_service.conf').read_text())

    def test_restore_target_is_created_isolated_and_always_removed(self):
        calls = []
        def run(arguments, **kwargs):
            calls.append(arguments)
            if arguments[:2] == ['docker', 'run']:
                return subprocess.CompletedProcess(arguments, 0, 'fixture-container\n')
            if 'pg_restore' in arguments:
                return subprocess.CompletedProcess(arguments, 1)
            return subprocess.CompletedProcess(arguments, 0, '')
        with tempfile.TemporaryDirectory() as directory:
            archive = pathlib.Path(directory) / 'fixture.dump'
            archive.write_bytes(b'fixture-only')
            with mock.patch.object(subprocess, 'run', side_effect=run), self.assertRaisesRegex(RuntimeError, 'DATABASE_BACKUP_COMMAND_FAILED'):
                backup.restore(archive, {}, io.StringIO())
        create = calls[0]
        self.assertEqual(create[create.index('--network') + 1], 'none')
        self.assertIn('--read-only', create)
        self.assertNotIn('--publish', create)
        self.assertNotIn('--mount', create)
        self.assertEqual(calls[-1], ['docker', 'rm', '-f', 'fixture-container'])
        restore = next(command for command in calls if 'pg_restore' in command)
        self.assertEqual(restore[:4], ['docker', 'exec', '-i', 'fixture-container'])
        self.assertIn('--single-transaction', restore)
        self.assertNotIn('--host', restore)


if __name__ == '__main__':
    unittest.main()
