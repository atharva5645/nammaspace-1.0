# Running the AR walkthrough from the hosted site

The site on Render is a static build. The AR module needs one more thing, which cannot be static:
the **position finder** (`pipeline/locate/server.py`), a Python process that turns each camera frame
into a position by matching it against a map of the space.

That process cannot live on Render. Loading the `auditorium` map takes **774 MB** of memory, so the
512 MB instances are out, and the matching wants a real CPU. Instead it runs on a computer in the
building, and the hosted page reaches it through a tunnel.

```
phone ──https──> Render (static page)
  └────wss──> tunnel ──> 127.0.0.1:8765 position finder ──> data/locator/<scene>.npz
```

Camera frames never touch Render. They go to the finder and are not stored.

## One-time setup

1. **Claim a stable tunnel address.** Any provider works; the address only has to stay the same.
   With ngrok, a free account includes one permanent domain — claim it under *Domains*, e.g.
   `auditorium.ngrok-free.app`. A Cloudflare named tunnel works too if you own a domain. Avoid the
   throwaway URLs (`*.trycloudflare.com` with no account): they change every run, and the address is
   baked into the build.

2. **Tell the site where the finder is.** In the Render dashboard, on the static site, add an
   environment variable and redeploy:

   ```
   VITE_LOCATE_URL = wss://auditorium.ngrok-free.app
   ```

   This is read at build time on purpose. A page that took this address from its own link could be
   handed a link that sends a visitor's camera pictures to someone else's server.

## Starting it, each session

On the computer in the building, two processes:

```sh
# 1. the finder, told which hosted page may reach it
.venv/Scripts/python pipeline/locate/server.py --page https://nammaspace-1-0.onrender.com

# 2. the tunnel, pointed at the finder's port
ngrok http 8765 --domain auditorium.ngrok-free.app
```

The finder listens on `127.0.0.1` only, so the tunnel is the single way in, and `--page` is the gate:
a page served from anywhere else is refused with a 403 before any frame is read.

Then open on a phone, anywhere:

```
https://nammaspace-1-0.onrender.com/?view=ar&scene=auditorium
```

## What this does not do

The finder runs on a computer you control, so **AR works only while that computer and the tunnel are
up**. The page itself stays up on Render regardless; with the finder down, the AR screen explains
that it is unreachable and the rest of the site is unaffected.

Making AR work with nothing switched on in the building means hosting the finder on a ~2 GB paid
instance and uploading the `.npz` map, which is gitignored today. That is a different deployment.

## When it does not work

| What the phone shows | Where to look |
| --- | --- |
| "The position finder … is not reachable" | the finder or the tunnel is down, or `VITE_LOCATE_URL` does not match the tunnel address |
| Nothing found, camera running | the scene has no map: `data/locator/<scene>.npz` is missing — build it with `pipeline/locate/build_map.py` |
| Tunnel connects, finder refuses | the page's address is not the one passed to `--page`, exactly, including `https://` |
