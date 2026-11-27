"""One CPU stage run end to end: files, result shape (contract 7.1) and failure codes (7.2)."""

import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import trimesh

import _paths  # noqa: F401
from fixtures import FAST, box, box_with_fin, open_side_box, to_gltf_y_up
from nl3d_cpu.__main__ import main
from nl3d_cpu import stage
from nl3d_cpu.stage import StageRequest, run_stage

DRAGON = {"mode": "GENERATE", "promptEn": "A cute baby dragon figurine sitting."}
RULES = {
    "BUILD_VOLUME",
    "MESH_ERROR",
    "MIN_WALL",
    "MIN_FEATURE",
    "ENCLOSED_CAVITY",
    "OVERHANG",
}


class DisplayPreviewTests(unittest.TestCase):
    def test_preview_glb_is_decimated_but_result_stl_keeps_print_geometry(self):
        # preview.glb는 고객 브라우저로 가므로 면 수를 줄이고, result.stl은 그대로 (S15P31D110-452)
        mesh = trimesh.creation.icosphere(subdivisions=4, radius=10)
        with (
            tempfile.TemporaryDirectory() as folder,
            patch("mesh_measurement.analysis_artifacts.PREVIEW_FACES", 500),
        ):
            files = stage.write_outputs(mesh, Path(folder))
            paths = {f["name"]: Path(f["path"]) for f in files}
            printed = trimesh.load(paths["result.stl"], force="mesh")
            shown = trimesh.load(paths["preview.glb"], force="mesh")
            self.assertEqual(len(printed.faces), len(mesh.faces))
            self.assertLessEqual(len(shown.faces), 500)
            self.assertGreater(len(shown.faces), 0)


class StageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def upload(self, mesh, name="source.stl"):
        path = self.dir / name
        mesh.export(path)
        return path

    def run_request(self, **kwargs):
        kwargs.setdefault("printable", FAST)
        return run_stage(StageRequest(**kwargs), self.dir / "out")

    def test_precise_edit_on_an_upload(self):
        plan = {
            "generative": None,
            "operations": [
                {"op": "RESIZE", "axis": "LONGEST", "targetMm": 30.0},
                {"op": "HOLE", "face": "TOP", "diameterMm": 5.0, "through": True},
            ],
        }
        outcome = self.run_request(
            source_path=self.upload(box()), source_kind="UPLOAD", plan=plan
        )
        result = outcome["result"]
        self.assertEqual(result["mesh"]["bboxMm"], {"x": 30.0, "y": 30.0, "z": 15.0})
        self.assertTrue(result["mesh"]["isWatertight"])
        self.assertEqual(result["printable"]["path"], "keep")
        self.assertEqual(
            [f["name"] for f in result["files"]], ["result.stl", "preview.glb"]
        )
        for item in result["files"]:
            self.assertEqual(Path(item["path"]).stat().st_size, item["sizeBytes"])
        dfm = result["dfmPreview"]
        self.assertEqual({c["ruleCode"] for c in dfm["checks"]}, RULES)
        self.assertTrue(all("autoFixed" in c for c in dfm["checks"]))
        self.assertIn(dfm["verdict"], ("PASS", "WARN"))
        # The quote's integrated analyzer judged it, so the fine feature is measured too
        # (the partial preview always left it unmeasured).
        self.assertEqual(dfm["source"], "official")
        self.assertNotIn("MIN_FEATURE", dfm["unmeasured"])
        stl = trimesh.load(self.dir / "out" / "result.stl")
        self.assertAlmostEqual(stl.extents[0], 30.0, delta=0.001)

    def test_generated_glb_is_turned_z_up_sized_and_thickened(self):
        tall = box_with_fin(0.3)
        tall.apply_scale(1 / 20)  # normalised like generator output
        source = to_gltf_y_up(tall, self.dir / "baked.glb")
        plan = {"generative": DRAGON, "operations": []}
        outcome = self.run_request(
            source_path=source,
            source_kind="GPU_BAKED",
            plan=plan,
            max_dimension_mm=40.0,
        )
        result = outcome["result"]
        bbox = result["mesh"]["bboxMm"]
        self.assertAlmostEqual(max(bbox.values()), 40.0, delta=0.1)
        self.assertGreater(bbox["z"], 0.3 * 40)  # the fin still points up (+Z)
        codes = [w["code"] for w in result["warnings"]]
        self.assertIn("DIMENSIONS_APPROXIMATE", codes)
        self.assertIn("REMESHED", codes)
        checks = {c["ruleCode"]: c for c in result["dfmPreview"]["checks"]}
        wall = checks["MIN_WALL"]
        self.assertFalse(
            checks["MIN_FEATURE"]["autoFixed"]
        )  # never thickened here, so never claimed
        self.assertNotEqual(wall["verdict"], "FAIL")

    def test_failures_use_contract_codes(self):
        source = self.upload(box())
        cases = [
            ({"generative": None, "operations": []}, "PLAN_INVALID"),
            (
                {
                    "generative": None,
                    "operations": [
                        {
                            "op": "HOLE",
                            "diameterMm": 3,
                            "through": True,
                            "offsetMm": {"u": 40},
                        }
                    ],
                },
                "OPERATION_FAILED",
            ),
            ({"generative": DRAGON, "operations": []}, "PLAN_INVALID"),
            (
                {
                    "generative": None,
                    "operations": [
                        {"op": "RESIZE", "axis": "LONGEST", "targetMm": 210}
                    ],
                },
                "OUT_OF_BUILD_VOLUME",
            ),
        ]
        for plan, code in cases:
            with self.subTest(code=code):
                outcome = self.run_request(
                    source_path=source, source_kind="UPLOAD", plan=plan
                )
                self.assertEqual(outcome["failure"]["code"], code)
                self.assertNotIn("result", outcome)
        broken = self.dir / "broken.stl"
        broken.write_bytes(b"not a mesh")
        plan = {
            "generative": None,
            "operations": [{"op": "RESIZE", "axis": "X", "targetMm": 5}],
        }
        outcome = self.run_request(source_path=broken, source_kind="UPLOAD", plan=plan)
        self.assertEqual(outcome["failure"]["code"], "SOURCE_UNREADABLE")

    def test_upload_too_thin_to_print_is_not_returned(self):
        plate = trimesh.creation.box(extents=(20, 20, 0.3))
        plan = {
            "generative": None,
            "operations": [{"op": "RESIZE", "axis": "X", "targetMm": 20}],
        }
        outcome = self.run_request(
            source_path=self.upload(plate), source_kind="UPLOAD", plan=plan
        )
        failure = outcome["failure"]
        self.assertEqual(failure["code"], "NOT_REPAIRABLE")
        # no GPU seed on the upload path: the same file and plan always give the same result
        self.assertFalse(failure["retryable"])
        self.assertEqual(failure["details"]["dfmPreview"]["verdict"], "FAIL")

    def test_edited_generation_gets_a_second_grid_pass(self):
        # a boolean that the inspection rejects once; the second grid pass must clear it
        real = stage.preview
        calls = []

        def flaky(*args, **kwargs):
            dfm = real(*args, **kwargs)
            calls.append(dfm)
            if len(calls) == 1:
                mesh_check = next(
                    c for c in dfm["checks"] if c["ruleCode"] == "MESH_ERROR"
                )
                mesh_check["verdict"] = "FAIL"
                dfm["verdict"] = "FAIL"
            return dfm

        source = to_gltf_y_up(box(1, 1, 0.5), self.dir / "baked.glb")
        plan = {"generative": DRAGON, "operations": [{"op": "KEYRING_LOOP"}]}
        with patch.object(stage, "preview", side_effect=flaky):
            outcome = self.run_request(
                source_path=source,
                source_kind="GPU_BAKED",
                plan=plan,
                max_dimension_mm=30.0,
            )
        self.assertEqual(len(calls), 2)
        result = outcome["result"]
        self.assertIsNotNone(result["printable"]["repair_pass"])
        self.assertIn("repair", result["timingSeconds"])
        with patch.object(stage, "preview", side_effect=flaky):
            calls.clear()
            plan = {"generative": None, "operations": [{"op": "KEYRING_LOOP"}]}
            outcome = self.run_request(
                source_path=self.upload(box()), source_kind="UPLOAD", plan=plan
            )
        # a customer's own file is never remeshed behind their back: ask for another edit
        self.assertEqual(len(calls), 1)
        self.assertEqual(outcome["failure"]["code"], "NOT_REPAIRABLE")
        self.assertIn("위치나 크기", outcome["failure"]["message"])

    def test_generated_keyring_hole_keeps_the_usual_checks(self):
        # bundle 46: on nl3d-cpu-0.3.0 some eye pin holes pass the first check, so skipping it
        # forced a remesh the shape did not need; the hole goes through the usual flow
        real = stage.preview
        calls = []

        def counted(*args, **kwargs):
            calls.append(1)
            return real(*args, **kwargs)

        source = to_gltf_y_up(box(1, 1, 0.5), self.dir / "baked.glb")
        plan = {"generative": DRAGON, "operations": [{"op": "KEYRING_HOLE"}]}
        with patch.object(stage, "preview", side_effect=counted):
            outcome = self.run_request(
                source_path=source,
                source_kind="GPU_BAKED",
                plan=plan,
                max_dimension_mm=30.0,
            )
        result = outcome["result"]
        self.assertEqual(len(calls), 2 if result["printable"]["repair_pass"] else 1)
        self.assertEqual(result["operations"][0]["kind"], "BLIND")
        notes = [w for w in result["warnings"] if w["code"] == "KEYRING_HOLE"]
        self.assertEqual(len(notes), 1)
        self.assertIn("아이핀", notes[0]["message"])
        # an upload keeps the usual flow: judged as it is, never remeshed behind its back
        calls.clear()
        plan = {"generative": None, "operations": [{"op": "KEYRING_HOLE"}]}
        dense = trimesh.Trimesh(
            *trimesh.remesh.subdivide_to_size(
                box(20, 20, 30).vertices, box(20, 20, 30).faces, max_edge=0.5
            )
        )
        with patch.object(stage, "preview", side_effect=counted):
            outcome = self.run_request(
                source_path=self.upload(dense), source_kind="UPLOAD", plan=plan
            )
        self.assertEqual(outcome["result"]["operations"][0]["kind"], "BLIND")
        self.assertNotIn("repair", outcome["result"]["timingSeconds"])

    def test_second_grid_pass_keeps_a_blind_hole_the_customer_asked_for(self):
        # MR !317 review: the repair pass runs after the operations, so filling open shells
        # there would fill a blind HOLE back in (open one way only, not in openings)
        real = stage.preview
        calls = []

        def flaky(*args, **kwargs):
            dfm = real(*args, **kwargs)
            calls.append(dfm)
            if len(calls) == 1:
                mesh_check = next(
                    c for c in dfm["checks"] if c["ruleCode"] == "MESH_ERROR"
                )
                mesh_check["verdict"] = "FAIL"
                dfm["verdict"] = "FAIL"
            return dfm

        cylinder = trimesh.creation.cylinder(radius=20.0, height=40.0, sections=96)
        cylinder.apply_scale(1 / 40)
        source = to_gltf_y_up(cylinder, self.dir / "baked.glb")
        generative = {
            "mode": "GENERATE",
            "promptEn": "A plain solid cylinder.",
            "openings": [],
        }
        hole = {"op": "HOLE", "face": "TOP", "diameterMm": 30.0, "depthMm": 30.0}
        plan = {"generative": generative, "operations": [hole]}
        with patch.object(stage, "preview", side_effect=flaky):
            result = self.run_request(
                source_path=source,
                source_kind="GPU_BAKED",
                plan=plan,
                max_dimension_mm=40.0,
            )["result"]
        self.assertEqual(len(calls), 2)
        self.assertTrue(result["printable"]["repair_pass"]["kept"])
        self.assertEqual(result["printable"]["repair_pass"]["hollow_filled_mm3"], 0)
        stl = trimesh.load(
            next(f["path"] for f in result["files"] if f["name"] == "result.stl")
        )
        full = 3.14159 * 20.0**2 * 40.0  # 50,265 mm³; the hole takes about 21,200 of it
        self.assertLess(stl.volume, 0.75 * full)

    def test_shape_edit_fills_an_open_shell_with_the_generation_openings(self):
        """dev 11/16: one opening in an edit's baked shell left a 0.7 mm hollow shell (89.4 ->
        19.8 cm3). A shape edit is filled like a generation, keeping the openings the original
        generation declared; unknown (None) keeps the default, which leaves a side door."""
        mesh = open_side_box()
        longest = float(mesh.extents.max())
        mesh.apply_scale(1 / longest)  # normalised like Alchemy3D output
        source = to_gltf_y_up(mesh, self.dir / "baked.glb")
        plan = {
            "generative": {
                "mode": "SHAPE_EDIT",
                "promptEn": "Add a small round knob on top.",
            },
            "operations": [],
        }
        filled = {}
        for openings in ((), None, ("SIDE",)):
            with self.subTest(openings=openings):
                result = run_stage(
                    StageRequest(
                        source_path=source,
                        source_kind="GPU_BAKED",
                        plan=plan,
                        mm_per_unit=longest,
                        source_openings=openings,
                        printable=FAST,
                    ),
                    self.dir / f"out_{openings}",
                )["result"]
                filled[openings] = result["printable"]["hollow_filled_mm3"]
        self.assertGreater(filled[()], 0)
        self.assertEqual(filled[None], 0)
        self.assertEqual(filled[("SIDE",)], 0)

    def test_thin_wall_after_cleanup_gets_a_second_pass_only_if_it_helps(self):
        # bundle 26: the service measured 0.59 mm (WARN) on walls our cleanup had thickened
        real = stage.preview
        calls = []

        def thin(*args, **kwargs):
            dfm = real(*args, **kwargs)
            calls.append(dfm)
            if len(calls) == 1 or self.repair_thin:
                wall = next(c for c in dfm["checks"] if c["ruleCode"] == "MIN_WALL")
                wall.update(verdict="WARN", measured=0.59 if len(calls) == 1 else 0.55)
                dfm["verdict"] = "WARN"
            return dfm

        source = to_gltf_y_up(box(1, 1, 0.5), self.dir / "baked.glb")
        plan = {"generative": DRAGON, "operations": []}
        for repair_thin, kept in ((False, True), (True, False)):
            self.repair_thin = repair_thin
            calls.clear()
            with self.subTest(repair_thin=repair_thin):
                with patch.object(stage, "preview", side_effect=thin):
                    result = self.run_request(
                        source_path=source,
                        source_kind="GPU_BAKED",
                        plan=plan,
                        max_dimension_mm=30.0,
                    )["result"]
                self.assertEqual(len(calls), 2)
                self.assertEqual(result["printable"]["repair_pass"]["kept"], kept)
                self.assertEqual(
                    result["dfmPreview"]["verdict"], "PASS" if kept else "WARN"
                )
                # the files on disk are the ones the result describes
                stl = next(f for f in result["files"] if f["name"] == "result.stl")
                self.assertEqual(stage.sha256(stl["path"]), stl["sha256"])
                if not kept:
                    self.assertIs(result["dfmPreview"], calls[0])
        calls.clear()
        self.repair_thin = True
        with patch.object(stage, "preview", side_effect=thin):
            outcome = self.run_request(
                source_path=self.upload(box()),
                source_kind="UPLOAD",
                plan={
                    "generative": None,
                    "operations": [{"op": "RESIZE", "axis": "LONGEST", "targetMm": 30}],
                },
            )
        # an upload is never remeshed for a WARN: the customer sees it as it is
        self.assertEqual(len(calls), 1)
        self.assertEqual(outcome["result"]["dfmPreview"]["verdict"], "WARN")

    def test_upload_edit_that_spoils_the_wall_check_is_refused(self):
        real = stage.preview

        def unmeasured(stl, *args, **kwargs):
            dfm = real(stl, *args, **kwargs)
            if "before" not in str(stl) or self.original_unmeasured:
                wall = next(c for c in dfm["checks"] if c["ruleCode"] == "MIN_WALL")
                wall["verdict"] = "UNMEASURED"
            return dfm

        plan = {"generative": None, "operations": [{"op": "KEYRING_LOOP"}]}
        source = self.upload(box())
        for original_unmeasured, refused in ((False, True), (True, False)):
            self.original_unmeasured = original_unmeasured
            with self.subTest(original_unmeasured=original_unmeasured):
                with patch.object(stage, "preview", side_effect=unmeasured):
                    outcome = self.run_request(
                        source_path=source, source_kind="UPLOAD", plan=plan
                    )
                # only an edit that made a measurable file unmeasurable is refused
                self.assertEqual("failure" in outcome, refused)

    def test_zero_length_sizes_are_contract_failures(self):
        point = trimesh.Trimesh([[0, 0, 0]] * 3, [[0, 1, 2]], process=False)
        resize_x = {"op": "RESIZE", "axis": "X", "targetMm": 5}
        outcome = self.run_request(
            source_path=self.upload(point, "point.stl"),
            source_kind="UPLOAD",
            plan={"generative": None, "operations": [resize_x]},
        )
        self.assertEqual(outcome["failure"]["code"], "SOURCE_UNREADABLE")
        flat = trimesh.Trimesh(
            [[0, 0, 0], [10, 0, 0], [0, 10, 0]], [[0, 1, 2]], process=False
        )
        resize_z = {"op": "RESIZE", "axis": "Z", "targetMm": 5}
        outcome = self.run_request(
            source_path=self.upload(flat, "flat.stl"),
            source_kind="UPLOAD",
            plan={"generative": None, "operations": [resize_z]},
        )
        self.assertEqual(outcome["failure"]["code"], "OPERATION_FAILED")
        self.assertEqual(outcome["failure"]["details"]["operationIndex"], 0)

    def test_cli_writes_stage_json(self):
        plan = self.dir / "plan.json"
        plan.write_text(
            json.dumps({"generative": None, "operations": [{"op": "KEYRING_LOOP"}]}),
            encoding="utf-8",
        )
        args = [
            "--source",
            str(self.upload(box())),
            "--kind",
            "UPLOAD",
            "--plan",
            str(plan),
            "--out",
            str(self.dir / "cli"),
        ]
        with redirect_stdout(io.StringIO()):
            self.assertEqual(main(args), 0)
        saved = json.loads(
            (self.dir / "cli" / "stage.json").read_text(encoding="utf-8")
        )
        self.assertEqual(saved["result"]["mesh"]["components"], 1)


if __name__ == "__main__":
    unittest.main()
