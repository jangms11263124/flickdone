"""RENDERING_SOURCE: draw the edit source the way FLUX expects it (Blender Cycles on mid-gray)."""

import json
from pathlib import Path
import subprocess

BLENDER_SCRIPT = Path(__file__).with_name("blender_render.py")
RENDER_TIMEOUT_SECONDS = 600


class BlenderRenderer:
    def __init__(self, blender, env=None):
        self.blender, self.env = Path(blender), env

    def __call__(self, glb, out_png, view, size, samples, log_path):
        from PIL import Image

        out_png = Path(out_png)
        folder = out_png.parent / "source_view"
        with open(log_path, "w", encoding="utf-8") as log:
            subprocess.run(
                [
                    str(self.blender),
                    "-b",
                    "--factory-startup",
                    "-P",
                    str(BLENDER_SCRIPT),
                    "--",
                ]
                + [
                    "--glb",
                    str(glb),
                    "--out",
                    str(folder),
                    "--views",
                    json.dumps([list(view)]),
                ]
                + ["--size", str(size), "--samples", str(samples)],
                stdout=log,
                stderr=subprocess.STDOUT,
                env=self.env,
                timeout=RENDER_TIMEOUT_SECONDS,
                check=True,
            )
        rendered = Image.open(folder / "view_00.png").convert("RGBA")
        gray = Image.new("RGBA", rendered.size, (128, 128, 128, 255))
        Image.alpha_composite(gray, rendered).convert("RGB").save(out_png)
        return out_png
