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
from analysis_worker.results import (
    artifact_path,
    mesh_errors,
    pin_split,
    validate_measurements,
)
from tests.fixtures import (
    claim,
    measurement,
    measurement_v2,
    message,
    payload,
    unmeasured_feature,
    witness,
)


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

    def test_numeric_range_wall_failure_preserves_basic_measurements(self):
        value = measurement_v2("FAILED")
        value["wallThicknessP01Mm"] = None
        value["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = (
            "NUMERIC_RANGE_UNSUPPORTED"
        )
        self.assertIs(validate_measurements(value), value)

        for change in (
            {"wallThicknessP01Mm": 0},
            {"volumeMm3": None},
            {"surfaceAreaMm2": None},
            {"isWatertight": None},
        ):
            with self.subTest(change=change), self.assertRaises(WorkerError):
                validate_measurements(value | change)
        missing = copy.deepcopy(value)
        del missing["wallThicknessP01Mm"]
        with self.assertRaises(WorkerError):
            validate_measurements(missing)

    def test_unexplained_or_malformed_missing_p01_still_fails(self):
        for state, reason in (
            ("PROBED", None),
            ("NOT_RUN", "NUMERIC_RANGE_UNSUPPORTED"),
            ("FAILED", "WALL_RAYCAST_FAILED"),
        ):
            value = measurement_v2(state)
            value["wallThicknessP01Mm"] = None
            value["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = reason
            with (
                self.subTest(state=state, reason=reason),
                self.assertRaises(WorkerError),
            ):
                validate_measurements(value)
        value = measurement_v2("FAILED")
        value["wallThicknessP01Mm"] = None
        value["measurementStatus"]["wallLocalMinMm"].update(
            reasonCode="NUMERIC_RANGE_UNSUPPORTED", witness=witness()
        )
        with self.assertRaises(WorkerError):
            validate_measurements(value)

    def test_explained_missing_inspection_measurements_are_saved(self):
        # 불확실한 제작 검사는 운영자 확인으로 넘긴다: 사유가 있으면 저장하고 BE가 가격을 먼저 낸다 (2026-11-17)
        value = measurement_v2("NOT_RUN")
        value["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = (
            "NO_OPPOSING_WALL_OBSERVATION"
        )
        value.update(
            wallThicknessP01Mm=None,
            hasEnclosedCavity=None,
            hasSelfIntersection=None,
            analysisDiagnostics={
                "p01Reason": "WALL_BELOW_NUMERIC_RESOLUTION",
                "cavityReason": "CAVITY_TIMEOUT",
            },
        )
        self.assertIs(validate_measurements(value), value)

    def test_missing_inspection_measurement_without_reason_or_closed_mesh_fails(self):
        base = measurement_v2("NOT_RUN")
        base["analysisDiagnostics"] = {"p01Reason": "MULTIPLE_SHELLS_UNSUPPORTED"}
        for change in (
            {"hasEnclosedCavity": None},  # cavityReason 없음
            {"hasSelfIntersection": None, "isWatertight": False},  # 부피를 믿을 수 없음
            {"wallThicknessP01Mm": None, "analysisDiagnostics": {}},
            {"wallThicknessP01Mm": None, "analysisDiagnostics": {"p01Reason": ""}},
        ):
            with self.subTest(change=change), self.assertRaises(WorkerError):
                validate_measurements(copy.deepcopy(base) | change)
        base["wallThicknessP01Mm"] = None
        self.assertIs(validate_measurements(base), base)

    def test_confirmed_absence_feature(self):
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

    def test_unmeasured_feature_is_complete_without_retry(self):
        for base in (measurement, measurement_v2, lambda: measurement_v2("NOT_RUN")):
            for state in ("NOT_RUN", "FAILED"):
                for method in (None, "convex-cap-caliper-prismatic-root-v3"):
                    value = unmeasured_feature(state, base())
                    value["measurementStatus"]["minFeatureMm"]["method"] = method
                    with self.subTest(state=state, method=method):
                        self.assertIs(validate_measurements(value), value)

    def test_malformed_unmeasured_feature_is_still_retried(self):
        absence = {
            "profileId": "test-only",
            "inspectionCompleted": True,
            "scopeSupported": True,
            "detectedCount": 0,
        }
        # 관측 최소값을 미측정 수치 칸에 옮기면 형식 오류 (0도 포함)
        for number, entry in (
            (0, {}),
            (0.27, {}),
            (None, {"evidence": absence}),
            (None, {"reasonCode": None}),
            (None, {"reasonCode": "partial scope"}),
            (None, {"method": " padded "}),
        ):
            value = unmeasured_feature()
            value["minFeatureMm"] = number
            value["measurementStatus"]["minFeatureMm"].update(entry)
            with self.subTest(number=number, entry=entry):
                with self.assertRaises(WorkerError) as error:
                    validate_measurements(value)
                self.assertEqual(error.exception.code, "INVALID_MEASUREMENT_STATUS")
        # 미측정이어도 다른 필수 측정 누락·부분 결과 표시는 그대로 거절
        for change in ({"volumeMm3": None}, {"quoteReady": False}):
            with self.subTest(change=change):
                with self.assertRaises(WorkerError) as error:
                    validate_measurements(unmeasured_feature() | change)
                self.assertEqual(error.exception.code, "INCOMPLETE_MEASUREMENTS")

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

    def test_wall_local_v2_is_complete_even_when_not_probed(self):
        excluded = {
            "minimumMm": 0.2,
            "reasonCode": "NON_OPPOSING_NORMAL",
            "witness": witness() | {"hitFaceIds": [1, 2, 3]},
        }
        cases = [measurement_v2(), measurement_v2("NOT_RUN"), measurement_v2("FAILED")]
        cases[0]["measurementStatus"]["wallLocalMinMm"]["excludedObservation"] = (
            excluded
        )
        cases[1]["measurementStatus"]["wallLocalMinMm"]["excludedObservation"] = (
            excluded
        )
        cases[2]["measurementStatus"]["wallLocalMinMm"].update(
            method=None, reasonCode="FLOAT32_GEOMETRY_COLLAPSE"
        )
        for value in cases:
            with self.subTest(
                state=value["measurementStatus"]["wallLocalMinMm"]["state"]
            ):
                self.assertIs(validate_measurements(value), value)

    def test_wall_local_v2_strict_contract(self):
        def wall(v):
            return v["measurementStatus"]["wallLocalMinMm"]

        def excluded(**changes):
            return lambda v: wall(v).update(
                excludedObservation={
                    "minimumMm": 0.2,
                    "reasonCode": "NON_OPPOSING_NORMAL",
                    "witness": witness(),
                }
                | changes
            )

        probed = [
            lambda v: wall(v).pop("excludedObservation"),
            lambda v: wall(v).update(extra=None),
            lambda v: wall(v).update(state="MEASURED"),
            lambda v: wall(v).update(reasonCode="LOCAL_WALL_FACE_LIMIT"),
            lambda v: wall(v).update(witness=None),
            lambda v: wall(v).update(method=""),
            lambda v: wall(v)["witness"].update(hitFaceIds=[]),
            lambda v: wall(v)["witness"].update(hitFaceIds=[1.0]),
            lambda v: wall(v)["witness"].update(hitFaceIds=[-1]),
            lambda v: wall(v)["witness"].update(hitFaceIds=[True]),
            lambda v: wall(v)["witness"].update(sourceFaceId="12"),
            lambda v: wall(v)["witness"].update(pointMm=[0, 0]),
            lambda v: wall(v)["witness"].update(direction=[float("nan"), 0, 0]),
            lambda v: wall(v)["witness"].update(hitPointMm=[0, 0, float("inf")]),
            lambda v: wall(v)["witness"].update(normalDotRange=[-1, -0.5]),
            excluded(witness=None),
            excluded(reasonCode="OTHER"),
            excluded(minimumMm=0),
            excluded(minimumMm=float("inf")),
            excluded(extra=1),
            lambda v: v.update(wallLocalMinMm=None),
            lambda v: v.update(wallLocalMinMm=0),
            lambda v: v.update(wallLocalMinMm=float("nan")),
            lambda v: v.update(wallLocalMinMm=True),
            lambda v: v["measurementStatus"].pop("wallLocalMinMm"),
            lambda v: v["measurementStatus"].update(schemaVersion=True),
            lambda v: v["measurementStatus"].update(schemaVersion=3),
        ]
        not_run = [
            lambda v: v.update(wallLocalMinMm=0.5),
            lambda v: wall(v).update(witness=witness()),
            lambda v: wall(v).update(reasonCode=None),
            lambda v: wall(v).update(reasonCode="bad-code"),
        ]
        for state, mutations in (("PROBED", probed), ("NOT_RUN", not_run)):
            for index, mutate in enumerate(mutations):
                value = measurement_v2(state)
                mutate(value)
                with (
                    self.subTest(state=state, case=index),
                    self.assertRaises(WorkerError),
                ):
                    validate_measurements(value)
        missing = measurement_v2()
        missing.pop("wallLocalMinMm")
        with self.assertRaises(WorkerError) as error:
            validate_measurements(missing)
        self.assertEqual(error.exception.code, "INCOMPLETE_MEASUREMENTS")

    def test_v1_cannot_carry_wall_local_value(self):
        validate_measurements(measurement() | {"wallLocalMinMm": None})
        for value in (
            measurement() | {"wallLocalMinMm": 0.5},
            measurement_v2()
            | {"measurementStatus": measurement()["measurementStatus"]},
        ):
            with self.assertRaises(WorkerError):
                validate_measurements(value)

    def test_repair_failure_with_v2_status(self):
        value = measurement_v2("NOT_RUN") | {
            "repairStatus": "FAILED",
            "volumeMm3": None,
            "wallThicknessP01Mm": None,
            "orientations": None,
        }
        value["measurementStatus"]["wallLocalMinMm"]["reasonCode"] = "REPAIR_FAILED"
        self.assertEqual(validate_measurements(value)["repairStatus"], "FAILED")
        value["wallLocalMinMm"] = 0.5
        with self.assertRaises(WorkerError):
            validate_measurements(value)

    def test_pin_split_keeps_summary_fields_and_never_fails(self):
        split = {
            "state": "APPLIED",
            "reasonCode": None,
            "pinFaceCount": 3,
            "minimumPinWidthMm": 0.145,
            "p01State": "NOT_NEEDED",
        }
        value = {"analysisDiagnostics": {"pinSplit": split}}
        self.assertEqual(
            pin_split(value),
            {
                "state": "APPLIED",
                "p01State": "NOT_NEEDED",
                "minimumPinWidthMm": 0.145,
                "reasonCode": None,
                "p01Reason": None,
            },
        )
        # 포기 사유는 BE가 복잡한 모델(시간·후보 상한)을 가르는 데 쓴다. 코드 모양이 아니면 그 값만 null
        abandoned = pin_split(
            {
                "analysisDiagnostics": {
                    "pinSplit": {
                        **split,
                        "state": "ABANDONED",
                        "reasonCode": "PIN_TIME_LIMIT",
                        "p01Reason": "private text",
                    }
                }
            }
        )
        self.assertEqual(abandoned["reasonCode"], "PIN_TIME_LIMIT")
        self.assertIsNone(abandoned["p01Reason"])
        # 처음 보는 상태 이름·null은 그대로 둔다(해석은 BE)
        for state in ("SOMETHING_NEW", None):
            with self.subTest(state=state):
                kept = pin_split(
                    {"analysisDiagnostics": {"pinSplit": {**split, "state": state}}}
                )
                self.assertEqual(kept["state"], state)
        # 진단값 모양이 다르면 저장하지 않는다(분석은 성공, BE는 지금처럼 동의)
        for broken in (
            {},
            {"analysisDiagnostics": None},
            {"analysisDiagnostics": {"pinSplit": None}},
            {"analysisDiagnostics": {"pinSplit": "APPLIED"}},
            {"analysisDiagnostics": {"pinSplit": {**split, "state": 1}}},
            {"analysisDiagnostics": {"pinSplit": {**split, "p01State": ""}}},
            {"analysisDiagnostics": {"pinSplit": {**split, "state": "X" * 65}}},
            {"analysisDiagnostics": {"pinSplit": {**split, "minimumPinWidthMm": 0}}},
            {"analysisDiagnostics": {"pinSplit": {**split, "minimumPinWidthMm": True}}},
            {
                "analysisDiagnostics": {
                    "pinSplit": {**split, "minimumPinWidthMm": float("nan")}
                }
            },
            {
                "analysisDiagnostics": {
                    "pinSplit": {**split, "minimumPinWidthMm": "0.1"}
                }
            },
        ):
            with self.subTest(broken=broken):
                self.assertIsNone(pin_split(broken))

    def test_mesh_errors_keeps_counts_and_never_fails(self):
        """메시 오류 개수(docs/ai/422)는 진단값이라 모양이 다르면 null (S15P31D110-435)"""
        errors = {
            "boundaryEdgeCount": 8,
            "holeCount": 2,
            "nonManifoldEdgeCount": 1,
            "nonManifoldVertexCount": 0,
            "selfIntersection": "FOUND",
            "selfIntersectionPair": [4, 9],
            "selfIntersectionPointMm": [1.0, -2.5, 3.0],
        }

        def wrap(value):
            return {"analysisDiagnostics": {"meshErrors": value}}

        self.assertEqual(mesh_errors(wrap(errors)), errors)
        # 교차가 없거나 확인하지 못했으면 쌍 · 위치를 남기지 않는다
        for state in ("NONE", "NOT_CHECKED"):
            with self.subTest(state=state):
                kept = mesh_errors(wrap({**errors, "selfIntersection": state}))
                self.assertEqual(kept["selfIntersection"], state)
                self.assertIsNone(kept["selfIntersectionPair"])
                self.assertIsNone(kept["selfIntersectionPointMm"])
        for broken in (
            {},
            {"analysisDiagnostics": None},
            wrap(None),
            wrap("FOUND"),
            wrap({**errors, "holeCount": -1}),
            wrap({**errors, "holeCount": 1.0}),
            wrap({**errors, "holeCount": True}),
            wrap({k: v for k, v in errors.items() if k != "boundaryEdgeCount"}),
            wrap({**errors, "selfIntersection": "MAYBE"}),
            wrap({**errors, "selfIntersectionPair": None}),
            wrap({**errors, "selfIntersectionPair": [1]}),
            wrap({**errors, "selfIntersectionPointMm": [1, 2]}),
            wrap({**errors, "selfIntersectionPointMm": [1, 2, float("nan")]}),
        ):
            with self.subTest(broken=broken):
                self.assertIsNone(mesh_errors(broken))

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
