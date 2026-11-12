"""Exercise file rotation and persisted positions with synthetic GPU logs."""
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
import uuid


class GpuCollectorTest(unittest.TestCase):
    def test_redaction_matches_application_collector(self):
        def stages(filename):
            source = Path(__file__).with_name(filename).read_text(encoding='utf-8')
            source = source[source.index('  stage.decolorize'):source.index('  forward_to = [loki.write.central.receiver]')]
            return source.replace('  stage.label_drop { values = ["filename"] }\n', '')

        self.assertEqual(stages('gpu.alloy'), stages('alloy.config'))

    def test_rotation_redaction_and_restart(self):
        source = Path(__file__).with_name('gpu.alloy').read_text(encoding='utf-8')
        pipeline = source[:source.index('loki.write "central"')]
        pipeline = pipeline.replace('loki.write.central.receiver', 'loki.echo.test.receiver')
        pipeline += 'loki.echo "test" {}\n'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            owner = root.stat()
            (root / 'gpu.alloy').write_text(pipeline, encoding='utf-8')
            log = root / 'worker.jsonl'
            log.write_text('{"result":"FIRST", "token":"fake-secret-378"}\n')
            name = 'd110-gpu-log-test-' + uuid.uuid4().hex[:10]

            def run():
                subprocess.run(['docker', 'run', '-d', '--name', name, '--network', 'none',
                                '--user', f'{owner.st_uid}:{owner.st_gid}',
                                '-e', 'GPU_LOG_FILE=/test/worker.jsonl', '-v', directory + ':/test',
                                'grafana/alloy:v1.21.3', 'run', '--storage.path=/test/data',
                                '/test/gpu.alloy'], check=True, capture_output=True)

            def output():
                return subprocess.check_output(['docker', 'logs', name], stderr=subprocess.STDOUT).decode()

            def wait_for(marker):
                for _ in range(50):
                    text = output()
                    if marker in text:
                        return text
                    time.sleep(.2)
                self.fail('Missing synthetic log: ' + marker)

            def stop():
                subprocess.run(['docker', 'stop', '-t', '10', name], check=True, capture_output=True)
                subprocess.run(['docker', 'rm', name], check=True, capture_output=True)

            try:
                run()
                self.assertNotIn('fake-secret-378', wait_for('FIRST'))
                log.rename(root / 'worker.jsonl.1')
                log.write_text('{"result":"ROTATED"}\n')
                wait_for('ROTATED')
                stop()
                self.assertEqual((root / 'data').stat().st_uid, owner.st_uid)
                run()
                with log.open('a') as f:
                    f.write('{"result":"AFTER_RESTART"}\n')
                text = wait_for('AFTER_RESTART')
                self.assertNotIn('ROTATED', text)
            finally:
                subprocess.run(['docker', 'rm', '-f', name], capture_output=True)


if __name__ == '__main__':
    unittest.main()
