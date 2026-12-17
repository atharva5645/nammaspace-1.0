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

Carry the laptop through the real space, and it leads you to the place you pick. Its camera picture shows where you are, so there is no start point to set and no phone involved.

1. Run `npm run locate` and leave it open. It compares the camera picture with the 3D scene, on this computer only.
2. Run `npm run dev` and open `http://localhost:5173/?view=ar&scene=<id>`, or choose **AR navigation** in the viewer.
3. Pick a place, say where the camera points, and start. Keep the screen upright, with walls, doors or seats in the camera's view.

| Camera points | What you see |
| :--- | :--- |
| At you (built-in webcam) | The 3D scene ahead of you, moving as you walk, with arrows |
| Where you walk (USB webcam) | The live camera picture, with arrows on it |

Each scene needs a position map. Build it once after publishing, from the repository root: `.venv/Scripts/python pipeline/locate/build_map.py --scene <id>`. It takes about 4 minutes and needs the training environment.

The position is lost while the camera only sees a blank wall, the ceiling or the floor, and comes back when the room is in view again.

---

## 📱 AR Navigation on a Phone

On a phone in the real space: pick a destination, and arrows on the live camera picture lead there, with turn instructions that update while walking. Open a scene in the viewer and choose **AR navigation**, or go to `?view=ar&scene=<id>`.

1. Run `npm run dev:phone` and open the `https` **Network** address it prints, on a computer on the same Wi-Fi as the phone. The certificate is self-signed, so accept the browser warning on both devices.
2. Open a scene, choose **AR navigation**, open **Use a phone instead** and scan the QR code. `&at=<place id>` in the link sets the start point, so a printed code works as a start sign.
3. Stand at the start place, point the circle at the named landmark and tap **Set position**. This ties the phone to the 3D scene. Tap **Fix position** at any listed place to correct it later.

| Phone | Tracking |
| :--- | :--- |
| Android, Chrome, ARCore | WebXR: real position and floor tracking |
| iPhone, other Android phones | Camera, gyroscope and counted steps. The position is an estimate, kept close to the route |

A scene supports AR when it has a `walkableMap` and at least two `verified` places with a `viewerPosition`. Arrows are not hidden behind walls or furniture. The code is in [`src/ar`](src/ar).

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
