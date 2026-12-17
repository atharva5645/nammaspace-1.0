"""Tells the web app where the laptop is, from its webcam pictures.

  .venv/Scripts/python pipeline/locate/server.py        (or: npm run locate, in frontend/namma-space)

A page hosted away from this computer, such as the one on Render, reaches the finder through a
tunnel to this port; name that page with --page so its pictures are accepted:

  .venv/Scripts/python pipeline/locate/server.py --page https://your-site.onrender.com

The browser opens ws://127.0.0.1:8765/?scene=<id> and sends JPEG pictures. Each one is answered with
the camera pose in the viewer's world space, or with {"pose": null} while it is unknown. Pictures stay
on this computer and are not stored. Maps come from build_map.py.
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import json
import re
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import cv2
import numpy as np
from websockets.asyncio.server import ServerConnection, serve

sys.path.insert(0, str(Path(__file__).resolve().parent))
from locator import Locator, Tracker  # noqa: E402

MAPS = Path(__file__).resolve().parents[2] / "data" / "locator"
SCENE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
# Only pages served from this computer may connect; any website can try to open a local socket
PAGES = re.compile(r"https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?")
# With --phone, also the https dev server as a phone reaches it: on the home network, or through a
# tunnel under the tunnel's own name. The socket itself still only listens on this computer, so the
# dev server is what passes the phone through; a tunnel, though, puts that server on the open
# internet, so run --phone only while testing and stop it afterwards.
PHONE_PAGES = re.compile(
    r"https://("
    r"10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}"
    r"|[\w-]+\.trycloudflare\.com|[\w-]+\.ngrok-free\.app|[\w-]+\.loca\.lt|[\w-]+\.free\.pinggy\.net|[\w-]+\.run\.pinggy-free\.link|[\w-]+\.lhr\.life|[\w-]+\.serveousercontent\.com"
    r")(:\d+)?")

# How often the running count of located pictures is printed
REPORT_S = 3.0

_loaded: dict[str, tuple[float, Locator]] = {}


def open_map(scene: str) -> Locator | None:
    """The map of a scene, read again when it was rebuilt. Each caller gets its own tracking state."""
    path = MAPS / f"{scene}.npz"
    if not SCENE_ID.fullmatch(scene) or not path.is_file():
        return None
    changed = path.stat().st_mtime
    if scene not in _loaded or _loaded[scene][0] != changed:
        _loaded.clear()  # one at a time, to save memory
        _loaded[scene] = changed, Locator(path)
        print(f"loaded the map of {scene}", flush=True)
    mine = copy.copy(_loaded[scene][1])
    mine.start_over()
    return mine


def answer(tracker: Tracker, data: bytes, seen: dict) -> dict:
    picture = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE)
    pose = tracker.locate(picture, time.monotonic()) if picture is not None else None

    # A visitor who is stuck on "finding where you are" needs to know whether the pictures are
    # arriving at all and whether any of them nearly matched, so say so every few seconds.
    seen["pictures"] += 1
    if pose is not None:
        seen["found"] += 1
        seen["best"] = max(seen["best"], pose.inliers)
    now = time.monotonic()
    if now - seen["said"] >= REPORT_S:
        rate = seen["pictures"] / max(1e-6, now - seen["said"])
        where = "" if pose is None else f", last at {[round(float(v), 2) for v in pose.position]}"
        print(f"{seen['found']}/{seen['pictures']} pictures located ({rate:.0f}/s), best {seen['best']} points{where}", flush=True)
        seen.update(pictures=0, found=0, best=0, said=now)

    if pose is None:
        return {"pose": None}
    return {"pose": {
        "position": [round(float(v), 4) for v in pose.position], "forward": [round(float(v), 5) for v in pose.forward],
        "up": [round(float(v), 5) for v in pose.up], "fov": round(pose.fov, 2), "points": pose.inliers}}


async def client(socket: ServerConnection) -> None:
    scene = parse_qs(urlsplit(socket.request.path).query).get("scene", [""])[0]
    locator = await asyncio.to_thread(open_map, scene)
    await socket.send(json.dumps({"ready": locator is not None}))
    if locator is None:
        return
    tracker = Tracker(locator)
    seen = {"pictures": 0, "found": 0, "best": 0, "said": time.monotonic()}
    print(f"a visitor opened {scene}", flush=True)
    try:
        async for message in socket:
            if isinstance(message, bytes):
                await socket.send(json.dumps(await asyncio.to_thread(answer, tracker, message, seen)))
    finally:
        tracker.close()


async def main(port: int, phone: bool, hosted: list[str]) -> None:
    pages: list = [PAGES]
    if phone:
        pages.append(PHONE_PAGES)
    pages += [page.rstrip("/") for page in hosted]
    async with serve(client, "127.0.0.1", port, origins=pages, max_size=2_000_000, compression=None):
        maps = sorted(path.stem for path in MAPS.glob("*.npz"))
        print(f"Position finder ready on port {port}. Scenes with a map: {', '.join(maps) or 'none yet, see build_map.py'}", flush=True)
        await asyncio.get_running_loop().create_future()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--phone", action="store_true",
                        help="also accept the https dev server on the home network, for testing on a phone")
    parser.add_argument("--page", action="append", default=[], metavar="ORIGIN",
                        help="also accept this page, named in full, e.g. https://example.onrender.com; "
                             "for a hosted page that reaches this finder through a tunnel. Repeatable.")
    args = parser.parse_args()
    cv2.setNumThreads(4)
    try:
        asyncio.run(main(args.port, args.phone, args.page))
    except KeyboardInterrupt:
        pass
