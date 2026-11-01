"""Make nl3d_cpu and the service's mesh_measurement importable when tests run from AI/nl3d_cpu."""

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
for path in (ROOT, ROOT.parent / "mesh_measurement"):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))
