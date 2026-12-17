"""Save the camera poses of a training dataset in the trained splat's coordinates.

gsplat moves, rotates and scales the scene while training, so COLMAP's own poses do not
line up with the splat. Run this with the Python that has gsplat's dependencies.

  python pipeline/tools/dump_cameras.py <colmap dataset> cameras.json
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from carve_splat import _parser  # noqa: E402

if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    poses = _parser(Path(sys.argv[1]), True).camtoworlds
    Path(sys.argv[2]).write_text(json.dumps([p[:4, :4].tolist() for p in poses]))
    print(f"saved {len(poses)} camera poses")
