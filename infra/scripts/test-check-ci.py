"""The container entry point must not install packages on the Runner host."""
import os
import pathlib
import subprocess
import tempfile
import unittest


class CiContainerTest(unittest.TestCase):
    def test_host_execution_is_rejected_before_installation(self):
        with tempfile.TemporaryDirectory(prefix='d110-ci-guard-') as temporary:
            root = pathlib.Path(temporary)
            npm = root / 'npm'
            npm.write_text('#!/usr/bin/env bash\ntouch "$CHECK_INSTALL_MARKER"\n')
            npm.chmod(0o700)
            marker = root / 'installed'
            script = pathlib.Path(__file__).with_name('check-ci.sh').resolve()
            result = subprocess.run(['bash', str(script)], cwd=root, capture_output=True, timeout=10,
                                    env={**os.environ, 'PATH': f'{root}:{os.environ["PATH"]}',
                                         'CHECK_INSTALL_MARKER': str(marker)})
            self.assertEqual(result.returncode, 2)
            self.assertFalse(marker.exists())


if __name__ == '__main__':
    unittest.main()
