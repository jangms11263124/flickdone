import copy
import dataclasses
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

from analysis_worker.config import Settings, endpoint
from analysis_worker.models import AnalysisRequest, WorkerError, analysis_key, uuid7
from analysis_worker.pubsub import KakaoSubscription, Message
from analysis_worker.results import artifact_path, validate_measurements
from tests.fixtures import claim, measurement, message, payload


class RequestTests(unittest.TestCase):
    def test_roundtrip(self):
        value = payload()
        self.assertEqual(AnalysisRequest.parse(value).payload(), value)

    def test_settings_key_order_does_not_change_published_digest(self):
        value = payload()
        value["settings"] = dict(reversed(list(value["settings"].items())))
        parsed = AnalysisRequest.parse(value)
        self.assertEqual(parsed.settings_digest, value["settingsHash"])

    def test_untrusted_or_malformed_fields(self):
        for change in (
            {"jobId": "not-uuid"},
            {"unit": "cm"},
            {"unit": []},
            {"storageKey": "uploads/not-final"},
            {"settingsHash": "wrong"},
            {"settings": {}},
            {"analyzerVersion": "x" * 33},
            {"extra": True},
        ):
            with self.subTest(change=change), self.assertRaises(WorkerError):
                AnalysisRequest.parse(payload(**change))

    def test_invalid_base64_and_json(self):
        for data in (None, "not-base64", "W10=", "a" * 16001):
            with self.subTest(data=str(data)[:20]), self.assertRaises(WorkerError):
                Message("ack", data).request()

    def test_key_depends_on_each_identity_field(self):
        first = claim().request
        key = analysis_key("a" * 64, first)
        self.assertEqual(len(key), 64)
        for field, value in (
            ("unit", "INCH"),
            ("analyzer_version", "new"),
            ("settings_digest", "new"),
        ):
            self.assertNotEqual(
                key,
                analysis_key("a" * 64, dataclasses.replace(first, **{field: value})),
            )
        self.assertNotEqual(key, analysis_key("b" * 64, first))

    def test_uuid_version_variant(self):
        value = uuid7()
        self.assertEqual(value.version, 7)
        self.assertNotEqual(value, uuid7())


class MeasurementTests(unittest.TestCase):
    def test_complete_measurements(self):
        value = measurement()
        self.assertIs(validate_measurements(value), value)

    def test_basics_are_not_final_results(self):
        for value in (
            {"status": "BASIC_MEASURED"},
            measurement() | {"quoteReady": False},
        ):
            with self.assertRaises(WorkerError):
                validate_measurements(value)

    def test_missing_and_invalid_values(self):
        for field, value in (
            ("wallThicknessP01Mm", None),
            ("minFeatureMm", 0),
            ("overhangRatio", 1.01),
            ("isManifold", None),
            ("isManifold", 0),
            ("volumeMm3", float("nan")),
            ("triangleCount", True),
            ("surfaceAreaMm2", -1),
            ("features", {"x": float("inf")}),
        ):
            with self.subTest(field=field), self.assertRaises(WorkerError):
                validate_measurements(measurement() | {field: value})

    def test_direction_precision_and_missing_direction(self):
        for mutate in (
            lambda v: v["orientations"].pop(),
            lambda v: v["orientations"][2]["bboxMm"].update(y=30.000000000000004),
            lambda v: v["orientations"][0].update(overhangRatio=0.1),
            lambda v: v["orientations"][1].update(code="ORIGINAL"),
        ):
            value = measurement()
            mutate(value)
            with self.assertRaises(WorkerError):
                validate_measurements(value)

    def test_confirmed_absence_and_failed_feature(self):
        value = measurement()
        value["minFeatureMm"] = None
        status = value["measurementStatus"]["minFeatureMm"]
        status.update(
            state="NONE_DETECTED",
            evidence={
                "profileId": "test-only",
                "inspectionCompleted": True,
                "scopeSupported": True,
                "detectedCount": 0,
            },
        )
        validate_measurements(value)
        for field, item in (
            ("inspectionCompleted", False),
            ("scopeSupported", False),
            ("detectedCount", True),
            ("detectedCount", 1),
        ):
            bad = copy.deepcopy(value)
            bad["measurementStatus"]["minFeatureMm"]["evidence"][field] = item
            with self.subTest(field=field, value=item), self.assertRaises(WorkerError):
                validate_measurements(bad)
        for state in ("FAILED", "NOT_RUN"):
            bad = copy.deepcopy(value)
            bad["measurementStatus"]["minFeatureMm"].update(
                state=state, method=None, reasonCode="NOT_IMPLEMENTED", evidence=None
            )
            with self.assertRaises(WorkerError):
                validate_measurements(bad)

    def test_repair_failure_is_evidence_not_automatic_pass(self):
        value = measurement() | {
            "repairStatus": "FAILED",
            "volumeMm3": None,
            "isManifold": False,
            "wallThicknessP01Mm": None,
            "orientations": None,
        }
        self.assertEqual(validate_measurements(value)["repairStatus"], "FAILED")
        with self.assertRaises(WorkerError):
            validate_measurements(value | {"volumeMm3": 100})

    def test_artifact_path_rejects_escape(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            (directory / "output.stl").write_bytes(b"mesh")
            self.assertEqual(
                artifact_path(directory, "output.stl"), directory / "output.stl"
            )
            for value in ("../output.stl", "missing.stl", "", 1):
                with self.assertRaises(WorkerError):
                    artifact_path(directory, value)


class TransportTests(unittest.TestCase):
    def settings(self):
        return Settings(
            "postgresql://test",
            "https://queue.invalid",
            "sub",
            "test-id",
            "test-secret",
            "https://storage.invalid",
            "test-bucket",
            "access",
            "secret",
            "test-region",
            "tests.fixtures:analyze",
            "worker-test-1",
        )

    def test_pull_and_ack(self):
        requests = []
        encoded = message().data

        def respond(request):
            requests.append(request)
            if request.url.path.endswith("/pull"):
                return httpx.Response(
                    200,
                    json={
                        "receivedMessages": [
                            {"ackId": "a", "message": {"data": encoded}}
                        ]
                    },
                )
            return httpx.Response(200, json={})

        with_queue = KakaoSubscription(
            self.settings(), transport=httpx.MockTransport(respond)
        )
        try:
            msg = with_queue.pull()[0]
            msg.request()
            with_queue.ack(msg)
        finally:
            with_queue.close()
        self.assertEqual(
            json.loads(requests[0].content), {"maxMessages": 1, "waitTime": "20s"}
        )
        self.assertEqual(json.loads(requests[1].content), {"ackIds": ["a"]})
        self.assertEqual(requests[0].headers["Credential-ID"], "test-id")

    def test_http_failure_redirect_and_partial_ack(self):
        for status, body in (
            (401, {}),
            (302, {}),
            (200, {"failure": [{"ackID": "a"}]}),
        ):
            queue = KakaoSubscription(
                self.settings(),
                transport=httpx.MockTransport(
                    lambda _: httpx.Response(status, json=body)
                ),
            )
            try:
                with self.assertRaises(WorkerError):
                    queue.ack(Message("a", ""))
            finally:
                queue.close()

    def test_endpoint_and_secret_repr(self):
        self.assertNotIn("test-secret", repr(self.settings()))
        self.assertEqual(endpoint("http://127.0.0.1:9000/"), "http://127.0.0.1:9000")
        for value in (
            "http://example.com",
            "https://user:pass@example.com",
            "https://example.com/?secret=1",
            "file:///tmp",
        ):
            with self.assertRaises(WorkerError):
                endpoint(value)

    def test_missing_config_fails_closed(self):
        with patch.dict("os.environ", {}, clear=True), self.assertRaises(WorkerError):
            Settings.from_env()
