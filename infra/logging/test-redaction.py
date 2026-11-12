"""Exercise the actual Alloy redaction pipeline with synthetic, non-secret logs."""

from pathlib import Path
import subprocess
import tempfile
import time
import unittest
import uuid


class RedactionTest(unittest.TestCase):
    def test_redacts_credentials_and_preserves_worker_events(self):
        source = Path(__file__).with_name('alloy.config').read_text()
        pipeline = source[source.index('loki.process "redact"'):source.index('loki.write "central"')]
        pipeline = pipeline.replace('loki.write.central.receiver', 'loki.echo.test.receiver')
        pipeline += '''
loki.source.file "test" {
  targets = [{__path__ = "/test/fixture.log", job = "redaction-test"}]
  forward_to = [loki.process.redact.receiver]
}
loki.echo "test" {}
'''
        fixture = '\n'.join([
            'INFO JOB_COMPLETED',
            'URL https://example.invalid/file?X-Amz-Signature=secret-signature-303',
            'Authorization: Bearer secret-bearer-303',
            'Authorization: Basic dXNlcjpwYXNz',
            '{"authorization":"Basic anNvbi11c2VyOnBhc3M="}',
            'verify token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl failed',
            '{"password":"secret-password-303","email":"test.person@example.invalid"}',
            'postgresql://user:secret-database-303@database.invalid/test',
            '-----BEGIN OPENSSH PRIVATE KEY-----',
            'QUFB' * 20,
        ]) + '\n'
        name = 'd110-redaction-test-' + uuid.uuid4().hex[:10]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'config.alloy').write_text(pipeline)
            (root / 'fixture.log').write_text(fixture)
            try:
                subprocess.run([
                    'docker', 'run', '--detach', '--name', name, '--network', 'none',
                    '-v', str(root) + ':/test:ro', 'grafana/alloy:v1.21.3',
                    'run', '--storage.path=/tmp/alloy-data', '/test/config.alloy',
                ], check=True, capture_output=True)
                output = ''
                for _ in range(15):
                    result = subprocess.run(['docker', 'logs', name], capture_output=True, text=True)
                    output = result.stdout + result.stderr
                    if 'EMAIL REDACTED' in output and 'JOB_COMPLETED' in output:
                        break
                    time.sleep(1)
                self.assertIn('JOB_COMPLETED', output)
                for marker in ('URL REDACTED', 'EMAIL REDACTED', 'SECRET REDACTED'):
                    self.assertIn(marker, output)
                for secret in ('secret-signature-303', 'secret-bearer-303', 'secret-password-303',
                               'dXNlcjpwYXNz', 'anNvbi11c2VyOnBhc3M=',
                               'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl',
                               'test.person@example.invalid', 'secret-database-303', 'QUFB' * 20):
                    self.assertNotIn(secret, output)
            finally:
                subprocess.run(['docker', 'rm', '-f', name], capture_output=True, check=False)


if __name__ == '__main__':
    unittest.main()
