import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from analysis_worker.__main__ import main
from analysis_worker.models import WorkerError


class CliTests(unittest.TestCase):
    def test_two_workers_use_separate_transports_and_shared_capacity(self):
        settings = SimpleNamespace(
            database_url="postgresql://test@127.0.0.1/test",
            analyzer="trusted.module:analyze",
            analyzer_version="test-v1",
        )
        queues = [Mock(), Mock()]
        for queue in queues:
            queue.pull.return_value = []
        with (
            patch(
                "sys.argv", ["worker", "--mode", "local", "--once", "--workers", "2"]
            ),
            patch("analysis_worker.__main__.Settings.from_env", return_value=settings),
            patch("analysis_worker.__main__.JobRepository"),
            patch("analysis_worker.__main__.LocalSubscription", side_effect=queues),
            patch("analysis_worker.__main__.ObjectStorage") as storage,
            patch("analysis_worker.__main__.AnalysisWorker") as worker,
            patch("analysis_worker.__main__.signal.signal"),
        ):
            self.assertEqual(main(), 0)
        self.assertEqual(worker.call_count, 2)
        self.assertIs(
            worker.call_args_list[0].kwargs["execute"],
            worker.call_args_list[1].kwargs["execute"],
        )
        self.assertIs(
            worker.call_args_list[0].kwargs["capacity"],
            worker.call_args_list[1].kwargs["capacity"],
        )
        for queue in queues:
            queue.pull.assert_called_once()
            queue.close.assert_called_once()
        self.assertEqual(storage.return_value.close.call_count, 2)

    def test_local_once_uses_db_transport_and_closes_resources(self):
        settings = SimpleNamespace(
            database_url="postgresql://test@127.0.0.1/test",
            analyzer="trusted.module:analyze",
            analyzer_version="test-v1",
        )
        queue = Mock()
        queue.pull.return_value = []
        with (
            patch("sys.argv", ["worker", "--mode", "local", "--once"]),
            patch(
                "analysis_worker.__main__.Settings.from_env", return_value=settings
            ) as config,
            patch("analysis_worker.__main__.JobRepository") as repository,
            patch(
                "analysis_worker.__main__.LocalSubscription", return_value=queue
            ) as local,
            patch("analysis_worker.__main__.KakaoSubscription") as cloud,
            patch("analysis_worker.__main__.ObjectStorage") as storage,
            patch("analysis_worker.__main__.signal.signal"),
        ):
            self.assertEqual(main(), 0)
            config.assert_called_once_with(mode="local")
            local.assert_called_once_with(repository.return_value, "test-v1")
            cloud.assert_not_called()
            queue.pull.assert_called_once()
            queue.close.assert_called_once()
            storage.return_value.close.assert_called_once()

    def test_default_configuration_stays_pubsub(self):
        with (
            patch("sys.argv", ["worker", "--check-config"]),
            patch("analysis_worker.__main__.Settings.from_env") as config,
            patch("analysis_worker.__main__.JobRepository") as repository,
        ):
            self.assertEqual(main(), 0)
            config.assert_called_once_with(mode="pubsub")
            repository.assert_not_called()

    def test_missing_config_does_not_fallback_to_local(self):
        with (
            patch("sys.argv", ["worker"]),
            patch(
                "analysis_worker.__main__.Settings.from_env",
                side_effect=WorkerError("MISSING_WORKER_CONFIG"),
            ),
            patch("analysis_worker.__main__.LocalSubscription") as local,
        ):
            self.assertEqual(main(), 2)
            local.assert_not_called()

    def test_once_requires_explicit_local_mode(self):
        with (
            patch("sys.argv", ["worker", "--once"]),
            patch("sys.stderr"),
            self.assertRaises(SystemExit) as raised,
        ):
            main()
        self.assertEqual(raised.exception.code, 2)
