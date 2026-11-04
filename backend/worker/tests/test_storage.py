import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from botocore.response import StreamingBody

from analysis_worker.models import LeaseLost, WorkerError
from analysis_worker.storage import ObjectStorage


class StorageTests(unittest.TestCase):
    def storage(self, data=b"input", declared=None):
        storage = ObjectStorage.__new__(ObjectStorage)
        storage.bucket = "test-bucket"
        storage.client = Mock()
        storage.client.get_object.return_value = {
            "Body": StreamingBody(
                io.BytesIO(data), declared if declared is not None else len(data)
            ),
            "ContentLength": declared if declared is not None else len(data),
        }
        return storage

    def test_download_hashes_actual_bytes_and_checks_lease(self):
        storage, checkpoint = self.storage(), Mock()
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "input.stl"
            digest = storage.download("files/test", path, 5, checkpoint)
            self.assertEqual(path.read_bytes(), b"input")
            self.assertEqual(len(digest), 64)
        checkpoint.assert_called()

    def test_download_size_bounds_and_truncation(self):
        for size in (None, 0, -1, True, 100 * 1024 * 1024 + 1):
            with tempfile.TemporaryDirectory() as temp, self.assertRaises(WorkerError):
                self.storage().download(
                    "files/test", Path(temp) / "source", size, Mock()
                )
        with tempfile.TemporaryDirectory() as temp, self.assertRaises(WorkerError):
            self.storage().download("files/test", Path(temp) / "source", 6, Mock())
        with tempfile.TemporaryDirectory() as temp, self.assertRaises(WorkerError):
            self.storage(b"inp", declared=5).download(
                "files/test", Path(temp) / "source", 5, Mock()
            )

    def test_expired_lease_interrupts_download(self):
        with tempfile.TemporaryDirectory() as temp, self.assertRaises(LeaseLost):
            self.storage().download(
                "files/test", Path(temp) / "source", 5, Mock(side_effect=LeaseLost())
            )

    def test_upload_is_bounded_and_fenced_before_and_after(self):
        storage, checkpoint = self.storage(), Mock()
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "output.stl"
            path.write_bytes(b"mesh")
            storage.upload("analyses/test/attempt/output.stl", path, checkpoint)
            self.assertEqual(checkpoint.call_count, 2)
            self.assertEqual(
                storage.client.put_object.call_args.kwargs["ContentLength"], 4
            )
            path.write_bytes(b"")
            with self.assertRaises(WorkerError):
                storage.upload("key", path, checkpoint)
