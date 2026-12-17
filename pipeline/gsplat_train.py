"""Runs gsplat's examples/simple_trainer.py with Windows-friendly data loading.

simple_trainer.py hard-codes `num_workers=4` for its training DataLoader. On Windows every
worker is a separate process that loads its own copy of PyTorch's CUDA libraries (~1.7 GB of
committed memory each), which exhausted memory on a 16 GB laptop ("The paging file is too
small"). This wrapper caps the worker count before running the trainer unchanged.

The trainer also decodes every photo from disk on every step. The decoded photos are kept in
memory instead, up to NAMMA_IMAGE_CACHE_GB (default 4).

NAMMA_COARSE_STEPS=N trains the first N steps on half-size photos. The rough shape of a room
does not need full detail, and these steps run much faster.

Usage (all arguments after the trainer path are passed through):
    python pipeline/gsplat_train.py <gsplat>/examples/simple_trainer.py mcmc --data-dir ... [...]

Set NAMMA_GSPLAT_WORKERS to change the cap (default 0 on Windows = load in the main process,
2 elsewhere).
"""

import os
import runpy
import sys
from pathlib import Path

import imageio.v2
import torch.utils.data

default_workers = "0" if sys.platform == "win32" else "2"
MAX_WORKERS = int(os.environ.get("NAMMA_GSPLAT_WORKERS", default_workers))

COARSE_STEPS = _coarse_left = int(os.environ.get("NAMMA_COARSE_STEPS", "0"))

_OriginalDataLoader = torch.utils.data.DataLoader


class CappedDataLoader(_OriginalDataLoader):
    def __init__(self, *args, **kwargs):
        workers = min(kwargs.get("num_workers", 0), MAX_WORKERS)
        kwargs["num_workers"] = workers
        if workers == 0:
            # These options are only valid with worker processes
            kwargs.pop("persistent_workers", None)
            kwargs.pop("prefetch_factor", None)
        super().__init__(*args, **kwargs)
        self._training = bool(kwargs.get("shuffle"))

    def __iter__(self):
        if not self._training or COARSE_STEPS <= 0:
            return super().__iter__()
        return self._coarse_first(super().__iter__())

    def _coarse_first(self, batches):
        global _coarse_left
        for batch in batches:
            if _coarse_left > 0 and "mask" not in batch:
                _coarse_left -= 1
                image = batch["image"].cuda().permute(0, 3, 1, 2)
                full = image.shape[-2:]
                image = torch.nn.functional.avg_pool2d(image, 2)
                scale = torch.tensor([image.shape[-1] / full[1], image.shape[-2] / full[0]])
                batch["image"] = image.permute(0, 2, 3, 1)
                batch["K"] = batch["K"].clone()
                batch["K"][:, :2] *= scale[None, :, None]
                if "points" in batch:
                    batch["points"] = batch["points"] * scale
            yield batch


torch.utils.data.DataLoader = CappedDataLoader

_read_image = imageio.v2.imread
_images = {}
_cache_room = float(os.environ.get("NAMMA_IMAGE_CACHE_GB", "4")) * 2**30


def read_image_cached(path, *args, **kwargs):
    global _cache_room
    if args or kwargs:
        return _read_image(path, *args, **kwargs)
    image = _images.get(path)
    if image is None:
        image = _read_image(path)
        if image.nbytes <= _cache_room:
            _images[path] = image
            _cache_room -= image.nbytes
    return image


imageio.v2.imread = read_image_cached

if len(sys.argv) < 2:
    sys.exit(__doc__)

trainer = Path(sys.argv[1]).resolve()
# The trainer imports its sibling modules (datasets/, utils.py) relative to its own folder
sys.path.insert(0, str(trainer.parent))
os.chdir(trainer.parent)
sys.argv = [str(trainer), *sys.argv[2:]]
print(f"[gsplat_train] DataLoader workers capped at {MAX_WORKERS}", flush=True)
runpy.run_path(str(trainer), run_name="__main__")
