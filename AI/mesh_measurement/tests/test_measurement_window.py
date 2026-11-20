"""측정 단계 전체 90초 (복잡한 모델은 운영자 검토).

시간 상한이 있는 측정 단계(자기 교차·국소 벽·미세 피처·내부 빈 공간)는 분석 시작부터 90초 안에서만 돈다.
다 쓰면 각 단계가 기존 시간 상한 결과로 끝나고, 결과 파일은 시도 예산으로 만들어 저장할 수 있어야 한다.
시계는 가짜다: 예산 시계는 단계 사이에 건너뛰고, 단계 안의 기한 확인은 부를 때마다 1초씩 간다.
"""

import importlib
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import trimesh

from mesh_measurement import integrated_analysis
from mesh_measurement.analysis_budget import AnalysisBudget
from mesh_measurement.integrated_analysis import (
    MEASUREMENT_SECONDS,
    MIN_STAGE_SECONDS,
    analyze_file,
)

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "backend/worker"))
results = importlib.import_module("analysis_worker.results")

SETTINGS = {"repair": True, "wallPercentile": 1, "overhangAngleDeg": 45}


class Ticking:
    """부를 때마다 1초씩 가는 단계 안 시계. 0.001초 상한은 첫 확인에서 반드시 넘는다."""

    def __init__(self):
        self.now = 0.0

    def __call__(self):
        self.now += 1.0
        return self.now


class MeasurementWindowTests(unittest.TestCase):
    def run_box(self, *, budget_seconds=300, slow_stages=False):
        """P01이 끝나면 예산 시계를 95초로 옮긴다(측정 90초를 다 쓴 상태)."""
        elapsed = [0.0]
        original = integrated_analysis.measure_verified_wall

        def jumps(*args, **kwargs):
            value = original(*args, **kwargs)
            elapsed[0] = 95.0
            return value

        calls = {}

        def spy(name, function, **extra):
            def wrapped(*args, **kwargs):
                calls[name] = args[2]
                return function(*args, **{**kwargs, **extra})

            return wrapped

        ticking = Ticking()
        stage_clock = SimpleNamespace(monotonic=ticking)
        patches = [
            patch.object(
                integrated_analysis, "measure_verified_wall", side_effect=jumps
            ),
            patch.object(
                integrated_analysis,
                "inspect_local_wall",
                spy(
                    "localWall",
                    integrated_analysis.inspect_local_wall,
                    **({"clock": ticking} if slow_stages else {}),
                ),
            ),
            patch.object(
                integrated_analysis,
                "_inspect_feature_geometry",
                spy("feature", integrated_analysis._inspect_feature_geometry),
            ),
            patch.object(
                integrated_analysis,
                "_inspect_cavity_geometry",
                spy("cavity", integrated_analysis._inspect_cavity_geometry),
            ),
        ]
        if slow_stages:
            for module in (
                "feature_caps",
                "feature_analysis",
                "cavity_containment",
                "cavity_analysis",
            ):
                patches.append(patch(f"mesh_measurement.{module}.time", stage_clock))
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = directory / "source.stl"
            trimesh.creation.box(extents=(10, 10, 10)).export(source)
            for item in patches:
                item.start()
            try:
                result = analyze_file(
                    source,
                    "MM",
                    SETTINGS,
                    directory,
                    budget=AnalysisBudget(budget_seconds, clock=lambda: elapsed[0]),
                )
            finally:
                for item in reversed(patches):
                    item.stop()
            # 결과 파일은 측정 시간과 관계없이 시도 예산으로 만든다
            self.assertIn("artifacts", result["analysisDiagnostics"]["seconds"])
        return result, calls

    def test_stages_after_window_end_with_their_time_limit_results(self):
        result, calls = self.run_box(slow_stages=True)
        for name, field in (
            ("localWall", "local_timeout_seconds"),
            ("feature", "timeout_seconds"),
            ("cavity", "timeout_seconds"),
        ):
            self.assertEqual(getattr(calls[name], field), MIN_STAGE_SECONDS, name)
        status = result["measurementStatus"]
        self.assertEqual(
            status["wallLocalMinMm"]["reasonCode"], "LOCAL_WALL_TIME_LIMIT"
        )
        self.assertIsNone(result["wallLocalMinMm"])
        self.assertEqual(status["minFeatureMm"]["state"], "NOT_RUN")
        self.assertEqual(status["minFeatureMm"]["reasonCode"], "FEATURE_TIMEOUT")
        self.assertIsNone(result["hasEnclosedCavity"])
        self.assertEqual(
            result["analysisDiagnostics"]["cavityReason"], "CAVITY_TIMEOUT"
        )
        # 가격 형상(부피·크기·방향)과 결과 파일은 그대로 있다
        self.assertIsNotNone(result["volumeMm3"])
        self.assertTrue(result["orientations"])
        # 워커가 저장할 수 있고, 같은 파일의 다음 작업이 다시 쓰지 않는 결과다
        results.validate_measurements(result)
        self.assertFalse(results.reusable_result(result))

    def test_stage_limits_inside_the_window(self):
        elapsed = [0.0]
        seen = {}
        original = integrated_analysis._inspect_geometry

        def inspect(geometry, unit, settings, limits):
            seen["intersection"] = settings.intersection_timeout_seconds
            value = original(geometry, unit, settings, limits)
            elapsed[0] = 80.0  # 메시 검사에 80초를 썼다
            return value

        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(integrated_analysis, "_inspect_geometry", inspect),
            patch.object(
                integrated_analysis,
                "inspect_local_wall",
                wraps=integrated_analysis.inspect_local_wall,
            ) as local,
            patch.object(
                integrated_analysis,
                "_inspect_feature_geometry",
                wraps=integrated_analysis._inspect_feature_geometry,
            ) as feature,
        ):
            directory = Path(folder)
            source = directory / "source.stl"
            trimesh.creation.box().export(source)
            result = analyze_file(
                source,
                "MM",
                SETTINGS,
                directory,
                budget=AnalysisBudget(900, clock=lambda: elapsed[0]),
            )
        # 15분 시도라도 자기 교차는 90초를 넘지 않는다(기본 120초)
        self.assertEqual(seen["intersection"], MEASUREMENT_SECONDS)
        # 남은 측정 시간 10초가 단계 기본 상한(60·30초)보다 작으면 그 시간까지만
        self.assertEqual(local.call_args.args[2].local_timeout_seconds, 10)
        self.assertEqual(feature.call_args.args[2].timeout_seconds, 10)
        # 진단 해시는 줄인 상한이 아니라 정해 둔 설정으로 낸다
        internal = result["analysisDiagnostics"]["internalSettings"]
        self.assertEqual(internal["inspection"]["intersection_timeout_seconds"], 120)
        self.assertEqual(internal["wall"]["local_timeout_seconds"], 60)
        self.assertEqual(internal["measurementSeconds"], MEASUREMENT_SECONDS)
        self.assertEqual(
            result["measurementStatus"]["wallLocalMinMm"]["state"], "PROBED"
        )


if __name__ == "__main__":
    unittest.main()
