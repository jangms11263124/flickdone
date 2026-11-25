"""112 real geometry, strict state mapping, shared diagnostics and artifacts."""

import hashlib
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

import numpy as np
import trimesh

from mesh_measurement.analysis_budget import AnalysisBudget, AnalysisDeadlineExceeded
from mesh_measurement import cavity_analysis, feature_analysis, inspection
from mesh_measurement import integrated_analysis
from mesh_measurement.integrated_analysis import analyze_file, request_settings
from mesh_measurement.wall_settings import WallMeasurementError
from mesh_measurement.measurement import (
    load_geometry_file,
    MeasurementError,
    normalize_geometry_mm,
)

SETTINGS = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}


class IntegratedAnalysisTests(unittest.TestCase):
    def test_real_pin_split_cannot_silently_use_future_feature_pass(self):
        from tests.test_wall_pins import stepped, polygon

        original = integrated_analysis._inspect_feature_geometry

        def future_feature(*args, **kwargs):
            feature = original(*args, **kwargs)
            feature["minFeatureMm"] = 1.0
            feature["measurementStatus"]["minFeatureMm"].update(
                state="MEASURED", reasonCode=None, evidence={}
            )
            return feature

        with patch.object(
            integrated_analysis, "_inspect_feature_geometry", side_effect=future_feature
        ):
            result = self.run_mesh(stepped(polygon(0.2)))
        self.assertEqual(result["analysisDiagnostics"]["pinSplit"]["state"], "APPLIED")
        self.assertIsNone(result["minFeatureMm"])
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["reasonCode"],
            "PIN_FEATURE_EVIDENCE_CONFLICT",
        )

    def test_real_pin_feature_is_measured_by_its_pin_width(self):
        from tests.test_wall_pins import stepped, polygon

        result = self.run_mesh(stepped(polygon(0.2)))
        split = result["analysisDiagnostics"]["pinSplit"]
        self.assertEqual(split["state"], "APPLIED")
        found = result["analysisDiagnostics"]["globalMinFeature"]
        self.assertEqual(found["source"], "pinWidthMm")
        self.assertEqual(result["minFeatureMm"], found["pinWidthMm"])
        self.assertLess(result["minFeatureMm"], 0.3)
        # 벽 값은 핀을 뺀 값 그대로다 (265)
        self.assertGreater(result["wallLocalMinMm"], result["minFeatureMm"])
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["state"], "MEASURED"
        )

    def global_case(self, local=None, feature=None):
        base_local = {
            "state": "PROBED",
            "minimumObservedMm": 2.0,
            "reportResolutionMm": 0.001,
            "pinSplit": {"state": "NOT_NEEDED", "minimumPinWidthMm": None},
        }
        base_feature = {
            "minFeatureMm": None,
            "reasonCode": "PARTIAL_FEATURE_SCOPE",
            "minimumObservedFeatureMm": None,
            "measurementStatus": {
                "minFeatureMm": {
                    "state": "NOT_RUN",
                    "method": "convex-cap",
                    "reasonCode": "PARTIAL_FEATURE_SCOPE",
                    "evidence": None,
                }
            },
        }
        base_local.update(local or {})
        base_feature.update(feature or {})
        return integrated_analysis._apply_global_min_feature(
            base_local, base_feature, 0.001
        )

    def test_global_min_feature_takes_the_smallest_source(self):
        cases = [
            ({}, {}, 2.0, "localWallMm"),
            (
                {"pinSplit": {"state": "APPLIED", "minimumPinWidthMm": 0.14488}},
                {},
                0.145,
                "pinWidthMm",
            ),
            ({}, {"minimumObservedFeatureMm": 0.5}, 0.5, "observedFeatureMm"),
            ({"pinSplit": {"state": "ABANDONED"}}, {}, 2.0, "localWallMm"),
            ({"pinSplit": {"state": "NO_PIN"}}, {}, 2.0, "localWallMm"),
        ]
        for local, feature, value, source in cases:
            with self.subTest(local=local, feature=feature):
                result = self.global_case(local, feature)
                self.assertEqual(result["minFeatureMm"], value)
                self.assertEqual(result["globalMinFeature"]["source"], source)
                self.assertIsNone(result["reasonCode"])
                self.assertEqual(
                    result["measurementStatus"]["minFeatureMm"]["state"], "MEASURED"
                )

    def test_global_min_feature_keeps_not_run_without_whole_surface_evidence(self):
        cases = [
            ({"state": "NOT_RUN", "minimumObservedMm": None}, {}),
            ({"state": "FAILED", "minimumObservedMm": None}, {}),
            # 핀을 벽 값에서 뺐는데 핀 폭이 없다 (BE: PIN_UNSIZED)
            ({"pinSplit": {"state": "APPLIED", "minimumPinWidthMm": None}}, {}),
            ({"pinSplit": {"state": "SOMETHING_NEW"}}, {}),
            ({"pinSplit": None}, {}),
        ]
        for local, feature in cases:
            with self.subTest(local=local):
                result = self.global_case(local, feature)
                self.assertIsNone(result["minFeatureMm"])
                self.assertIsNone(result["globalMinFeature"])
                self.assertEqual(
                    result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
                )
                self.assertEqual(result["observationReason"], "PARTIAL_FEATURE_SCOPE")
        # 검출기가 끝까지 못 돈 사유(기한·메시 문제)는 그대로 둔다
        for reason, state in (
            ("FEATURE_TIMEOUT", "NOT_RUN"),
            ("FEATURE_INVALID_MESH", "FAILED"),
            ("FEATURE_DIAGNOSTICS_INCOMPLETE", "NOT_RUN"),
        ):
            with self.subTest(reason=reason):
                result = self.global_case(
                    {},
                    {
                        "reasonCode": reason,
                        "measurementStatus": {
                            "minFeatureMm": {
                                "state": state,
                                "method": "convex-cap",
                                "reasonCode": reason,
                                "evidence": None,
                            }
                        },
                    },
                )
                self.assertIsNone(result["minFeatureMm"])
                self.assertEqual(result["reasonCode"], reason)
                self.assertEqual(
                    result["measurementStatus"]["minFeatureMm"]["state"], state
                )

    def test_global_min_feature_reports_at_the_wall_resolution(self):
        # 108과 같은 0.001mm 반올림(half-up). BE 0.3mm 경계는 이 값으로 판정한다
        for width, reported in (
            (0.2994999, 0.299),
            (0.2995, 0.3),
            (0.3004, 0.3),
            (0.3005, 0.301),
        ):
            with self.subTest(width=width):
                result = self.global_case(
                    {"pinSplit": {"state": "APPLIED", "minimumPinWidthMm": width}}
                )
                self.assertEqual(result["minFeatureMm"], reported)

    def test_pin_guard_accepts_measured_values_that_include_the_pin_width(self):
        local = {
            "reportResolutionMm": 0.001,
            "pinSplit": {"state": "APPLIED", "minimumPinWidthMm": 0.14488},
        }
        for value, kept in ((0.145, True), (0.1, True), (0.2, False), (1.0, False)):
            with self.subTest(value=value):
                feature = {
                    "minFeatureMm": value,
                    "reasonCode": None,
                    "measurementStatus": {
                        "minFeatureMm": {
                            "state": "MEASURED",
                            "method": "m",
                            "reasonCode": None,
                            "evidence": None,
                        }
                    },
                }
                integrated_analysis._guard_pin_feature_evidence(local, {}, feature)
                state = feature["measurementStatus"]["minFeatureMm"]["state"]
                self.assertEqual(state, "MEASURED" if kept else "FAILED")

    def test_pin_split_rejects_future_feature_pass_evidence(self):
        for state in ("MEASURED", "NONE_DETECTED"):
            for local_applied in (True, False):
                local = {
                    "pinSplit": {"state": "APPLIED" if local_applied else "NO_PIN"}
                }
                p01 = {
                    "pinSplit": {"state": "NOT_APPLIED" if local_applied else "APPLIED"}
                }
                feature = {
                    "minFeatureMm": 1.0,
                    "reasonCode": None,
                    "measurementStatus": {
                        "minFeatureMm": {
                            "state": state,
                            "method": "future",
                            "reasonCode": None,
                            "evidence": {},
                        }
                    },
                }
                integrated_analysis._guard_pin_feature_evidence(local, p01, feature)
                self.assertIsNone(feature["minFeatureMm"])
                self.assertEqual(
                    feature["measurementStatus"]["minFeatureMm"]["state"], "FAILED"
                )
                self.assertEqual(feature["reasonCode"], "PIN_FEATURE_EVIDENCE_CONFLICT")

    def test_pin_guard_preserves_current_incomplete_feature_states(self):
        for state in ("NOT_RUN", "FAILED"):
            entry = {"state": state, "reasonCode": "ORIGINAL", "evidence": None}
            feature = {
                "minFeatureMm": None,
                "measurementStatus": {"minFeatureMm": entry.copy()},
            }
            integrated_analysis._guard_pin_feature_evidence(
                {"pinSplit": {"state": "APPLIED"}}, {}, feature
            )
            self.assertEqual(feature["measurementStatus"]["minFeatureMm"], entry)

    def run_mesh(self, mesh, unit="MM", verify=None):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            mesh.export(source)
            before = source.read_bytes()
            result = analyze_file(
                source,
                unit,
                SETTINGS,
                directory,
                budget=AnalysisBudget(time.monotonic() + 120),
            )
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(
                result["analysisDiagnostics"]["sourceSha256"],
                hashlib.sha256(before).hexdigest(),
            )
            if verify:
                verify(result, directory)
            return result

    def test_real_box_maps_strict_v2_without_false_readiness_or_absence(self):
        result = self.run_mesh(trimesh.creation.box(extents=(4, 2, 1)))
        self.assertEqual(result["wallThicknessP01Mm"], 1)
        self.assertEqual(result["wallLocalMinMm"], 1)
        self.assertEqual(result["measurementStatus"]["schemaVersion"], 2)
        # 441: 국소 벽(모든 면 광선) 최솟값이 미세 피처 전체 최솟값이 된다. 부재(NONE_DETECTED)는 아니다
        entry = result["measurementStatus"]["minFeatureMm"]
        self.assertEqual(
            entry,
            {
                "state": "MEASURED",
                "method": integrated_analysis.GLOBAL_FEATURE_METHOD,
                "reasonCode": None,
                "evidence": None,
            },
        )
        self.assertEqual(result["minFeatureMm"], 1)
        diagnostics = result["analysisDiagnostics"]
        self.assertEqual(diagnostics["globalMinFeature"]["source"], "localWallMm")
        self.assertEqual(
            diagnostics["featureObservationReason"], "PARTIAL_FEATURE_SCOPE"
        )
        self.assertIsNone(diagnostics["featureReason"])
        self.assertFalse(result["hasEnclosedCavity"])
        self.assertNotIn("quoteReady", result)
        self.assertNotIn("observations", result["measurementStatus"]["minFeatureMm"])
        witness = result["measurementStatus"]["wallLocalMinMm"]["witness"]
        self.assertEqual(
            set(witness),
            {"sourceFaceId", "hitFaceIds", "pointMm", "direction", "hitPointMm"},
        )
        self.assertEqual(len(result["orientations"]), 6)
        self.assertEqual(result["features"]["volumeMm3"], 8)

    def test_progress_reports_each_stage_without_changing_the_result(self):
        # S15P31D110-436: 워커 로그용 단계 알림. 결과(분석 키에 쓰는 값)는 그대로다
        def run(progress=None):
            with tempfile.TemporaryDirectory() as folder:
                directory = Path(folder)
                source = directory / "source.stl"
                trimesh.creation.box(extents=(4, 2, 1)).export(source)
                result = analyze_file(
                    source,
                    "MM",
                    SETTINGS,
                    directory,
                    # 단계 상한보다 넉넉해야 단계 기한(내부 설정 해시)이 매번 같다
                    budget=AnalysisBudget(time.monotonic() + 3600),
                    progress=progress,
                )
            del result["analysisDiagnostics"]["seconds"]
            return result

        events = []
        self.assertEqual(run(events.append), run())
        stages = [
            "load",
            "inspection",
            "p01",
            "localWall",
            "pinSplit",
            "feature",
            "cavity",
            "artifacts",
        ]
        self.assertEqual(
            [(e["stage"], e["state"]) for e in events[::2]],
            [(stage, "STARTED") for stage in stages],
        )
        finished = {e["stage"]: e for e in events[1::2]}
        self.assertEqual(list(finished), stages)
        self.assertEqual(finished["inspection"]["reason"], "NOT_NEEDED")
        self.assertEqual(finished["inspection"]["triangles"], 12)
        self.assertEqual(finished["p01"]["state"], "MEASURED")
        self.assertEqual(finished["cavity"]["state"], "MEASURED")
        # 진행 알림도 저장되는 계약 상태와 같다 (441: 전체 최솟값 MEASURED)
        self.assertEqual(finished["feature"]["state"], "MEASURED")
        self.assertIsNone(finished["feature"]["reason"])
        self.assertTrue(all(e["seconds"] >= 0 for e in finished.values()))

    def test_diagnostics_run_once_and_cached_modules_do_not_rediagnose(self):
        with (
            patch.object(
                inspection, "diagnose_mesh", wraps=inspection.diagnose_mesh
            ) as diagnose,
            patch.object(
                feature_analysis,
                "diagnose_mesh",
                side_effect=AssertionError("duplicate feature diagnosis"),
            ),
            patch.object(
                cavity_analysis,
                "diagnose_mesh",
                side_effect=AssertionError("duplicate cavity diagnosis"),
            ),
        ):
            self.run_mesh(trimesh.creation.box())
        self.assertEqual(diagnose.call_count, 1)

    def test_inch_mm_output_is_binary_stl_no_larger_than_source(self):
        def check(result, directory):
            output = directory / result["outputPath"]
            self.assertEqual(result["outputPath"], "analysis-mm.stl")
            self.assertEqual(output.stat().st_size, 84 + 50 * 12)
            self.assertLessEqual(
                output.stat().st_size, (directory / "source.stl").stat().st_size
            )
            mesh, _ = load_geometry_file(output, "MM")
            # Same float32 precision as a binary STL upload.
            np.testing.assert_allclose(mesh.extents, [25.4, 25.4, 25.4], rtol=1e-7)
            self.assertEqual(result["measuredTarget"], "ORIGINAL")
            self.assertEqual(
                result["measurementStatus"]["wallLocalMinMm"]["state"], "PROBED"
            )

        self.run_mesh(trimesh.creation.box(), "INCH", check)

    def test_far_inch_obj_output_measures_like_the_analysed_mesh(self):
        # MR !133 review: an INCH OBJ at 900,000 mm must not ship a thinner wall
        plate = trimesh.creation.box(extents=[0.405, 10, 20])
        plate.apply_translation([900_000, 0, 0])
        plate.apply_scale(1 / 25.4)
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "far-inch.obj"
            source.write_text(plate.export(file_type="obj", digits=17), "utf-8")
            first = analyze_file(
                source,
                "INCH",
                SETTINGS,
                directory,
                budget=AnalysisBudget(time.monotonic() + 120),
            )
            output = directory / first["outputPath"]
            again_dir = directory / "again"
            again_dir.mkdir()
            second = analyze_file(
                output,
                "MM",
                SETTINGS,
                again_dir,
                budget=AnalysisBudget(time.monotonic() + 120),
            )
        artifact = first["analysisDiagnostics"]["artifacts"]["output"]
        self.assertAlmostEqual(artifact["translationMm"][0], -900_000, places=3)
        for key in ("wallThicknessP01Mm", "wallLocalMinMm", "volumeMm3"):
            with self.subTest(key=key):
                self.assertAlmostEqual(first[key], 0.405 if "wall" in key else 81, 4)
                self.assertAlmostEqual(second[key], first[key], places=5)
        for axis, size in first["bboxMm"].items():
            self.assertAlmostEqual(second["bboxMm"][axis], size, places=6)

    def test_repair_selects_one_mesh_for_dimensions_booleans_and_output(self):
        mesh = trimesh.creation.box(extents=(10, 20, 30))
        mesh.update_faces(np.arange(12) != 3)

        def check(result, directory):
            self.assertEqual(result["repairStatus"], "SUCCEEDED")
            self.assertEqual(result["measuredTarget"], "REPAIRED")
            self.assertTrue(result["isWatertight"])
            selected, _ = load_geometry_file(directory / result["outputPath"], "MM")
            selected, _ = normalize_geometry_mm(selected, "MM")
            self.assertEqual(len(selected.faces), result["triangleCount"])
            self.assertEqual(result["volumeMm3"], 6000)

        self.run_mesh(mesh, verify=check)

    def test_excessive_repair_is_not_accepted_or_filled_with_zero(self):
        mesh = trimesh.creation.box()
        mesh.update_faces(np.arange(12) != 3)
        result = self.run_mesh(mesh)
        self.assertEqual(result["repairStatus"], "FAILED")
        self.assertEqual(result["measuredTarget"], "ORIGINAL")
        self.assertIsNone(result["volumeMm3"])
        self.assertIsNone(result["wallThicknessP01Mm"])
        self.assertIsNone(result["hasEnclosedCavity"])

    def test_preview_is_separate_and_never_used_as_measurement_target(self):
        with patch("mesh_measurement.analysis_artifacts.PREVIEW_REQUIRED_BYTES", 1):

            def check(result, directory):
                self.assertEqual(result["triangleCount"], 12)
                self.assertEqual(result["previewPath"], "preview-mm.stl")
                self.assertTrue((directory / result["previewPath"]).is_file())
                self.assertIsNone(result["outputPath"])
                self.assertTrue(
                    result["analysisDiagnostics"]["artifacts"]["preview"]["displayOnly"]
                )

            self.run_mesh(trimesh.creation.box(), verify=check)

    def test_display_preview_request_makes_preview_for_small_files(self):
        # 말로 만든 결과 · 작품 복사본은 크기와 상관없이 줄인 미리보기를 만든다 (S15P31D110-452)
        mesh = trimesh.creation.icosphere(subdivisions=3, radius=5)
        self.assertEqual(
            request_settings(SETTINGS | {"displayPreview": True}).repair, True
        )
        with (
            patch("mesh_measurement.analysis_artifacts.PREVIEW_FACES", 200),
            tempfile.TemporaryDirectory() as folder,
        ):
            directory = Path(folder)
            source = directory / "source.stl"
            mesh.export(source)
            result = analyze_file(
                source,
                "MM",
                SETTINGS | {"displayPreview": True},
                directory,
                budget=AnalysisBudget(time.monotonic() + 120),
            )
            self.assertEqual(result["previewPath"], "preview-mm.stl")
            display, _ = load_geometry_file(directory / result["previewPath"], "MM")
            display, _ = normalize_geometry_mm(display, "MM")
            self.assertLessEqual(len(display.faces), 200)
            self.assertEqual(result["triangleCount"], len(mesh.faces))
        # 요청이 없으면 10MiB 이하 원본은 지금처럼 미리보기를 만들지 않는다
        self.assertIsNone(self.run_mesh(mesh)["previewPath"])

    def test_display_preview_faces_sets_the_preview_budget(self):
        # 작품(촉각 부조)은 BE가 10만 면을 보낸다. 요청한 상한까지만 줄인다 (S15P31D110-452)
        mesh = trimesh.creation.icosphere(subdivisions=4, radius=5)  # 5,120면
        settings = SETTINGS | {"displayPreview": True, "displayPreviewFaces": 1000}
        self.assertEqual(request_settings(settings).repair, True)
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            mesh.export(source)
            result = analyze_file(
                source,
                "MM",
                settings,
                directory,
                budget=AnalysisBudget(time.monotonic() + 120),
            )
            display, _ = load_geometry_file(directory / result["previewPath"], "MM")
            display, _ = normalize_geometry_mm(display, "MM")
            self.assertLessEqual(len(display.faces), 1000)
            self.assertGreater(len(display.faces), 500)

    def test_decimated_preview_does_not_change_selected_mesh_or_measurements(self):
        mesh = trimesh.creation.torus(
            major_radius=5, minor_radius=1, major_sections=20, minor_sections=10
        )
        with (
            patch("mesh_measurement.analysis_artifacts.PREVIEW_REQUIRED_BYTES", 1),
            patch("mesh_measurement.analysis_artifacts.PREVIEW_FACES", 100),
        ):

            def check(result, directory):
                self.assertEqual(result["triangleCount"], 400)
                display, _ = load_geometry_file(directory / result["previewPath"], "MM")
                display, _ = normalize_geometry_mm(display, "MM")
                self.assertLessEqual(len(display.faces), 100)
                self.assertNotEqual(len(display.faces), result["triangleCount"])
                self.assertEqual(result["features"]["volumeMm3"], result["volumeMm3"])

            self.run_mesh(mesh, verify=check)

    def test_expired_budget_never_reads_or_emits_success(self):
        budget = AnalysisBudget(10, clock=lambda: 10)
        with patch("mesh_measurement.integrated_analysis.load_geometry_file") as load:
            with self.assertRaises(AnalysisDeadlineExceeded):
                analyze_file(
                    Path("unused.stl"), "MM", SETTINGS, Path("."), budget=budget
                )
        load.assert_not_called()

    def test_feature_timeout_keeps_null_and_specific_reason(self):
        with patch.object(
            feature_analysis,
            "observe_caps",
            side_effect=MeasurementError("FEATURE_TIMEOUT"),
        ):
            result = self.run_mesh(trimesh.creation.box())
        entry = result["measurementStatus"]["minFeatureMm"]
        self.assertIsNone(result["minFeatureMm"])
        self.assertEqual(entry["state"], "NOT_RUN")
        self.assertEqual(entry["reasonCode"], "FEATURE_TIMEOUT")

    def test_wall_timeout_keeps_null_and_specific_reason(self):
        with patch(
            "mesh_measurement.local_wall._check_deadline",
            side_effect=WallMeasurementError("LOCAL_WALL_TIME_LIMIT"),
        ):
            result = self.run_mesh(trimesh.creation.box())
        self.assertIsNone(result["wallLocalMinMm"])
        entry = result["measurementStatus"]["wallLocalMinMm"]
        self.assertEqual(entry["state"], "FAILED")
        self.assertEqual(entry["reasonCode"], "LOCAL_WALL_TIME_LIMIT")
        self.assertIsNone(entry["witness"])
        # 표면 전체를 보지 못했으니 미세 피처도 전체 최솟값을 만들지 않는다 (441)
        self.assertIsNone(result["minFeatureMm"])
        self.assertEqual(
            result["measurementStatus"]["minFeatureMm"]["state"], "NOT_RUN"
        )
        self.assertIsNone(result["analysisDiagnostics"]["globalMinFeature"])

    def test_cavity_timeout_is_not_fabricated_as_no_cavity(self):
        with patch.object(
            cavity_analysis,
            "classify_shells",
            side_effect=MeasurementError("CAVITY_TIMEOUT"),
        ):
            result = self.run_mesh(trimesh.creation.box())
        self.assertIsNone(result["hasEnclosedCavity"])
        self.assertEqual(
            result["analysisDiagnostics"]["cavityReason"], "CAVITY_TIMEOUT"
        )

    def test_stage_budget_never_extends_remaining_attempt(self):
        budget = AnalysisBudget(100, clock=lambda: 95)
        self.assertEqual(budget.stage_seconds(300), 5)
        self.assertEqual(budget.stage_seconds(2), 2)

    def test_local_stage_uses_resource_limit_or_remaining_attempt(self):
        original = integrated_analysis.inspect_local_wall
        for remaining, expected in ((300, 60), (45, 45)):
            with (
                self.subTest(remaining=remaining),
                tempfile.TemporaryDirectory() as folder,
            ):
                directory = Path(folder)
                source = directory / "source.stl"
                trimesh.creation.box().export(source)
                with patch.object(
                    integrated_analysis, "inspect_local_wall", wraps=original
                ) as local:
                    result = analyze_file(
                        source,
                        "MM",
                        SETTINGS,
                        directory,
                        budget=AnalysisBudget(remaining, clock=lambda: 0),
                    )
                self.assertEqual(
                    local.call_args.args[2].local_timeout_seconds, expected
                )
                self.assertEqual(result["wallLocalMinMm"], 1)

    def test_thirty_seconds_is_not_an_integrated_failure_boundary(self):
        original = integrated_analysis.inspect_local_wall
        elapsed = [0]

        def completes_after_target(*args, **kwargs):
            result = original(*args, **kwargs)
            elapsed[0] = 31
            return result

        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            trimesh.creation.box().export(source)
            with patch.object(
                integrated_analysis,
                "inspect_local_wall",
                side_effect=completes_after_target,
            ):
                result = analyze_file(
                    source,
                    "MM",
                    SETTINGS,
                    directory,
                    budget=AnalysisBudget(300, clock=lambda: elapsed[0]),
                )
        self.assertEqual(
            result["measurementStatus"]["wallLocalMinMm"]["state"], "PROBED"
        )
        self.assertEqual(result["wallLocalMinMm"], 1)
        # Injected elapsed time verifies policy, not real 31-second performance.

    def test_invalid_settings_cannot_override_unagreed_limits(self):
        for value in (
            SETTINGS | {"wallPercentile": True},
            SETTINGS | {"wallPercentile": 2},
            SETTINGS | {"max_triangles": 10_000_000},
            SETTINGS | {"repair": "yes"},
            SETTINGS | {"overhangAngleDeg": float("nan")},
            # 화면용 미리보기 요청은 참일 때만 넣는다 (S15P31D110-452)
            SETTINGS | {"displayPreview": False},
            SETTINGS | {"displayPreview": 1},
            # 면 수 상한은 displayPreview와 함께, 정한 범위의 정수만
            SETTINGS | {"displayPreviewFaces": 100_000},
            SETTINGS | {"displayPreview": True, "displayPreviewFaces": 999},
            SETTINGS | {"displayPreview": True, "displayPreviewFaces": 200_001},
            SETTINGS | {"displayPreview": True, "displayPreviewFaces": True},
            SETTINGS | {"displayPreview": True, "displayPreviewFaces": 1500.0},
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                request_settings(value)

    def test_unfinished_diagnostics_are_not_fabricated_as_repair_failure(self):
        original = inspection._inspect_geometry

        def incomplete(*args):
            result, mesh = original(*args)
            result["repairStatus"] = None
            return result, mesh

        with patch(
            "mesh_measurement.integrated_analysis._inspect_geometry",
            side_effect=incomplete,
        ):
            with self.assertRaises(MeasurementError) as error:
                self.run_mesh(trimesh.creation.box())
        self.assertEqual(error.exception.code, "ANALYSIS_DIAGNOSTICS_INCOMPLETE")


if __name__ == "__main__":
    unittest.main()
