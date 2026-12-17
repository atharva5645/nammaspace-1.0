/**
 * ExplorePage.js — Dedicated Spatial Digital Twin Explorer
 *
 * Implements:
 * 1. Real 3D interactive room navigation with Three.js WebGL 2.0
 * 2. Visible on-screen instructions for first-person walk and orbit showcase
 * 3. Quick-access Reset View control
 * 4. Atmospheric lighting presets (Daylight, Sunset, Midnight)
 * 5. PBR textures vs. Wireframe spatial mesh inspection
 * 6. Live telemetry HUD (coordinates, camera mode, dimensions)
 */

import { createSpaceViewer, SPACES_CATALOG } from "../viewer.js";
import { router } from "../router.js";
import { createPlayroomScanView } from "../components/PlayroomInteractiveScan.js";

const RENDER_DEMO_BASE = "https://nammaspace-1-0.onrender.com/?view=demo&scene=";

export function createExplorePage() {
  const container = document.createElement("div");
  container.className = "page-explore";

  let initialSpace = "auditorium";
  try {
    const qSpace = new URLSearchParams(window.location.search).get("space");
    const saved = qSpace || sessionStorage.getItem("ns_explore_space");
    if (saved && SPACES_CATALOG[saved]) initialSpace = saved;
  } catch {
    // ignore
  }
  const initCfg = SPACES_CATALOG[initialSpace] || SPACES_CATALOG.auditorium;
  const startInPlayroomScan = initialSpace === "playroom";
  if (startInPlayroomScan) container.classList.add("page-explore--playroom");

  container.innerHTML = `
    <div class="explore-layout">
      <!-- Top Explorer Bar -->
      <div class="explore-top-bar">
        <div class="explore-title-block">
          <button type="button" id="expBackBtn" class="explore-tool-btn" title="Back to Capture Intake">
            ← <span>Back to capture</span>
          </button>
          <span class="explore-live-dot"></span>
          <div>
            <h1 class="explore-title" id="expExplorerTitle">${startInPlayroomScan ? "Playroom · Interactive 3DGS Studio" : "NammaSpace · 3D Demo Viewer"}</h1>
            <p class="explore-subtitle" id="expSpaceSubtitle">${initCfg.label} · ${initCfg.subtitle}</p>
          </div>
        </div>

        <div class="explore-toolbar">
          <div class="fov-selector-group">
            <span class="fov-label">Space:</span>
            <select id="expSpaceSelect" class="fov-select" title="Select 3D Indoor Space">
              <option value="auditorium" ${initialSpace === "auditorium" ? "selected" : ""}>Auditorium Hall</option>
              <option value="playroom" ${initialSpace === "playroom" ? "selected" : ""}>Playroom</option>
              <option value="mall" ${initialSpace === "mall" ? "selected" : ""}>Mall</option>
            </select>
          </div>
          <button id="expLive3dgsBtn" class="explore-tool-btn ${startInPlayroomScan ? "btn-active-mode" : ""}" title="Switch between Three.js Twin and Interactive 3DGS Scan">
            ✦ <span>${startInPlayroomScan ? "Switch to 3D Twin" : "Live 3DGS Scan"}</span>
          </button>
          <button id="expSafePathBtn" class="explore-tool-btn btn-active-mode" style="display:${startInPlayroomScan ? "inline-flex" : "none"};" title="Toggle Obstacle-Free Safe Play Route">
            ↱ <span>Safe A* Path</span>
          </button>
          <button id="expModeToggleBtn" class="explore-tool-btn btn-highlight" title="Engage First-Person Walk Mode">
            🕹 <span>Engage Walk Mode</span>
          </button>
          <button id="expResetBtn" class="explore-tool-btn" title="Reset Camera to default viewpoint">
            ↺ <span>Reset View</span>
          </button>
          <button id="expLightBtn" class="explore-tool-btn" title="Cycle Atmosphere Mood (Daylight, Sunset, Midnight)">
            ☀️ <span>${startInPlayroomScan ? "Sunlit Playroom" : "Obsidian Studio"}</span>
          </button>
          <button id="expWireframeBtn" class="explore-tool-btn" title="Toggle between PBR Textures and Wireframe Spatial Mesh">
            📐 <span>Wireframe Mesh</span>
          </button>
          <button id="expTourBtn" class="explore-tool-btn" title="Start Automated 360° Cinematic Camera Tour">
            🎥 <span>Cinematic Tour</span>
          </button>
          <div class="fov-selector-group">
            <span class="fov-label">Lens:</span>
            <select id="expFovSelect" class="fov-select" title="Camera Field of View">
              <option value="65">65° (Human Eye)</option>
              <option value="50">50° (Cinematic 50mm)</option>
              <option value="85">85° (Ultra-Wide 18mm)</option>
            </select>
          </div>
          <button id="expFsBtn" class="explore-tool-btn" title="Toggle Fullscreen Viewport">
            ⛶ <span>Fullscreen</span>
          </button>
        </div>
      </div>

      <!-- Main 3D Canvas Viewport -->
      <div class="explore-canvas-container" id="exploreViewportShell">
        <div id="explore3DContainer" style="width:100%;height:100%;position:relative;display:${startInPlayroomScan ? "none" : "block"};"></div>
        <div id="exploreLiveFrameWrap" class="ns-render-frame-wrap" style="display:${startInPlayroomScan ? "flex" : "none"}; position: absolute; inset: 0; z-index: 15;">
          <div class="ns-render-frame-bar">
            <span class="ns-mono-tag" id="expRenderLabel">${startInPlayroomScan ? "INTERACTIVE 3DGS · PLAYROOM WALKTHROUGH" : `LIVE 3DGS · ${initCfg.label.toUpperCase()}`}</span>
            <a id="expRenderExternal" href="${RENDER_DEMO_BASE}${initCfg.renderScene}" target="_blank" rel="noopener noreferrer" class="ns-eco-ext-link" style="display:${startInPlayroomScan ? "none" : "inline-flex"};">Open Full Tab ↗</a>
          </div>
          <iframe id="expRenderIframe" title="NammaSpace Live 3DGS Viewer" class="ns-render-iframe" loading="lazy" allow="fullscreen" style="display:${startInPlayroomScan ? "none" : "block"};"></iframe>
          <div id="expPlayroomScanHost" class="ns-explore-pr-scan-host" style="display:${startInPlayroomScan ? "block" : "none"}; width:100%; height:100%;"></div>
        </div>
        <!-- Live Telemetry Floating HUD -->
        <div class="explore-telemetry-hud" id="telemetryHud" style="display:${startInPlayroomScan ? "none" : "block"};">
          <div class="telemetry-header">SPATIAL TELEMETRY</div>
          <div class="telemetry-row">
            <span class="t-label">Coordinates:</span>
            <span class="t-val" id="telemetryCoords">X: ${initCfg.defaultCamera.pos[0].toFixed(1)}m | Y: ${initCfg.defaultCamera.pos[1].toFixed(1)}m | Z: ${initCfg.defaultCamera.pos[2].toFixed(1)}m</span>
          </div>
          <div class="telemetry-row">
            <span class="t-label">Active Mode:</span>
            <span class="t-val" id="telemetryMode">Orbit Showcase</span>
          </div>
          <div class="telemetry-row">
            <span class="t-label">Lighting Preset:</span>
            <span class="t-val" id="telemetryMood">${startInPlayroomScan ? "Sunlit Playroom" : "Obsidian Studio"}</span>
          </div>
          <div class="telemetry-row">
            <span class="t-label">Interactive Pins:</span>
            <span class="t-val highlight">5 Hotspots Active</span>
          </div>
        </div>
      </div>

      <!-- Bottom Floating Status & Navigation Bar -->
      <div class="explore-bottom-bar">
        <div class="explore-instructions">
          <div class="ins-key-group">
            <span class="ins-badge">W</span>
            <span class="ins-badge">A</span>
            <span class="ins-badge">S</span>
            <span class="ins-badge">D</span>
            <span class="ins-label">Walk / Strafe</span>
          </div>
          <div class="ins-sep"></div>
          <div class="ins-key-group">
            <span class="ins-badge">Mouse</span>
            <span class="ins-label">Look in First-Person</span>
          </div>
          <div class="ins-sep"></div>
          <div class="ins-key-group">
            <span class="ins-badge">Click Pin</span>
            <span class="ins-label">Inspect 3D Metadata</span>
          </div>
          <div class="ins-sep"></div>
          <div class="ins-key-group">
            <span class="ins-badge">ESC</span>
            <span class="ins-label">Release Mouse</span>
          </div>
        </div>

        <div class="explore-meta-badges">
          <span class="meta-pill" id="expFootprintPill">${initCfg.dimensions}</span>
          <span class="meta-pill">${startInPlayroomScan ? "Mode: 3DGS + Safe A*" : "Shader: ACES Filmic"}</span>
          <button id="expResetBottomBtn" class="btn-ghost btn-sm" title="Reset View">
            ↺ Reset View
          </button>
          <button id="expStartFpsBtn" class="btn-primary btn-sm">
            Engage Walk Mode ↗
          </button>
        </div>
      </div>
    </div>
  `;

  let viewerInstance = null;
  let playroomScanInstance = null;
  let isLiveMode = startInPlayroomScan;
  let currentSpaceId = initialSpace;
  const canvasContainer = container.querySelector("#explore3DContainer");
  const liveWrap = container.querySelector("#exploreLiveFrameWrap");
  const renderIframe = container.querySelector("#expRenderIframe");
  const playroomScanHost = container.querySelector("#expPlayroomScanHost");
  const renderLabel = container.querySelector("#expRenderLabel");
  const renderExt = container.querySelector("#expRenderExternal");
  const explorerTitleEl = container.querySelector("#expExplorerTitle");
  const spaceSelect = container.querySelector("#expSpaceSelect");
  const subtitleEl = container.querySelector("#expSpaceSubtitle");
  const footprintPill = container.querySelector("#expFootprintPill");
  const liveBtn = container.querySelector("#expLive3dgsBtn");
  const safePathBtn = container.querySelector("#expSafePathBtn");
  const telemetryHud = container.querySelector("#telemetryHud");
  const coordsEl = container.querySelector("#telemetryCoords");
  const modeEl = container.querySelector("#telemetryMode");
  const moodEl = container.querySelector("#telemetryMood");
  const modeToggleBtn = container.querySelector("#expModeToggleBtn");

  function exitPlayroomScanMode(hotspotId = null) {
    isLiveMode = false;
    if (playroomScanInstance) {
      playroomScanInstance.destroy();
      playroomScanInstance = null;
    }
    if (playroomScanHost) playroomScanHost.style.display = "none";
    if (liveWrap) liveWrap.style.display = "none";
    if (canvasContainer) canvasContainer.style.display = "block";
    if (telemetryHud) telemetryHud.style.display = "block";
    if (liveBtn) {
      liveBtn.classList.remove("btn-active-mode");
      liveBtn.querySelector("span").textContent = currentSpaceId === "playroom" ? "Interactive 3DGS" : "Live 3DGS Scan";
    }
    if (hotspotId && viewerInstance?.focusHotspot) {
      viewerInstance.focusHotspot(hotspotId);
    }
  }

  function syncExploreSpace(id) {
    const cfg = SPACES_CATALOG[id] || SPACES_CATALOG.auditorium;
    const spaceChanged = currentSpaceId !== cfg.id;
    currentSpaceId = cfg.id;
    const isPlayroom = currentSpaceId === "playroom";
    try {
      sessionStorage.setItem("ns_explore_space", currentSpaceId);
    } catch {
      // ignore
    }

    container.classList.toggle("page-explore--playroom", isPlayroom);
    if (explorerTitleEl) {
      explorerTitleEl.textContent = isPlayroom ? "Playroom · Interactive 3DGS Studio" : "NammaSpace · 3D Demo Viewer";
    }
    if (subtitleEl) subtitleEl.textContent = `${cfg.label} · ${cfg.subtitle}`;
    if (footprintPill) footprintPill.textContent = cfg.dimensions;
    if (safePathBtn) safePathBtn.style.display = isPlayroom ? "inline-flex" : "none";

    // Automatically open Playroom in Interactive 3DGS mode rather than Auditorium dark viewer
    if (isPlayroom && spaceChanged) {
      isLiveMode = true;
    } else if (!isPlayroom && spaceChanged) {
      exitPlayroomScanMode(null);
    }

    const demoUrl = `${RENDER_DEMO_BASE}${cfg.renderScene}`;
    if (renderLabel) renderLabel.textContent = isPlayroom ? "INTERACTIVE 3DGS · PLAYROOM WALKTHROUGH" : `LIVE 3DGS · ${cfg.label.toUpperCase()}`;
    if (renderExt) {
      renderExt.href = demoUrl;
      renderExt.style.display = isPlayroom ? "none" : "inline-flex";
    }

    if (liveBtn) {
      liveBtn.classList.toggle("btn-active-mode", isLiveMode);
      liveBtn.querySelector("span").textContent = isLiveMode
        ? (isPlayroom ? "Switch to 3D Twin" : "Three.js Twin")
        : (isPlayroom ? "Interactive 3DGS" : "Live 3DGS Scan");
    }

    if (isLiveMode) {
      if (canvasContainer) canvasContainer.style.display = "none";
      if (liveWrap) liveWrap.style.display = "flex";
      if (telemetryHud) telemetryHud.style.display = isPlayroom ? "none" : "block";
      if (isPlayroom) {
        if (renderIframe) renderIframe.style.display = "none";
        if (playroomScanHost) {
          playroomScanHost.style.display = "block";
          if (!playroomScanInstance) {
            playroomScanInstance = createPlayroomScanView(playroomScanHost, {
              compact: false,
              onSwitchToTwin: (hid) => exitPlayroomScanMode(hid),
              onToggleSafePath: () => {
                viewerInstance?.setSafetyPathVisible?.(true);
                exitPlayroomScanMode(null);
              },
              onClose: () => exitPlayroomScanMode(null)
            });
          }
        }
      } else {
        if (playroomScanInstance) {
          playroomScanInstance.destroy();
          playroomScanInstance = null;
        }
        if (playroomScanHost) playroomScanHost.style.display = "none";
        if (renderIframe) {
          renderIframe.style.display = "block";
          if (renderIframe.src !== demoUrl) renderIframe.src = demoUrl;
        }
      }
    } else if (telemetryHud) {
      telemetryHud.style.display = "block";
    }
  }

  if (canvasContainer) {
    viewerInstance = createSpaceViewer(canvasContainer, {
      spaceType: currentSpaceId,
      autoStartOrbit: true,
      showHotspots: true,
      onSpaceChange: syncExploreSpace,
      onTelemetryUpdate: (data) => {
        if (coordsEl) coordsEl.textContent = `X: ${data.x}m | Y: ${data.y}m | Z: ${data.z}m`;
        if (modeEl) modeEl.textContent = data.mode;
        if (modeToggleBtn) {
          const isWalk = data.mode.includes("First-Person");
          modeToggleBtn.querySelector("span").textContent = isWalk ? "Orbit Showcase" : "Engage Walk Mode";
          modeToggleBtn.classList.toggle("btn-active-mode", isWalk);
        }
      }
    });
  }

  container.querySelector("#expBackBtn")?.addEventListener("click", () => {
    router.navigate("/");
  });

  if (spaceSelect && viewerInstance) {
    spaceSelect.addEventListener("change", () => {
      viewerInstance.setSpaceType(spaceSelect.value);
    });
  }

  if (liveBtn) {
    liveBtn.addEventListener("click", () => {
      if (isLiveMode) {
        exitPlayroomScanMode(null);
        return;
      }
      isLiveMode = true;
      if (canvasContainer) canvasContainer.style.display = "none";
      if (liveWrap) liveWrap.style.display = "flex";
      liveBtn.classList.add("btn-active-mode");
      liveBtn.querySelector("span").textContent = "Three.js Twin";
      syncExploreSpace(currentSpaceId);
    });
  }

  if (safePathBtn && viewerInstance) {
    safePathBtn.addEventListener("click", () => {
      if (isLiveMode) exitPlayroomScanMode(null);
      const visible = viewerInstance.toggleSafetyPath?.();
      safePathBtn.classList.toggle("btn-active-mode", Boolean(visible));
    });
  }

  // Toolbar Actions
  if (modeToggleBtn && viewerInstance) {
    modeToggleBtn.addEventListener("click", () => {
      if (viewerInstance.getIsExploring()) {
        viewerInstance.resetCamera();
      } else {
        viewerInstance.enterExplore();
      }
    });
  }

  const tourBtn = container.querySelector("#expTourBtn");
  if (tourBtn && viewerInstance) {
    tourBtn.addEventListener("click", () => {
      const isTour = viewerInstance.toggleCinematicTour();
      tourBtn.querySelector("span").textContent = isTour ? "Stop Tour" : "Cinematic Tour";
      tourBtn.classList.toggle("btn-active-mode", isTour);
    });
  }

  const wireframeBtn = container.querySelector("#expWireframeBtn");
  if (wireframeBtn && viewerInstance) {
    wireframeBtn.addEventListener("click", () => {
      const isWire = viewerInstance.toggleWireframeMode();
      wireframeBtn.querySelector("span").textContent = isWire ? "PBR Textures" : "Wireframe Mesh";
      wireframeBtn.classList.toggle("btn-active-mode", isWire);
    });
  }

  const lightBtn = container.querySelector("#expLightBtn");
  if (lightBtn && viewerInstance) {
    lightBtn.addEventListener("click", () => {
      const preset = viewerInstance.cycleLightingPreset();
      const dayLabel = currentSpaceId === "playroom" ? "Sunlit Playroom" : "Obsidian Studio";
      const label = preset === "day" ? dayLabel : (preset === "sunset" ? "Ember Glow" : "Violet Night");
      lightBtn.querySelector("span").textContent = label;
      if (moodEl) moodEl.textContent = label;
    });
  }

  const fovSelect = container.querySelector("#expFovSelect");
  if (fovSelect && viewerInstance) {
    fovSelect.addEventListener("change", () => {
      viewerInstance.setCameraFov(parseFloat(fovSelect.value));
    });
  }

  const resetBtn = container.querySelector("#expResetBtn");
  if (resetBtn && viewerInstance) {
    resetBtn.addEventListener("click", () => {
      viewerInstance.resetCamera();
    });
  }

  const resetBottomBtn = container.querySelector("#expResetBottomBtn");
  if (resetBottomBtn && viewerInstance) {
    resetBottomBtn.addEventListener("click", () => {
      viewerInstance.resetCamera();
    });
  }

  const fsBtn = container.querySelector("#expFsBtn");
  if (fsBtn && viewerInstance) {
    fsBtn.addEventListener("click", () => {
      viewerInstance.toggleFullscreen();
    });
  }

  const startFpsBtn = container.querySelector("#expStartFpsBtn");
  if (startFpsBtn && viewerInstance) {
    startFpsBtn.addEventListener("click", () => {
      viewerInstance.enterExplore();
    });
  }

  return {
    element: container,
    destroy() {
      if (playroomScanInstance) {
        playroomScanInstance.destroy();
        playroomScanInstance = null;
      }
      if (viewerInstance) {
        viewerInstance.destroy();
        viewerInstance = null;
      }
    }
  };
}