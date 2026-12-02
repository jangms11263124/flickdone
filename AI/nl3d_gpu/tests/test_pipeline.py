"""One GPU job end to end with fake models: stage order, outputs, model placement and failures."""

import hashlib
from pathlib import Path
import tempfile
import unittest

import numpy as np

import _paths  # noqa: F401
from fakes import OutOfMemoryError, box_stl, parts
from nl3d_gpu.pipeline import OUTPUT_FILES, GpuJob, redraw_mm_per_unit, run_job
from nl3d_gpu.settings import (
    EDIT_KEEP_SUFFIX,
    EDIT_SOLID_HINT,
    EDIT_VIEWS,
    IMAGE_STYLE_SUFFIX,
    REDRAW_KEEP_SUFFIX,
    GpuSettings,
)

DRAGON = "A cute baby dragon figurine sitting."
WINGS = "Spread the dragon's wings wide open."
CUDA_FAULT = "CUDA error: an illegal memory access was encountered"


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.parts = parts()
        self.host = self.parts.host

    def tearDown(self):
        self.tmp.cleanup()

    def generate(self, job_id="g1", seed=7):
        return run_job(
            GpuJob(job_id, "GENERATE", DRAGON, seed), self.dir / job_id, self.parts
        )

    def edit(self, source, job_id="e1", unit="MM"):
        job = GpuJob(
            job_id, "SHAPE_EDIT", WINGS, 11, source_path=source, source_unit=unit
        )
        return run_job(job, self.dir / job_id, self.parts)

    def test_generate_runs_flux_cutout_trellis_and_bake(self):
        seen = []
        job = GpuJob("g1", "GENERATE", DRAGON, 7)
        record = run_job(job, self.dir / "g1", self.parts, on_stage=seen.append)
        self.assertEqual(record["status"], "SUCCEEDED")
        order = ["GENERATING_IMAGE", "REMOVING_BACKGROUND", "BUILDING_3D", "BAKING"]
        self.assertEqual([s["stage"] for s in record["stages"]], order)
        self.assertEqual(seen, order)  # what the worker sends with its heartbeat
        self.assertEqual(record["gpuOutput"], {"seed": 7, "files": list(OUTPUT_FILES)})
        for name in OUTPUT_FILES:
            self.assertGreater((self.dir / "g1" / name).stat().st_size, 0)
        flux = self.host.flux.calls[0]
        self.assertEqual(flux["prompt"], DRAGON + IMAGE_STYLE_SUFFIX)
        self.assertEqual(flux["generator"], ("generator", 7))
        trellis = self.host.models["trellis"].calls[0]
        self.assertEqual((trellis["mode"], trellis["seed"]), ("RGBA", 7))
        self.assertEqual(trellis["pipeline_type"], "1024_cascade")
        # bundle 53: stronger guidance for structure and shape, texture left alone
        for key in ("sparse_structure_sampler_params", "shape_slat_sampler_params"):
            self.assertEqual(trellis["sampler"][key], {"guidance_strength": 11.25})
        self.assertNotIn("tex_slat_sampler_params", trellis["sampler"])
        # FLUX waits in RAM for the 3D and bake stages (bundle 41); TRELLIS.2 is swapped in
        self.assertEqual(self.host.flux_device, "cpu")
        self.assertEqual(
            (record["loadedBefore"], record["loadedAfter"]), (None, "TRELLIS")
        )
        self.assertTrue(all("peak_gib" in s for s in record["stages"]))

    def test_shape_edit_reports_mm_per_unit_and_leaves_the_source_alone(self):
        source = box_stl(self.dir / "upload.stl")
        before = sha256(source)
        record = self.edit(source)
        self.assertEqual(record["status"], "SUCCEEDED")
        self.assertEqual(
            [s["stage"] for s in record["stages"]],
            [
                "RENDERING_SOURCE",
                "EDITING_IMAGE",
                "REMOVING_BACKGROUND",
                "EDITING_3D",
                "BAKING",
            ],
        )
        # RENDERING_SOURCE is Blender, not the worker's GPU
        self.assertNotIn("peak_gib", record["stages"][0])
        self.assertEqual(  # NOSONAR(S5906) mmPerUnit은 source.py가 round(..., 6)로 정한 결정적 계약값이라 정확히 같아야 한다(근사 비교는 반올림 누락을 못 잡음)
            record["gpuOutput"]["mmPerUnit"],
            round(40 / GpuSettings().normalised_longest, 6),
        )
        self.assertEqual(sha256(source), before)
        alchemy = self.host.models["alchemy"].calls[0]
        self.assertEqual(Path(alchemy["source"]).name, "edit_source.glb")
        # +Z-up upload (40 x 20 x 10) becomes +Y-up glTF (40 x 10 x 20)
        np.testing.assert_allclose(alchemy["mesh"].extents, [40, 10, 20], atol=1e-6)
        flux = self.host.flux.calls[0]
        self.assertEqual(flux["prompt"], WINGS + EDIT_KEEP_SUFFIX + EDIT_SOLID_HINT)
        self.assertEqual(len(flux["image"]), 1)
        # FLUX is parked in RAM for the edit and comes back for the next job (the fake FLUX
        # refuses to draw unless it is on the GPU), then waits in RAM again
        self.assertEqual(self.host.flux_device, "cpu")
        self.assertEqual(self.host.active, "alchemy")
        self.assertEqual(self.generate()["status"], "SUCCEEDED")
        self.assertEqual(len(self.host.flux.calls), 2)
        self.assertEqual(self.host.flux_device, "cpu")
        self.assertEqual(self.host.active, "trellis")

    def test_edit_side_picks_the_view_and_is_recorded(self):
        source = box_stl(self.dir / "upload.stl")
        job = GpuJob(
            "e2", "SHAPE_EDIT", WINGS, 11, source_path=source, edit_side="BACK"
        )
        record = run_job(job, self.dir / "e2", self.parts)
        self.assertEqual(record["status"], "SUCCEEDED")
        self.assertEqual(tuple(self.parts.render.calls[-1]["view"]), EDIT_VIEWS["BACK"])
        self.assertEqual(record["edit"]["side"], "BACK")
        self.assertEqual(record["edit"]["view"], list(EDIT_VIEWS["BACK"]))
        self.assertEqual(
            record["edit"]["normalisedLongest"], GpuSettings().normalised_longest
        )

    def test_default_view_without_a_side_and_bad_sides_refused(self):
        source = box_stl(self.dir / "upload.stl")
        self.edit(source)
        self.assertEqual(
            tuple(self.parts.render.calls[-1]["view"]), GpuSettings().edit_view
        )
        with self.assertRaises(ValueError):
            GpuJob(
                "e3", "SHAPE_EDIT", WINGS, 1, source_path=source, edit_side="LEFTISH"
            )
        with self.assertRaises(ValueError):
            GpuJob("g3", "GENERATE", DRAGON, 1, edit_side="BACK")

    def test_redraw_builds_a_new_model_from_the_edited_picture(self):
        """REDRAW (bundle 51): FLUX edits the source picture, TRELLIS.2 builds the model from it;
        Alchemy3D and the source 3D are not used, and the size follows the source."""
        source = box_stl(self.dir / "upload.stl")
        job = GpuJob(
            "r1", "SHAPE_EDIT", WINGS, 11, source_path=source, edit_route="REDRAW"
        )
        record = run_job(job, self.dir / "r1", self.parts)
        self.assertEqual(record["status"], "SUCCEEDED")
        stages = [s["stage"] for s in record["stages"]]
        self.assertEqual(
            stages,
            [
                "RENDERING_SOURCE",
                "EDITING_IMAGE",
                "REMOVING_BACKGROUND",
                "BUILDING_3D",
                "BAKING",
            ],
        )
        self.assertEqual(len(self.host.models["alchemy"].calls), 0)
        self.assertEqual(len(self.host.models["trellis"].calls), 1)
        flux = self.host.flux.calls[-1]
        self.assertEqual(flux["prompt"], WINGS + REDRAW_KEEP_SUFFIX + EDIT_SOLID_HINT)
        self.assertEqual(record["edit"]["route"], "REDRAW")
        # no decoder or shell size from the fakes: the unit grid stands in
        self.assertEqual(
            record["gpuOutput"]["mmPerUnit"], record["source"]["longestMm"]
        )

    def test_redraw_draws_from_the_front_whatever_the_side(self):
        source = box_stl(self.dir / "upload.stl")
        job = GpuJob(
            "r2",
            "SHAPE_EDIT",
            WINGS,
            11,
            source_path=source,
            edit_side="BACK",
            edit_route="REDRAW",
        )
        run_job(job, self.dir / "r2", self.parts)
        self.assertEqual(
            tuple(self.parts.render.calls[-1]["view"]), GpuSettings().edit_view
        )

    def test_redraw_scale_follows_the_decoder_mesh(self):
        decoder = {"low": [-0.2, -0.5, -0.1], "high": [0.2, 0.3, 0.1]}
        self.assertEqual(redraw_mm_per_unit(40.0, decoder, {}), 50.0)
        self.assertEqual(redraw_mm_per_unit(40.0, {}, {"extents": [0.5, 0.8]}), 50.0)

    def test_generate_cannot_take_the_redraw_route(self):
        with self.assertRaises(ValueError):
            GpuJob("g4", "GENERATE", DRAGON, 1, edit_route="REDRAW")

    def test_inch_source_is_measured_in_millimetres(self):
        source = box_stl(self.dir / "inch.stl", extents=(2.0, 1.0, 0.5))
        record = self.edit(source, unit="INCH")
        self.assertEqual(record["source"]["longestMm"], 50.8)
        self.assertEqual(  # NOSONAR(S5906) mmPerUnit은 source.py가 round(..., 6)로 정한 결정적 계약값이라 정확히 같아야 한다(근사 비교는 반올림 누락을 못 잡음)
            record["gpuOutput"]["mmPerUnit"],
            round(50.8 / GpuSettings().normalised_longest, 6),
        )

    def test_unreadable_source_fails_before_any_model_runs(self):
        source = self.dir / "broken.stl"
        source.write_bytes(b"solid nothing\nendsolid nothing\n")
        record = self.edit(source)
        self.assertEqual(record["status"], "FAILED")
        failure = record["failure"]
        self.assertEqual(failure["code"], "SOURCE_UNREADABLE")
        self.assertFalse(failure["transient"])
        self.assertFalse(failure["restartWorker"])
        self.assertEqual([s["stage"] for s in record["stages"]], ["RENDERING_SOURCE"])
        self.assertEqual(self.host.flux.calls, [])

    def test_out_of_memory_is_transient_and_keeps_what_was_done(self):
        self.host.models["trellis"].error = OutOfMemoryError(
            "CUDA out of memory. Tried to allocate 2 GiB"
        )
        record = self.generate()
        failure = record["failure"]
        self.assertEqual(
            (failure["code"], failure["transient"]), ("OUT_OF_MEMORY", True)
        )
        self.assertFalse(failure["restartWorker"])
        self.assertIn("traceback", failure)
        self.assertEqual(record["stages"][-1]["stage"], "BUILDING_3D")
        self.assertTrue((self.dir / "g1" / "concept.png").is_file())
        self.assertNotIn("gpuOutput", record)

    def test_cuda_error_asks_for_a_new_worker_process(self):
        def broken_bake(mesh, folder, settings):
            raise RuntimeError(CUDA_FAULT)

        self.parts.bake = broken_bake
        record = self.generate()
        failure = record["failure"]
        self.assertEqual(failure["code"], "CUDA_ERROR")
        self.assertTrue(failure["transient"])
        self.assertTrue(failure["restartWorker"])
        self.assertTrue(record["restartWorker"])

    def test_no_clean_up_after_a_cuda_error_can_hide_it(self):
        # MR !151 review: with a broken context the clean-up raised too, and run_job threw
        # instead of returning the CUDA_ERROR record
        def broken_bake(mesh, folder, settings):
            raise RuntimeError(CUDA_FAULT)

        broken, after = [], []

        def release_after_a_broken_context():
            if broken:  # releases before the bake (FLUX parking, sampler) pass
                after.append(1)
                raise RuntimeError(CUDA_FAULT)

        def bake(mesh, folder, settings):
            broken.append(1)
            broken_bake(mesh, folder, settings)

        self.parts.bake = bake
        self.host.cuda.release = release_after_a_broken_context
        record = self.generate()
        self.assertEqual(record["failure"]["code"], "CUDA_ERROR")
        self.assertIn("illegal memory access", record["failure"]["message"])
        self.assertTrue(record["restartWorker"])
        self.assertNotIn("cleanupFailure", record)
        # no CUDA call after the error
        self.assertEqual(after, [])

    def test_a_failed_clean_up_after_success_keeps_the_result_and_restarts(self):
        record = self.generate()
        self.assertFalse(record["restartWorker"])
        baked = []
        real_bake = self.parts.bake

        def bake(mesh, folder, settings):
            result = real_bake(mesh, folder, settings)
            baked.append(1)
            return result

        def release_fails_after_the_bake():
            if baked:  # releases up to the bake pass, the final one fails
                raise RuntimeError(CUDA_FAULT)

        self.parts.bake = bake
        self.host.cuda.release = release_fails_after_the_bake
        record = self.generate("g2")
        self.assertEqual(record["status"], "SUCCEEDED")
        self.assertEqual(record["cleanupFailure"]["code"], "CUDA_ERROR")
        self.assertTrue(record["restartWorker"])

    def test_after_a_failed_swap_the_other_kind_still_runs(self):
        # MR !151 review: an out-of-memory swap must not leave TRELLIS marked as on the GPU
        self.assertEqual(self.generate()["status"], "SUCCEEDED")
        self.host.models["alchemy"].move_error = OutOfMemoryError("CUDA out of memory")
        record = self.edit(box_stl(self.dir / "upload.stl"))
        self.assertEqual(record["failure"]["code"], "OUT_OF_MEMORY")
        self.assertFalse(record["restartWorker"])
        self.assertIsNone(record["loadedAfter"])
        record = self.generate("g2")
        self.assertEqual(record["status"], "SUCCEEDED")
        self.assertEqual(self.host.models["trellis"].device, "cuda")
        self.assertEqual(self.host.models["alchemy"].device, "cpu")
        self.assertEqual(
            (record["loadedBefore"], record["loadedAfter"]), (None, "TRELLIS")
        )

    def test_other_errors_are_generation_failures(self):
        self.host.models["alchemy"].error = ValueError("전경이 검출되지 않았습니다.")
        failure = self.edit(box_stl(self.dir / "upload.stl"))["failure"]
        self.assertEqual(failure["code"], "GENERATION_FAILED")
        self.assertFalse(failure["transient"])
        self.assertIn("전경이 검출되지 않았습니다", failure["message"])

    def test_a_bake_that_writes_nothing_is_not_a_success(self):
        self.parts.bake = lambda mesh, folder, settings: {}
        failure = self.generate()["failure"]
        self.assertEqual(failure["code"], "GENERATION_FAILED")
        self.assertIn("baked.glb", failure["message"])

    def test_job_shape_is_checked(self):
        with self.assertRaises(ValueError):
            GpuJob("x", "PRECISE_EDIT", DRAGON, 1)
        with self.assertRaises(ValueError):
            GpuJob("x", "GENERATE", DRAGON, 1, source_path=Path("a.stl"))
        with self.assertRaises(ValueError):
            GpuJob("x", "SHAPE_EDIT", WINGS, 1)
        with self.assertRaises(ValueError):
            GpuJob("x", "GENERATE", "  ", 1)


if __name__ == "__main__":
    unittest.main()
