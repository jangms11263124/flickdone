"""Render one GLB from several views with Blender Cycles. Runs inside Blender, not in the worker's
Python (RENDERING_SOURCE; copied from experiment bundle 26, only reformatted):

    blender -b --factory-startup -P blender_render.py -- --glb in.glb --out dir --views '[[45,25]]' --size 512

Replaces the nvdiffrast preview renderer. Views are [azimuth, elevation] in degrees around the
object center; azimuth 0 looks at the glTF front (+Z, Blender -Y), 90 at the right side.
Writes view_00.png ... with a transparent background and render.json with timing.
"""

import argparse
import json
import math
from pathlib import Path
import sys
import time

import bpy
from mathutils import Vector


def arguments():
    parser = argparse.ArgumentParser()
    parser.add_argument("--glb", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--views", required=True)
    parser.add_argument("--size", type=int, default=512)
    parser.add_argument("--samples", type=int, default=32)
    parser.add_argument("--fov", type=float, default=40.0)
    return parser.parse_args(sys.argv[sys.argv.index("--") + 1 :])


def use_gpu(scene):
    """CUDA if Blender sees the GPU, otherwise CPU. Returns the device actually used."""
    try:
        preferences = bpy.context.preferences.addons["cycles"].preferences
        preferences.compute_device_type = "CUDA"
        preferences.get_devices()
        devices = [d for d in preferences.devices if d.type == "CUDA"]
        for device in preferences.devices:
            device.use = device.type == "CUDA"
        if devices:
            scene.cycles.device = "GPU"
            return "GPU:" + devices[0].name
    except Exception as error:
        print("CUDA 장치 설정 실패, CPU 사용:", error, flush=True)
    scene.cycles.device = "CPU"
    return "CPU"


def main():
    args = arguments()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    started = time.perf_counter()
    bpy.ops.import_scene.gltf(filepath=args.glb)
    meshes = [o for o in scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("GLB에 메시가 없습니다: " + args.glb)
    corners = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
    low = Vector(
        (
            min(c.x for c in corners),
            min(c.y for c in corners),
            min(c.z for c in corners),
        )
    )
    high = Vector(
        (
            max(c.x for c in corners),
            max(c.y for c in corners),
            max(c.z for c in corners),
        )
    )
    center, radius = (low + high) / 2, (high - low).length / 2
    import_seconds = time.perf_counter() - started

    scene.render.engine = "CYCLES"
    device = use_gpu(scene)
    scene.cycles.samples = args.samples
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = args.size
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("uniform")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.8, 0.8, 0.8, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 1.0
    scene.world = world
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 2.0
    sun.rotation_euler = (math.radians(45), 0, math.radians(30))
    scene.collection.objects.link(sun)

    camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    camera.data.angle = math.radians(args.fov)
    scene.collection.objects.link(camera)
    scene.camera = camera
    distance = radius / math.sin(math.radians(args.fov) / 2) * 1.05
    timings = []
    for index, (azimuth, elevation) in enumerate(json.loads(args.views)):
        a, e = math.radians(azimuth), math.radians(elevation)
        camera.location = (
            center
            + Vector(
                (math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))
            )
            * distance
        )
        camera.rotation_euler = (
            (center - camera.location).to_track_quat("-Z", "Y").to_euler()
        )
        scene.render.filepath = str(out / f"view_{index:02d}.png")
        clock = time.perf_counter()
        bpy.ops.render.render(write_still=True)
        timings.append(round(time.perf_counter() - clock, 2))
    (out / "render.json").write_text(
        json.dumps(
            {
                "glb": args.glb,
                "views": json.loads(args.views),
                "size": args.size,
                "samples": args.samples,
                "device": device,
                "import_seconds": round(import_seconds, 2),
                "view_seconds": timings,
                "blender": bpy.app.version_string,
            },
            indent=2,
        ),
        encoding="utf-8",
    )


main()
