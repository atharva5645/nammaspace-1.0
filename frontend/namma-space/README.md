# NammaSpace Spatial Workbench (`namma-space`)

> **Browser-based spatial workbench preview powered by React 19, TypeScript, Vite, and PlayCanvas React.**

Part of the [NammaSpace](../../README.md) spatial computing ecosystem. The current default entry is a guided project intake preview; the legacy 3DGS viewer is available from its “Open demo viewer” link or with `?view=demo`. Follow the root [`TODO.md`](../../TODO.md) for implementation status.

Projects, photos and videos are saved through the API in [`backend/api`](../../backend/api), which must be running for intake and 3D training. The demo viewer works without it. This is a development setup, not a production capture service.

The demo viewer includes an **Editor Mode** panel for in-memory whole-scene position, rotation, and uniform-scale adjustments. Those changes are not saved; direct wall/opening/object editing requires the future metric wireframe and solid-model workspaces.

---

## 🌟 Overview

`namma-space` is the client-facing interactive web application of the NammaSpace project. It renders real-time 3D Gaussian Splats (`.sog` and `.ply`) directly in the browser with high framerates, orbit camera controls, and an integrated real-time PlayCanvas Inspector.

### Features
- **Modern React 19 Architecture**: Declarative 3D entity hierarchy via `@playcanvas/react`.
- **Fast Vite Toolchain**: Instant hot-module replacement (HMR) and optimized static asset bundling.
- **Optimized Rendering**: Fragment-bound splat rendering with antialiasing tuning for smooth 60+ FPS performance on mobile and desktop devices.
- **First-Person & Rail Navigation**: Walk down retail aisles with smooth WASD/Space/C controls and runtime speed adjustment (`[` / `]`).
- **Embedded Inspector**: On-the-fly debugging of the scene graph, shaders, textures, and assets via `@playcanvas/inspector`.

---

## 🚀 Getting Started

### Prerequisites
- Node.js 22.x or later
- npm 10.x or later

### Installation & Development

```bash
# Install dependencies
npm install

# Start Vite development server
npm run dev
```

Visit [http://localhost:5173](http://localhost:5173) in your browser.

---

## 🎮 Controls & Inspector

- **Mouse / Touch**: Click and drag to orbit around the 3D Gaussian splat. Scroll to zoom.
- **Toggle Inspector**: Press <kbd>`</kbd> (backquote) to open the PlayCanvas Inspector panel. Inspect entities, draw calls, materials, and scene performance metrics.
- **Pause Simulation**: Press <kbd>F9</kbd> to freeze rendering.
- **Step Frame**: Press <kbd>F10</kbd> to advance rendering by a single frame.

> *Note: The Inspector is automatically excluded from production builds.*

---

## 📁 Loading Your Own Splats

By default, the viewer loads a sample splat asset. To render your own capture:

- **From a video:** follow the [capture guide](../../pipeline/CAPTURE_GUIDE.md). The finished scene appears in the viewer without code changes, at `?view=demo&scene=<name>`.
- **From the website:** open a saved project, add a video and choose **Make 3D scene**.
- **From a `.ply` or `.sog` you already have:** put it in `public/scenes/<name>/` and add an entry to [`src/config/sceneConfig.ts`](src/config/sceneConfig.ts).

---

## 💻 AR Navigation on a Laptop

Carry the laptop through the real space and ask where you want to go. The camera works out where you are from what it sees, so there is nothing to set up: no start point to pick, no landmark to aim at, and no phone involved.

1. Run `npm run locate` and leave it open. It compares the camera picture with the 3D scene, on this computer only.
2. Run `npm run dev` and open `http://localhost:5173/?view=ar&scene=auditorium`, or choose **AR navigation** in the viewer.
3. Press **Start the camera**. Keep the screen upright, with walls, doors or seats in the camera's view.
4. Ask for a place by voice or by typing. Arrows lead the way and the answer is read aloud.

### Asking for a place

Questions about getting around are answered from the map on this computer, with no network call:

| You ask | What happens |
| :--- | :--- |
| “Take me to the stage” | Routes there and shows the arrows |
| “Where is the nearest exit?” | Picks the exit you reach soonest from where you stand |
| “How far is the control room?” | Answers the walking distance and which side it is on |
| “I need a fire extinguisher” | Finds the kind of place, without its name |
| “What’s around me?” | Names the three closest places and their distances |

Speech recognition is the browser's own, so Chrome or Edge is needed; Firefox has none and the typed box is used instead. Answers are spoken through the browser, and 🔊 turns that off.

**Optional model fallback.** Anything the map cannot parse is answered by Gemini, but only when a key is set. Create `frontend/namma-space/.env.local` with `VITE_GEMINI_API_KEY=<your key>` (and optionally `VITE_GEMINI_MODEL`). Without a key the demo is fully working and nothing you ask leaves the computer; with one, the question and the list of place names are sent to Google. Camera pictures are never sent either way — they stay with the position finder.

### Cameras and maps

By default the built-in webcam looks back at you, and you see the 3D scene ahead of you with arrows. Add `&facing=ahead` to the address for a webcam pointing the way you walk, which shows its live picture with arrows on it instead.

Each scene needs a position map. Build it once after publishing, from the repository root: `.venv/Scripts/python pipeline/locate/build_map.py --scene <id>`. It takes about 4 minutes and needs the training environment. The auditorium already has one.

The position is lost while the camera only sees a blank wall, the ceiling or the floor, and comes back when the room is in view again.

---

## 📱 AR Navigation on a Phone

Not part of this demo. AR navigation now finds the visitor from the camera picture alone, which needs the position finder running on the same computer, so it is a laptop walkthrough. A phone cannot reach that server, and the earlier phone flow asked the visitor to stand at a named place and aim at a landmark, which is exactly the setup step this version does away with.

The phone tracking code it used — WebXR, gyroscope and step counting — is still in [`src/ar`](src/ar) (`ArSession.start`, `align`, `sensorTracking.ts`) and still covered by tests, so the flow can be brought back if a phone build is wanted. Nothing in the interface reaches it today.

A scene supports AR when it has a `walkableMap` and at least two `verified` places with a `viewerPosition`. Arrows are not hidden behind walls or furniture.

---

## 🛠️ Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Starts Vite dev server with Hot Module Replacement and Inspector |
| `npm run locate` | Starts the position finder for AR navigation on a laptop |
| `npm run dev:phone` | Serves the app over https to phones on the same Wi-Fi (port 5174) |
| `npm run build` | Builds optimized production bundle into `dist/` |
| `npm run start` | Previews the production build locally |
| `npm run typecheck` | Executes TypeScript type validation (`tsc --noEmit`) |
| `npm test` | Runs the unit tests |
| `npm run lint` | Runs ESLint |
| `npm run lint:fix` | Runs ESLint and automatically applies fixes |
| `npm run fmt` | Checks code formatting with Prettier |
| `npm run fmt:fix` | Formats code with Prettier |

---

## 🔗 Related Components

- [NammaSpace Root Documentation](../../README.md)
- [Capture & Training Pipeline (`pipeline`)](../../pipeline)
- [Splat Transformation & Compression CLI (`tool-splat-transform`)](../../pipeline/tools/tool-splat-transform)
