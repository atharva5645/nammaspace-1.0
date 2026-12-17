/**
 * viewer.js — Next-Gen Three.js 3D Space Viewer Engine
 * Features:
 * - High-fidelity procedural room architecture with PBR materials and realistic lighting
 * - Interactive 3D Spatial Hotspots with inspection tooltips
 * - 3 Dynamic Lighting Presets: Daylight, Golden Sunset, Cyber Midnight
 * - Rendering Mode Switcher: Photorealistic PBR vs Wireframe Spatial Mesh
 * - Cinematic Camera Fly-Through / Showcase Tour
 * - WASD & Arrow Key FPS Walkthrough + Pointer Lock Mouse Look
 * - Drag/Scroll Orbit Showcase
 * - Real-Time Spatial Telemetry (Coordinates, FOV, Mesh statistics)
 * - Fullscreen HUD with ESC and on-screen controls
 */

import * as THREE from "three";
import { PointerLockControls } from "three/addons/controls/PointerLockControls.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export const SPACES_CATALOG = {
  auditorium: {
    id: "auditorium",
    label: "Auditorium Hall",
    shortLabel: "Auditorium",
    renderScene: "sac-auditorium",
    dimensions: "14m × 16m · 6.5m Ceiling",
    subtitle: "Tiered seating, raised proscenium stage & 5 spatial anchors.",
    bounds: { x: 6.2, z: 7.2 },
    defaultCamera: { pos: [4.8, 4.2, 6.2], target: [0, 1.4, -1.8] },
    presets: [
      { id: "overview", label: "Overview", pos: [4.8, 4.2, 6.2], target: [0, 1.4, -1.8] },
      { id: "stage", label: "Stage", pos: [0.2, 2.2, -0.5], target: [0, 1.4, -4.5] },
      { id: "seating", label: "Seating", pos: [-4.4, 3.2, 3.8], target: [0, 1.4, 1.2] },
      { id: "aisle", label: "Back Aisle", pos: [2.8, 3.0, 6.4], target: [0, 1.2, -2.2] }
    ],
    hotspots: [
      {
        id: "stage",
        position: [0, 1.65, -4.4],
        title: "Main Stage & Podium",
        desc: "Raised wooden proscenium stage (9.6m × 3.8m) with presenter lectern and glowing acoustic backdrop."
      },
      {
        id: "risers",
        position: [-2.4, 1.0, -2.1],
        title: "Stage Steps & Front Zone",
        desc: "Stepped stage access linking the ground concourse floor to the elevated speaker deck."
      },
      {
        id: "seating",
        position: [0, 1.95, 2.0],
        title: "Tiered Amphitheater Seating",
        desc: "Four stepped seating risers ascending toward the rear gallery with center aisle clearance."
      },
      {
        id: "aisle",
        position: [2.4, 2.55, 5.2],
        title: "Back Aisle Overview",
        desc: "Primary upper entrance corridor overlooking the auditorium rows and front stage."
      },
      {
        id: "av",
        position: [4.4, 2.7, -3.5],
        title: "AV Line-Array Rig",
        desc: "Suspended acoustic speaker column and directional stage illumination fixture."
      }
    ]
  },
  playroom: {
    id: "playroom",
    label: "Playroom",
    shortLabel: "Playroom",
    renderScene: "playroom",
    dimensions: "8m × 8m · 4 Play Zones",
    subtitle: "Kids activity table, ABC foam mat, reading beanbag corner, standing desk & rainbow rug.",
    bounds: { x: 3.5, z: 3.5 },
    defaultCamera: { pos: [3.2, 2.75, 4.4], target: [-0.2, 0.9, -0.6] },
    presets: [
      { id: "overview", label: "Overview", pos: [3.2, 2.75, 4.4], target: [-0.2, 0.9, -0.6] },
      { id: "table", label: "Kids Table & Mat", pos: [0.4, 1.85, 3.2], target: [1.5, 0.7, 1.2] },
      { id: "lounge", label: "Beanbag Corner", pos: [0.2, 1.75, 0.4], target: [-2.2, 0.95, -1.6] },
      { id: "desk", label: "Desk & Library", pos: [-0.2, 1.9, -0.2], target: [-2.2, 1.35, -3.0] },
      { id: "rug", label: "Rainbow Rug", pos: [1.8, 2.2, 2.9], target: [-0.2, 0.25, 1.3] }
    ],
    hotspots: [
      {
        id: "table",
        position: [1.5, 1.05, 1.25],
        title: "Birch Table, Boombox & Abacus",
        desc: "Child-height birch table with red karaoke boombox, wooden bead abacus, storage cube & double-decker bus."
      },
      {
        id: "abcmat",
        position: [1.45, 0.35, 2.35],
        title: "Alphabet EVA Puzzle Mat",
        desc: "Cushioned A–Z interlocking foam tiles marking the primary toddler activity surface."
      },
      {
        id: "lounge",
        position: [-2.15, 1.15, -1.6],
        title: "Beanbag Lounge & Story Rack",
        desc: "Red beanbag corner surrounded by sun, lion & cloud cushions below the 3-tier storybook wall shelf."
      },
      {
        id: "desk",
        position: [-2.15, 1.45, -2.95],
        title: "Standing Desk & White Library",
        desc: "Elevated studio monitor workstation beside the built-in floor-to-ceiling white bookcase."
      },
      {
        id: "rug",
        position: [-0.2, 0.45, 1.35],
        title: "Rainbow Play Rug & Stroller Bay",
        desc: "Striped activity rug with ABC tray & stacking cups bordering a 1.4m obstacle-free corridor."
      }
    ]
  },
  mall: {
    id: "mall",
    label: "Shopping Mall",
    shortLabel: "Mall",
    renderScene: "supermarket-001",
    dimensions: "16m × 18m · 7.5m Atrium",
    subtitle: "Two-level retail concourse, mezzanine gallery & escalator.",
    bounds: { x: 7.0, z: 8.2 },
    defaultCamera: { pos: [5.4, 4.6, 7.6], target: [0, 1.8, -1.2] },
    presets: [
      { id: "overview", label: "Overview", pos: [5.4, 4.6, 7.6], target: [0, 1.8, -1.2] },
      { id: "atrium", label: "Atrium Kiosk", pos: [2.8, 2.0, 4.2], target: [0, 1.2, 0.5] },
      { id: "escalator", label: "Escalator", pos: [1.8, 2.4, 2.2], target: [-2.5, 1.8, -1.8] },
      { id: "gallery", label: "Upper Gallery", pos: [0.2, 4.4, 3.2], target: [0, 2.8, -5.6] }
    ],
    hotspots: [
      {
        id: "atrium",
        position: [0, 1.55, 0.5],
        title: "Central Atrium Kiosk",
        desc: "Main concourse directory terminal anchoring multi-corridor mall wayfinding routes."
      },
      {
        id: "escalator",
        position: [-2.4, 2.05, -1.8],
        title: "Mezzanine Escalator Rise",
        desc: "Vertical circulation flight connecting Ground Level retail lanes to the Level 2 gallery."
      },
      {
        id: "retail_left",
        position: [-5.5, 1.75, 1.2],
        title: "West Flagship Storefront",
        desc: "Illuminated retail bay with wide glass frontage and obstacle-free entrance apron."
      },
      {
        id: "retail_right",
        position: [5.5, 1.75, -1.5],
        title: "East Retail Aisle",
        desc: "High-density merchandise shelving corridor modeled for shelf-level inspection."
      },
      {
        id: "gallery",
        position: [0, 3.95, -5.5],
        title: "Level 2 Skybridge Gallery",
        desc: "Elevated glass-balustrade concourse overlooking the double-height atrium court."
      }
    ]
  }
};

export function createSpaceViewer(container, options = {}) {
  const {
    spaceType = "auditorium",
    autoStartOrbit = true,
    showHotspots = true,
    onStatusChange = null,
    onTelemetryUpdate = null,
    onHotspotClick = null,
    onSpaceChange = null
  } = options;

  if (!container) {
    console.error("createSpaceViewer: Container element required");
    return null;
  }

  container.innerHTML = "";
  container.style.position = "relative";

  // Canvas Wrapper
  const canvasWrapper = document.createElement("div");
  canvasWrapper.className = "viewer-canvas-host";
  canvasWrapper.style.width = "100%";
  canvasWrapper.style.height = "100%";
  canvasWrapper.style.position = "absolute";
  canvasWrapper.style.inset = "0";
  container.appendChild(canvasWrapper);

  // Loading Overlay
  const loadingEl = document.createElement("div");
  loadingEl.className = "viewer-loading-overlay";
  loadingEl.innerHTML = `
    <div class="viewer-loader-content">
      <span class="viewer-spinner"></span>
      <span class="viewer-loader-title">Loading 3D Digital Twin...</span>
      <span class="viewer-loader-sub">WebGL 2.0 · Three.js Shaders</span>
    </div>
  `;
  container.appendChild(loadingEl);

  // Status Badge
  const statusBadge = document.createElement("div");
  statusBadge.className = "viewer-status-badge";
  statusBadge.innerHTML = `<span class="viewer-dot"></span> <span class="viewer-status-text">3D Room Active · Orbit Showcase</span>`;
  container.appendChild(statusBadge);

  // Quick On-Screen Reset View button
  const quickResetBtn = document.createElement("button");
  quickResetBtn.className = "viewer-quick-reset-btn";
  quickResetBtn.title = "Reset View to default camera angle";
  quickResetBtn.type = "button";
  quickResetBtn.innerHTML = `↺ Reset View`;
  container.appendChild(quickResetBtn);

  // Active FPS Walk Mode Banner
  const fpsBanner = document.createElement("div");
  fpsBanner.className = "viewer-fps-banner";
  fpsBanner.style.display = "none";
  fpsBanner.innerHTML = `
    <span class="fps-banner-title">🕹️ Walk Mode Active</span>
    <span class="fps-banner-keys">WASD to walk · Mouse to look</span>
    <button class="fps-banner-exit-btn" id="exitWalkBtn" type="button">Exit Walk (ESC)</button>
  `;
  container.appendChild(fpsBanner);

  // Orbit Hint
  const orbitHintEl = document.createElement("div");
  orbitHintEl.className = "viewer-orbit-hint";
  orbitHintEl.innerHTML = `🖱 Drag to orbit · Scroll to zoom · Click pins for telemetry`;
  container.appendChild(orbitHintEl);

  // Hotspot Tooltip Popup
  const hotspotTooltip = document.createElement("div");
  hotspotTooltip.className = "viewer-hotspot-tooltip";
  hotspotTooltip.style.display = "none";
  container.appendChild(hotspotTooltip);

  // Error boundary
  const errorEl = document.createElement("div");
  errorEl.className = "viewer-error-badge";
  errorEl.style.display = "none";
  errorEl.innerHTML = `
    <div class="viewer-error-box">
      <span class="viewer-error-icon">⚠️</span>
      <h4>WebGL Context Unavailable</h4>
      <p>Failed to initialize 3D GPU acceleration. Please verify WebGL 2.0 support.</p>
      <button class="btn-primary btn-retry">Retry Scene</button>
    </div>
  `;
  container.appendChild(errorEl);

  // Fullscreen HUD overlay
  const fullscreenHud = document.createElement("div");
  fullscreenHud.className = "viewer-fs-hud";
  fullscreenHud.style.display = "none";
  fullscreenHud.innerHTML = `
    <div class="viewer-fs-bar">
      <div class="viewer-fs-title">
        <span class="viewer-dot"></span> NAMMA SPACE · 3D DIGITAL TWIN
      </div>
      <div class="viewer-fs-actions">
        <button class="btn-fs-mode btn-mode-toggle" title="Toggle between Orbit Showcase and First-Person Walk">
          🎮 Mode: <span>Orbit</span>
        </button>
        <button class="btn-fs-tour btn-tour-toggle" title="Start Cinematic Camera Walkthrough">
          🎥 <span>Cinematic Tour</span>
        </button>
        <button class="btn-fs-mesh btn-wireframe-toggle" title="Toggle PBR Texture vs Spatial Wireframe Mesh">
          📐 <span>Wireframe</span>
        </button>
        <button class="btn-fs-light btn-light-cycle" title="Cycle Atmosphere (Day / Sunset / Midnight)">
          ☀️ <span>Daylight</span>
        </button>
        <button class="btn-fs-exit" title="Exit Fullscreen (ESC)">
          ✕ Exit
        </button>
      </div>
    </div>
    <div class="viewer-fs-instructions">
      <span><b>W/A/S/D</b> Move</span>
      <span><b>Mouse</b> Look</span>
      <span><b>Click Canvas</b> Engage FPS</span>
      <span><b>ESC</b> Release mouse / Exit</span>
    </div>
  `;
  container.appendChild(fullscreenHud);

  let isDestroyed = false;
  let animationFrameId = null;
  let isExploring = false;
  let isCinematicTour = false;
  let tourAngle = 0;
  let isWireframe = false;
  let lightingPreset = "day"; // "day", "sunset", "midnight"
  let currentSpaceId = SPACES_CATALOG[spaceType] ? spaceType : "auditorium";

  /* ─── WebGL Scene Setup ─── */
  let scene, camera, renderer, orbitControls, pointerControls, raycaster, mouse;
  let sunLight, hemiLight, lampLight, winLight, fillLight, monitorGlowLight;
  let sceneGroup = null;
  let allMeshes = [];
  let allTextures = [];
  let hotspotObjects = [];
  let safetyPathGroup = null;
  let safetyPulseMesh = null;
  let safetyPathCurve = null;
  let showSafetyPath = true;

  function getActiveConfig() {
    return SPACES_CATALOG[currentSpaceId] || SPACES_CATALOG.auditorium;
  }

  function buildHotspotsData() {
    return getActiveConfig().hotspots.map((h) => ({
      id: h.id,
      position: new THREE.Vector3(h.position[0], h.position[1], h.position[2]),
      title: h.title,
      desc: h.desc
    }));
  }

  let HOTSPOTS_DATA = buildHotspotsData();

  function initScene() {
    try {
      scene = new THREE.Scene();
      scene.background = new THREE.Color("#090A10");
      scene.fog = new THREE.FogExp2("#090A10", 0.036);

      const w = container.clientWidth || 800;
      const h = container.clientHeight || 500;

      camera = new THREE.PerspectiveCamera(65, w / h, 0.1, 90);
      camera.position.set(3.5, 2.8, 5.5);

      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, h);
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;

      canvasWrapper.innerHTML = "";
      canvasWrapper.appendChild(renderer.domElement);

      raycaster = new THREE.Raycaster();
      mouse = new THREE.Vector2();

      /* ─── Obsidian, Warm Alabaster, Ember & Violet Lighting Rig ─── */
      const ambient = new THREE.AmbientLight(0xf5f0e8, 0.5);
      scene.add(ambient);

      hemiLight = new THREE.HemisphereLight(0xf5f0e8, 0x11131c, 1.15);
      scene.add(hemiLight);

      sunLight = new THREE.DirectionalLight(0xf5f0e8, 2.55);
      sunLight.position.set(5, 11, 6);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(2048, 2048);
      sunLight.shadow.camera.near = 0.5;
      sunLight.shadow.camera.far = 36;
      sunLight.shadow.camera.left = -10;
      sunLight.shadow.camera.right = 10;
      sunLight.shadow.camera.top = 10;
      sunLight.shadow.camera.bottom = -10;
      sunLight.shadow.bias = -0.0008;
      scene.add(sunLight);

      fillLight = new THREE.DirectionalLight(0x8e6bff, 0.5);
      fillLight.position.set(-6, 5, 4);
      scene.add(fillLight);

      lampLight = new THREE.PointLight(0xff5a26, 3.6, 12, 1.8);
      lampLight.position.set(0, 3.2, -3.5);
      lampLight.castShadow = true;
      lampLight.shadow.bias = -0.001;
      scene.add(lampLight);

      monitorGlowLight = new THREE.PointLight(0x8e6bff, 2.0, 7, 1.8);
      monitorGlowLight.position.set(0, 2.2, -2.4);
      scene.add(monitorGlowLight);

      winLight = new THREE.RectAreaLight(0xe0f2fe, 5.2, 3.0, 1.8);
      winLight.position.set(0, 3.5, -5.0);
      winLight.lookAt(0, 1.5, 0);
      scene.add(winLight);

      sceneGroup = new THREE.Group();
      scene.add(sceneGroup);

      buildEnvironment(currentSpaceId);

      /* ─── Controls Rig ─── */
      orbitControls = new OrbitControls(camera, renderer.domElement);
      const initCam = getActiveConfig().defaultCamera;
      camera.position.set(...initCam.pos);
      orbitControls.target.set(...initCam.target);
      orbitControls.autoRotate = autoStartOrbit;
      orbitControls.autoRotateSpeed = 0.45;
      orbitControls.enableDamping = true;
      orbitControls.dampingFactor = 0.07;
      orbitControls.enablePan = false;
      orbitControls.minDistance = 2.0;
      orbitControls.maxDistance = 16;
      orbitControls.minPolarAngle = 0.2;
      orbitControls.maxPolarAngle = Math.PI / 2 - 0.05;
      orbitControls.update();

      pointerControls = new PointerLockControls(camera, container);

      pointerControls.addEventListener("lock", () => {
        isExploring = true;
        isCinematicTour = false;
        orbitControls.enabled = false;
        orbitHintEl.style.opacity = "0";
        fpsBanner.style.display = "flex";
        const txt = statusBadge.querySelector(".viewer-status-text");
        if (txt) txt.textContent = "First-Person Walk Active";
        updateFsHudMode("First-Person");
        if (onStatusChange) onStatusChange("Exploring");
      });

      pointerControls.addEventListener("unlock", () => {
        isExploring = false;
        orbitControls.enabled = true;
        orbitControls.autoRotate = autoStartOrbit;
        orbitHintEl.style.opacity = "1";
        fpsBanner.style.display = "none";
        const txt = statusBadge.querySelector(".viewer-status-text");
        if (txt) txt.textContent = "3D Room Active · Orbit Showcase";
        updateFsHudMode("Orbit");
        if (onStatusChange) onStatusChange("Ready");
      });

      // Quick on-screen buttons
      quickResetBtn.addEventListener("click", resetCamera);
      const exitWalkBtn = fpsBanner.querySelector("#exitWalkBtn");
      if (exitWalkBtn) {
        exitWalkBtn.addEventListener("click", () => {
          if (pointerControls && pointerControls.isLocked) pointerControls.unlock();
        });
      }

      // Canvas click for Raycasting Hotspots
      renderer.domElement.addEventListener("click", onCanvasClick);
      renderer.domElement.addEventListener("mousemove", onCanvasMouseMove);

      setTimeout(() => {
        if (!isDestroyed) {
          loadingEl.classList.add("viewer-loaded");
          setTimeout(() => {
            if (!isDestroyed && loadingEl) loadingEl.style.display = "none";
          }, 450);
          if (onStatusChange) onStatusChange("Ready");
        }
      }, 500);

      startAnimationLoop();
      return true;
    } catch (err) {
      console.error("Three.js initialization failed:", err);
      loadingEl.style.display = "none";
      errorEl.style.display = "flex";
      const retryBtn = errorEl.querySelector(".btn-retry");
      if (retryBtn) {
        retryBtn.onclick = () => {
          errorEl.style.display = "none";
          loadingEl.style.display = "flex";
          loadingEl.classList.remove("viewer-loaded");
          initScene();
        };
      }
      if (onStatusChange) onStatusChange("Error");
      return false;
    }
  }

  /* ─── Procedural Multi-Space Builders ─── */
  function disposeSceneGroup() {
    allMeshes.forEach((m) => {
      m.geometry?.dispose?.();
      if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose?.());
      else m.material?.dispose?.();
    });
    allMeshes = [];

    allTextures.forEach((tex) => tex?.dispose?.());
    allTextures = [];
    safetyPathGroup = null;
    safetyPulseMesh = null;
    safetyPathCurve = null;

    hotspotObjects.forEach((hp) => {
      scene.remove(hp);
      hp.traverse((child) => {
        child.geometry?.dispose?.();
        child.material?.dispose?.();
      });
    });
    hotspotObjects = [];

    while (sceneGroup && sceneGroup.children.length > 0) {
      sceneGroup.remove(sceneGroup.children[0]);
    }
  }

  function buildEnvironment(type) {
    currentSpaceId = SPACES_CATALOG[type] ? type : "auditorium";
    disposeSceneGroup();
    HOTSPOTS_DATA = buildHotspotsData();
    const cfg = getActiveConfig();

    const addBox = (w, h, d, color, x, y, z, rough = 0.72, metal = 0.08, opts = {}) => {
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        new THREE.MeshStandardMaterial({
          color,
          roughness: rough,
          metalness: metal,
          wireframe: isWireframe,
          ...opts
        })
      );
      m.position.set(x, y, z);
      m.castShadow = opts.castShadow !== false;
      m.receiveShadow = opts.receiveShadow !== false;
      if (opts.rotX) m.rotation.x = opts.rotX;
      if (opts.rotY) m.rotation.y = opts.rotY;
      if (opts.rotZ) m.rotation.z = opts.rotZ;
      sceneGroup.add(m);
      allMeshes.push(m);
      return m;
    };

    const addPlane = (w, h, color, x, y, z, rx, ry, opts = {}) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshStandardMaterial({
          color,
          roughness: opts.rough ?? 0.8,
          metalness: opts.metal ?? 0.05,
          wireframe: isWireframe,
          ...opts
        })
      );
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, 0);
      m.receiveShadow = opts.receiveShadow !== false;
      sceneGroup.add(m);
      allMeshes.push(m);
      return m;
    };

    if (currentSpaceId === "auditorium") {
      // Main Floor & Walls (14m × 16m × 6.5m)
      addPlane(14, 16, "#161926", 0, 0, 0, -Math.PI / 2, 0, { rough: 0.75 });
      addPlane(14, 16, "#11131c", 0, 6.5, 0, Math.PI / 2, 0, { receiveShadow: false });
      addBox(14, 6.5, 0.2, "#24283b", 0, 3.25, -8, 0.85, 0.04, { castShadow: false });
      addBox(0.2, 6.5, 16, "#2c3044", -7, 3.25, 0, 0.85, 0.04, { castShadow: false });
      addBox(0.2, 6.5, 16, "#2c3044", 7, 3.25, 0, 0.85, 0.04, { castShadow: false });

      // Raised Wooden Stage & Steps
      addBox(10.4, 0.85, 4.4, "#5c3d2e", 0, 0.425, -5.1, 0.65, 0.05);
      addBox(10.4, 0.08, 4.4, "#7a523e", 0, 0.88, -5.1, 0.45, 0.08);
      addBox(2.4, 0.28, 0.55, "#4a3226", -2.4, 0.14, -2.65);
      addBox(2.4, 0.56, 0.5, "#4a3226", -2.4, 0.28, -3.15);

      // Presenter Podium & Stage Backdrop Screen
      addBox(0.85, 1.15, 0.55, "#11131c", 0, 1.48, -3.8, 0.4, 0.35);
      addBox(0.95, 0.06, 0.65, "#FF5A26", 0, 2.08, -3.8, 0.35, 0.4);
      addBox(7.2, 3.6, 0.12, "#0d0f18", 0, 3.3, -7.8, 0.2, 0.5);
      addPlane(6.8, 3.2, "#13182a", 0, 3.3, -7.72, 0, 0, {
        emissive: "#8E6BFF",
        emissiveIntensity: 0.34,
        rough: 0.25
      });

      // Dual Speaker Line-Arrays
      [-4.6, 4.6].forEach((sx) => {
        addBox(0.75, 2.3, 0.7, "#11131c", sx, 2.05, -4.4, 0.4, 0.35);
        addBox(0.78, 0.08, 0.72, "#FF5A26", sx, 3.22, -4.4, 0.3, 0.5);
      });

      // Acoustic Wall Ribs & Ceiling Baffles
      for (let z = -6; z <= 5; z += 2.2) {
        addBox(0.14, 5.4, 0.28, "#8E6BFF", -6.82, 2.9, z, 0.6, 0.2);
        addBox(0.14, 5.4, 0.28, "#8E6BFF", 6.82, 2.9, z, 0.6, 0.2);
        addBox(12.2, 0.22, 0.35, "#1d2133", 0, 5.9, z, 0.7, 0.1);
      }

      // 4 Tiered Seating Risers + Seats (left & right wings leaving center aisle)
      const riserSpecs = [
        { z: 0.3, h: 0.35 },
        { z: 1.9, h: 0.7 },
        { z: 3.5, h: 1.05 },
        { z: 5.1, h: 1.4 }
      ];
      riserSpecs.forEach((r) => {
        addBox(12.8, r.h, 1.5, "#1d2132", 0, r.h / 2, r.z, 0.85, 0.05);
        [-3.9, 3.9].forEach((wingX) => {
          addBox(4.4, 0.34, 0.55, "#2b2f45", wingX, r.h + 0.17, r.z + 0.1, 0.85);
          addBox(4.4, 0.48, 0.14, "#3b3f5c", wingX, r.h + 0.52, r.z + 0.36, 0.85);
        });
        addBox(0.1, 0.03, 1.48, "#FF5A26", -1.45, r.h + 0.015, r.z, 0.3);
        addBox(0.1, 0.03, 1.48, "#FF5A26", 1.45, r.h + 0.015, r.z, 0.3);
      });

      if (lampLight) lampLight.position.set(0, 4.8, -4.4);
      if (monitorGlowLight) monitorGlowLight.position.set(0, 3.2, -6.5);
    } else if (currentSpaceId === "playroom") {
      // Real Playroom Scan Reconstruction (8m × 8m × 3.2m)
      const makeCanvasTex = (w, h, painter, repeatX = 1, repeatY = 1) => {
        const cvs = document.createElement("canvas");
        cvs.width = w;
        cvs.height = h;
        const c = cvs.getContext("2d");
        if (c) painter(c, w, h);
        const tex = new THREE.CanvasTexture(cvs);
        tex.colorSpace = THREE.SRGBColorSpace;
        if (repeatX > 1 || repeatY > 1) {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.repeat.set(repeatX, repeatY);
        }
        allTextures.push(tex);
        return tex;
      };

      const addRoundedMesh = (geo, matOpts, x, y, z, rx = 0, ry = 0, rz = 0) => {
        const m = new THREE.Mesh(
          geo,
          new THREE.MeshStandardMaterial({ wireframe: isWireframe, ...matOpts })
        );
        m.position.set(x, y, z);
        m.rotation.set(rx, ry, rz);
        m.castShadow = matOpts.castShadow !== false;
        m.receiveShadow = matOpts.receiveShadow !== false;
        sceneGroup.add(m);
        allMeshes.push(m);
        return m;
      };

      const woodTex = makeCanvasTex(512, 512, (c, w, h) => {
        c.fillStyle = "#c98b3f";
        c.fillRect(0, 0, w, h);
        const rows = 8;
        const rh = h / rows;
        const shades = ["#c88839", "#bd7e32", "#d49445", "#c28135", "#cf8e3f"];
        for (let r = 0; r < rows; r++) {
          const offset = (r % 2) * 110;
          for (let x = -offset; x < w; x += 256) {
            c.fillStyle = shades[(r + Math.floor((x + offset) / 256)) % shades.length];
            c.fillRect(x, r * rh, 256, rh);
            c.strokeStyle = "rgba(82, 46, 12, 0.45)";
            c.lineWidth = 2;
            c.strokeRect(x, r * rh, 256, rh);
          }
        }
      }, 2, 2);

      const abcTex = makeCanvasTex(512, 384, (c, w, h) => {
        const cols = ["#ec4899", "#3b82f6", "#ef4444", "#22c55e", "#f59e0b", "#a855f7"];
        const letters = ["A", "C", "▲", "S", "V", "G", "D", "K", "H", "O", "P", "★"];
        const cw = w / 4;
        const ch = h / 3;
        let idx = 0;
        for (let r = 0; r < 3; r++) {
          for (let col = 0; col < 4; col++) {
            c.fillStyle = cols[idx % cols.length];
            c.fillRect(col * cw, r * ch, cw, ch);
            c.strokeStyle = "rgba(255,255,255,0.45)";
            c.lineWidth = 4;
            c.strokeRect(col * cw + 2, r * ch + 2, cw - 4, ch - 4);
            c.fillStyle = "#fef08a";
            c.font = "bold 72px sans-serif";
            c.textAlign = "center";
            c.textBaseline = "middle";
            c.fillText(letters[idx % letters.length], col * cw + cw / 2, r * ch + ch / 2 + 4);
            idx++;
          }
        }
      });

      const rainbowTex = makeCanvasTex(512, 512, (c, w, h) => {
        const stripes = ["#d63628", "#6d849a", "#17181c", "#f3b7b8", "#b9a79d", "#1e8e3e", "#f97316", "#facc15"];
        const sh = h / stripes.length;
        stripes.forEach((col, i) => {
          c.fillStyle = col;
          c.fillRect(0, i * sh, w, sh + 1);
        });
      });

      const shelfBooksTex = makeCanvasTex(384, 512, (c, w, h) => {
        c.fillStyle = "#f4f2ed";
        c.fillRect(0, 0, w, h);
        const palette = ["#ef4444", "#22c55e", "#f59e0b", "#3b82f6", "#ec4899", "#eab308", "#10b981"];
        for (let tier = 0; tier < 3; tier++) {
          const yBase = 24 + tier * 165;
          c.fillStyle = "#e2ddd5";
          c.fillRect(18, yBase + 128, w - 36, 12);
          for (let b = 0; b < 5; b++) {
            c.fillStyle = palette[(tier * 5 + b) % palette.length];
            c.fillRect(26 + b * 68, yBase + 22, 58, 106);
            c.fillStyle = "rgba(255,255,255,0.75)";
            c.fillRect(34 + b * 68, yBase + 38, 42, 16);
          }
          c.fillStyle = "#ffffff";
          c.fillRect(18, yBase + 96, w - 36, 8);
        }
      });

      const handprintTex = makeCanvasTex(192, 192, (c, w, h) => {
        c.fillStyle = "#facc15";
        c.fillRect(0, 0, w, h);
        c.fillStyle = "#16a34a";
        c.fillRect(w / 2 - 5, 110, 10, 62);
        c.fillStyle = "#ef4444";
        c.beginPath();
        c.arc(w / 2, 92, 26, 0, Math.PI * 2);
        c.fill();
        [-30, -14, 2, 18, 30].forEach((dx, k) => {
          c.fillRect(w / 2 + dx - 4, 42 + (k === 0 || k === 4 ? 14 : 0), 8, 36);
        });
      });

      // Pine Wood Planks Floor & Warm Ivory Walls
      addPlane(8, 8, "#ffffff", 0, 0, 0, -Math.PI / 2, 0, { map: woodTex, rough: 0.48, metal: 0.04 });
      addPlane(8, 8, "#faf6ef", 0, 3.2, 0, Math.PI / 2, 0, { receiveShadow: false });
      addBox(8, 3.2, 0.14, "#f4e9d6", 0, 1.6, -4, 0.85, 0.02, { castShadow: false });
      addBox(0.14, 3.2, 8, "#efe2cc", -4, 1.6, 0, 0.85, 0.02, { castShadow: false });
      addBox(0.14, 3.2, 8, "#f2e6d1", 4, 1.6, 0, 0.85, 0.02, { castShadow: false });

      // Curtain & Doorway Trim
      addBox(2.2, 2.7, 0.06, "#ead7b7", -2.35, 1.4, -3.9, 0.9);
      addBox(2.4, 2.6, 0.08, "#fcfaf5", 2.7, 1.3, -3.9, 0.6);

      // Alphabet EVA Foam Puzzle Mat (Front-Right Activity Area)
      addBox(2.6, 0.03, 2.0, "#ffffff", 1.5, 0.015, 1.45, 0.72, 0.02, { map: abcTex });

      // Birch Kids Table & 2 Chairs on ABC Mat
      addBox(0.95, 0.045, 0.76, "#f8fafc", 1.5, 0.52, 1.25, 0.5);
      addBox(0.98, 0.035, 0.79, "#d4a66a", 1.5, 0.49, 1.25, 0.62);
      [[-0.42, -0.32], [0.42, -0.32], [-0.42, 0.32], [0.42, 0.32]].forEach(([lx, lz]) => {
        addBox(0.045, 0.48, 0.045, "#d4a66a", 1.5 + lx, 0.24, 1.25 + lz, 0.62);
      });
      // Left Child Chair
      addBox(0.36, 0.035, 0.36, "#f8fafc", 0.72, 0.3, 1.15, 0.55);
      addBox(0.36, 0.32, 0.04, "#d4a66a", 0.56, 0.46, 1.15, 0.62, 0.05, { rotY: Math.PI / 2 });
      [[-0.14, -0.14], [0.14, -0.14], [-0.14, 0.14], [0.14, 0.14]].forEach(([cx, cz]) => {
        addBox(0.035, 0.3, 0.035, "#d4a66a", 0.72 + cx, 0.15, 1.15 + cz, 0.62);
      });
      // Front Child Chair
      addBox(0.36, 0.035, 0.36, "#f8fafc", 1.48, 0.3, 1.88, 0.55);
      addBox(0.36, 0.32, 0.04, "#d4a66a", 1.48, 0.46, 2.04, 0.62);
      [[-0.14, -0.14], [0.14, -0.14], [-0.14, 0.14], [0.14, 0.14]].forEach(([cx, cz]) => {
        addBox(0.035, 0.3, 0.035, "#d4a66a", 1.48 + cx, 0.15, 1.88 + cz, 0.62);
      });

      // Red Karaoke Boombox Toy & Wooden Abacus on Table
      addBox(0.28, 0.24, 0.14, "#dc2626", 1.25, 0.66, 1.16, 0.35, 0.15);
      addRoundedMesh(new THREE.CylinderGeometry(0.06, 0.06, 0.03, 18), { color: "#e5e7eb", roughness: 0.3 }, 1.25, 0.64, 1.23, Math.PI / 2);
      addBox(0.32, 0.28, 0.06, "#d4a66a", 1.66, 0.68, 1.06, 0.6);
      ["#ef4444", "#eab308", "#22c55e", "#3b82f6"].forEach((col, row) => {
        addBox(0.26, 0.014, 0.014, col, 1.66, 0.6 + row * 0.045, 1.06, 0.35);
      });
      // Red Toy Storage Cube & Double-Decker Red London Bus beside Table
      addBox(0.42, 0.36, 0.42, "#c81e1e", 2.22, 0.18, 0.9, 0.78);
      addBox(0.18, 0.14, 0.34, "#dc2626", 2.38, 0.09, 1.62, 0.32, 0.18);
      addBox(0.19, 0.04, 0.28, "#facc15", 2.38, 0.11, 1.62, 0.3);

      // Rainbow Striped Play Rug + Toys (Center)
      addBox(2.35, 0.024, 2.05, "#ffffff", -0.25, 0.012, 1.35, 0.85, 0.02, { map: rainbowTex });
      // ABC wooden puzzle tray & rainbow nesting cups on rug
      addBox(0.38, 0.025, 0.3, "#e8c391", -0.55, 0.036, 0.92, 0.65);
      addRoundedMesh(new THREE.CylinderGeometry(0.08, 0.11, 0.14, 16), { color: "#10b981", roughness: 0.4 }, 0.35, 0.09, 1.62);
      addBox(0.16, 0.09, 0.24, "#e2e8f0", -0.1, 0.06, 1.4, 0.45);
      addBox(0.08, 0.08, 0.14, "#2563eb", 0.55, 0.06, 1.85, 0.4);

      // Beanbag Lounge & Storybook Wall Corner (Left-Center)
      const beanbag = addRoundedMesh(
        new THREE.SphereGeometry(0.56, 20, 16),
        { color: "#dc2626", roughness: 0.82, metalness: 0.02 },
        -2.0, 0.34, -1.25
      );
      beanbag.scale.set(1.15, 0.68, 1.05);
      // Yellow Sun Cushion, Orange Lion Cushion & White Cloud Pillow
      addRoundedMesh(new THREE.SphereGeometry(0.24, 14, 12), { color: "#facc15", roughness: 0.85 }, -1.55, 0.22, -2.55).scale.set(1.1, 0.85, 0.45);
      addRoundedMesh(new THREE.SphereGeometry(0.24, 14, 12), { color: "#f97316", roughness: 0.85 }, -2.05, 0.22, -2.65).scale.set(1.05, 0.85, 0.45);
      addRoundedMesh(new THREE.SphereGeometry(0.26, 14, 12), { color: "#e5e7eb", roughness: 0.85 }, -3.05, 0.14, -1.75).scale.set(1.3, 0.45, 0.9);
      // Wall 3-Tier Storybook Shelf (mounted above beanbag corner)
      addBox(1.15, 1.45, 0.14, "#ffffff", -2.95, 1.72, -3.9, 0.42, 0.05, { map: shelfBooksTex });

      // Standing Height Oak Computer Desk + Portrait Monitor + Handprint Art (Back-Left)
      addBox(1.65, 0.06, 0.85, "#c98b3f", -2.65, 1.02, -3.15, 0.55);
      addBox(0.08, 1.0, 0.58, "#94a3b8", -3.3, 0.5, -3.15, 0.35, 0.65);
      addBox(0.08, 1.0, 0.58, "#94a3b8", -2.0, 0.5, -3.15, 0.35, 0.65);
      // Vertical Monitor & Glowing UI Screen
      addBox(0.42, 0.66, 0.04, "#111827", -2.85, 1.39, -3.35, 0.35, 0.4);
      addPlane(0.38, 0.6, "#c3f76b", -2.85, 1.39, -3.325, 0, 0, {
        emissive: "#14563e",
        emissiveIntensity: 0.85,
        rough: 0.15
      });
      addBox(0.46, 0.025, 0.16, "#1f2937", -2.65, 1.06, -2.98, 0.4);
      // Handprint Painting on Desk
      addBox(0.28, 0.32, 0.03, "#ffffff", -2.18, 1.21, -3.28, 0.6, 0.02, { map: handprintTex });

      // Tall White Built-In Bookcase & Double-Door Cupboard (West Wall)
      addBox(0.55, 2.7, 2.2, "#f8fafc", -3.65, 1.35, -0.5, 0.45, 0.04);
      addBox(0.04, 0.92, 1.9, "#ffffff", -3.36, 0.48, -0.5, 0.4);
      // Colorful Book/Binder Rows inside Upper Bookcase
      [1.3, 1.75, 2.2].forEach((by, rIdx) => {
        ["#dc2626", "#2563eb", "#eab308", "#16a34a", "#f97316", "#7c3aed"].forEach((bc, cIdx) => {
          addBox(0.28, 0.3, 0.14, bc, -3.48, by, -1.2 + cIdx * 0.28 + (rIdx % 2) * 0.04, 0.6);
        });
      });

      // Folded Baby Stroller / Buggy beside Cupboard
      addBox(0.48, 0.06, 0.72, "#1f2937", -3.15, 0.32, 1.85, 0.5, 0.4);
      addBox(0.46, 0.62, 0.05, "#111827", -3.15, 0.6, 2.15, 0.45, 0.5, { rotX: -0.35 });
      [[-0.26, -0.32], [0.26, -0.32], [-0.26, 0.32], [0.26, 0.32]].forEach(([wx, wz]) => {
        addRoundedMesh(new THREE.CylinderGeometry(0.12, 0.12, 0.05, 14), { color: "#0f172a", roughness: 0.6 }, -3.15 + wx, 0.12, 1.85 + wz, 0, 0, Math.PI / 2);
      });

      // ─── Animated Obstacle-Free A* Safe Play Corridor Path ───
      safetyPathGroup = new THREE.Group();
      safetyPathGroup.visible = showSafetyPath;
      safetyPathCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(2.85, 0.045, 2.95),
        new THREE.Vector3(0.75, 0.045, 2.45),
        new THREE.Vector3(-0.35, 0.045, 1.25),
        new THREE.Vector3(-1.35, 0.045, -0.25),
        new THREE.Vector3(-1.25, 0.045, -1.95)
      ]);
      const tubeMesh = new THREE.Mesh(
        new THREE.TubeGeometry(safetyPathCurve, 44, 0.045, 8, false),
        new THREE.MeshBasicMaterial({ color: "#c3f76b", transparent: true, opacity: 0.92 })
      );
      safetyPathGroup.add(tubeMesh);
      allMeshes.push(tubeMesh);

      // Obstacle safety perimeter halos around key furniture
      [[1.5, 1.25, 0.85], [-2.0, -1.25, 0.72], [-3.15, 1.85, 0.62]].forEach(([ox, oz, rad]) => {
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(rad, rad + 0.05, 28),
          new THREE.MeshBasicMaterial({ color: "#ff5a26", side: THREE.DoubleSide, transparent: true, opacity: 0.72 })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(ox, 0.042, oz);
        safetyPathGroup.add(ring);
        allMeshes.push(ring);
      });

      safetyPulseMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 16, 16),
        new THREE.MeshBasicMaterial({ color: "#c3f76b" })
      );
      safetyPathGroup.add(safetyPulseMesh);
      allMeshes.push(safetyPulseMesh);
      sceneGroup.add(safetyPathGroup);

      if (lampLight) lampLight.position.set(0.2, 2.8, -0.4);
      if (monitorGlowLight) monitorGlowLight.position.set(-2.5, 1.6, -2.8);
    } else if (currentSpaceId === "mall") {
      // Grand Shopping Mall Two-Level Concourse (16m × 18m × 7.5m)
      addPlane(16, 18, "#181b28", 0, 0, 0, -Math.PI / 2, 0, { rough: 0.35, metal: 0.2 });
      addPlane(16, 18, "#0f111a", 0, 7.5, 0, Math.PI / 2, 0, { receiveShadow: false });
      addBox(16, 7.5, 0.2, "#1f2336", 0, 3.75, -9, 0.75, 0.1, { castShadow: false });
      addBox(0.2, 7.5, 18, "#222638", -8, 3.75, 0, 0.75, 0.1, { castShadow: false });
      addBox(0.2, 7.5, 18, "#222638", 8, 3.75, 0, 0.75, 0.1, { castShadow: false });

      // Illuminated Wayfinding Path Guide Strip along Concourse
      addBox(0.26, 0.02, 13.5, "#FF5A26", 0, 0.01, -0.5, 0.25, 0.4);
      addBox(5.2, 0.02, 0.22, "#8E6BFF", 0, 0.01, 0.5, 0.25, 0.4);

      // Upper Mezzanine Galleries (Left, Right & Skybridge Back at Y = 3.4m)
      addBox(3.4, 0.26, 16, "#2c3147", -6.2, 3.4, 0, 0.65, 0.15);
      addBox(3.4, 0.26, 16, "#2c3147", 6.2, 3.4, 0, 0.65, 0.15);
      addBox(15.6, 0.26, 3.8, "#2c3147", 0, 3.4, -7.0, 0.65, 0.15);

      // Glass Balustrade Railings on Mezzanine
      const glassOpts = { transparent: true, opacity: 0.34, rough: 0.1, metal: 0.4 };
      addBox(0.06, 0.95, 15.6, "#a68bff", -4.55, 3.98, 0.2, 0.1, 0.4, glassOpts);
      addBox(0.06, 0.95, 15.6, "#a68bff", 4.55, 3.98, 0.2, 0.1, 0.4, glassOpts);
      addBox(9.1, 0.95, 0.06, "#a68bff", 0, 3.98, -5.15, 0.1, 0.4, glassOpts);

      // Support Columns
      [-4.6, 4.6].forEach((cx) => {
        [-4.8, 0.2, 5.2].forEach((cz) => {
          addBox(0.36, 7.2, 0.36, "#f5f0e8", cx, 3.6, cz, 0.5, 0.25);
        });
      });

      // Diagonal Escalator Flight Ascending to Upper Mezzanine
      addBox(1.3, 0.38, 6.4, "#25293d", -2.4, 1.75, -2.1, 0.4, 0.6, { rotX: 0.52 });
      addBox(0.12, 0.9, 6.4, "#FF5A26", -3.02, 2.25, -2.1, 0.3, 0.4, { rotX: 0.52 });
      addBox(0.12, 0.9, 6.4, "#8E6BFF", -1.78, 2.25, -2.1, 0.3, 0.4, { rotX: 0.52 });

      // Central Wayfinding Atrium Kiosk
      addBox(1.85, 1.05, 1.85, "#11131c", 0, 0.525, 0.5, 0.4, 0.35);
      addBox(1.98, 0.08, 1.98, "#FF5A26", 0, 1.08, 0.5, 0.3, 0.5);
      addBox(0.16, 1.4, 0.72, "#8E6BFF", 0, 1.78, 0.5, 0.2, 0.5);

      // Retail Storefront Bays (West & East Wings)
      [-7.4, 7.4].forEach((wx, idx) => {
        [-4.0, 1.2, 5.4].forEach((wz, j) => {
          const signColor = (idx + j) % 2 === 0 ? "#FF5A26" : "#8E6BFF";
          addBox(0.9, 2.8, 3.2, "#151824", wx, 1.4, wz, 0.6, 0.2);
          addBox(0.98, 0.22, 3.1, signColor, wx, 2.95, wz, 0.25, 0.4, {
            emissive: signColor,
            emissiveIntensity: 0.45
          });
        });
      });

      if (lampLight) lampLight.position.set(0, 6.0, -1.0);
      if (monitorGlowLight) monitorGlowLight.position.set(-2.4, 3.2, -3.0);
    }

    if (showHotspots) {
      initHotspots();
    }

    if (orbitControls && camera) {
      camera.position.set(...cfg.defaultCamera.pos);
      orbitControls.target.set(...cfg.defaultCamera.target);
      orbitControls.update();
    }

    const txt = statusBadge.querySelector(".viewer-status-text");
    if (txt) txt.textContent = `${cfg.label} · Orbit Showcase`;

    if (lightingPreset === "day") {
      if (currentSpaceId === "playroom") {
        scene?.background?.set("#f3ede2");
        if (scene?.fog) scene.fog.color.set("#f3ede2");
        if (hemiLight) hemiLight.intensity = 1.45;
      } else {
        scene?.background?.set("#090A10");
        if (scene?.fog) scene.fog.color.set("#090A10");
        if (hemiLight) hemiLight.intensity = 1.15;
      }
    }

    if (onSpaceChange) onSpaceChange(cfg);
  }

  function setSpaceType(type) {
    if (!SPACES_CATALOG[type]) return getActiveConfig();
    if (pointerControls && pointerControls.isLocked) pointerControls.unlock();
    isCinematicTour = false;
    buildEnvironment(type);
    return getActiveConfig();
  }

  /* ─── Hotspots Setup ─── */
  function initHotspots() {
    HOTSPOTS_DATA.forEach(data => {
      const group = new THREE.Group();
      group.position.copy(data.position);

      // Inner glowing core (Ember Orange + Electric Violet halo)
      const coreGeo = new THREE.SphereGeometry(0.08, 12, 12);
      const coreMat = new THREE.MeshBasicMaterial({ color: "#FF5A26" });
      const core = new THREE.Mesh(coreGeo, coreMat);
      group.add(core);

      // Pulsing outer halo ring
      const ringGeo = new THREE.RingGeometry(0.12, 0.17, 24);
      const ringMat = new THREE.MeshBasicMaterial({
        color: "#8E6BFF",
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.lookAt(camera.position);
      group.add(ring);

      group.userData = {
        isHotspot: true,
        data,
        ring
      };

      scene.add(group);
      hotspotObjects.push(group);
    });
  }

  function onCanvasMouseMove(e) {
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    if (!isExploring && camera) {
      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(hotspotObjects, true);
      if (hits.length > 0) {
        renderer.domElement.style.cursor = "pointer";
      } else {
        renderer.domElement.style.cursor = "default";
      }
    }
  }

  function onCanvasClick(e) {
    if (isExploring) return;
    const rect = renderer.domElement.getBoundingClientRect();
    mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const hits = raycaster.intersectObjects(hotspotObjects, true);

    if (hits.length > 0) {
      // Find root hotspot group
      let obj = hits[0].object;
      while (obj.parent && !obj.userData?.isHotspot) {
        obj = obj.parent;
      }

      if (obj.userData?.isHotspot) {
        const d = obj.userData.data;
        showTooltip(d, e.clientX, e.clientY);
        if (onHotspotClick) onHotspotClick(d);
      }
    } else {
      hideTooltip();
    }
  }

  function showTooltip(data, clientX, clientY) {
    hotspotTooltip.innerHTML = `
      <div class="tip-header">
        <span class="tip-badge">3D SPATIAL ANNOTATION</span>
        <button class="tip-close-btn" aria-label="Close annotation">✕</button>
      </div>
      <h4 class="tip-title">${data.title}</h4>
      <p class="tip-desc">${data.desc}</p>
      <div class="tip-coords">Dimension / Pos: (${data.position.x.toFixed(1)}m, ${data.position.y.toFixed(1)}m, ${data.position.z.toFixed(1)}m)</div>
    `;
    const closeBtn = hotspotTooltip.querySelector(".tip-close-btn");
    if (closeBtn) closeBtn.onclick = hideTooltip;

    hotspotTooltip.style.left = `${Math.min(window.innerWidth - 290, Math.max(20, clientX - 120))}px`;
    hotspotTooltip.style.top = `${Math.max(70, clientY - 140)}px`;
    hotspotTooltip.style.display = "block";
    hotspotTooltip.style.animation = "fadeInScale 200ms ease";
  }

  function hideTooltip() {
    hotspotTooltip.style.display = "none";
  }

  function setSafetyPathVisible(flag) {
    showSafetyPath = Boolean(flag);
    if (safetyPathGroup) safetyPathGroup.visible = showSafetyPath;
    return showSafetyPath;
  }

  function toggleSafetyPath() {
    return setSafetyPathVisible(!showSafetyPath);
  }

  /* ─── Keyboard Controls ─── */
  const keys = {
    KeyW: false, KeyA: false, KeyS: false, KeyD: false,
    ArrowUp: false, ArrowLeft: false, ArrowDown: false, ArrowRight: false
  };

  function onKeyDown(e) { if (e.code in keys) keys[e.code] = true; }
  function onKeyUp(e) { if (e.code in keys) keys[e.code] = false; }
  function onBlur() { for (const k in keys) keys[k] = false; }

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);

  /* ─── Animation Loop ─── */
  const clock = new THREE.Clock();
  const SPEED = 3.2;

  function startAnimationLoop() {
    function animate() {
      if (isDestroyed) return;
      animationFrameId = requestAnimationFrame(animate);

      const delta = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;

      // 1. Hotspot rings pulse and face camera
      hotspotObjects.forEach(hp => {
        const ring = hp.userData.ring;
        if (ring) {
          ring.lookAt(camera.position);
          const s = 1.0 + Math.sin(t * 3.5) * 0.18;
          ring.scale.set(s, s, s);
        }
      });

      // 1b. Animate safe A* corridor navigator pulse inside Playroom
      if (safetyPulseMesh && safetyPathCurve && safetyPathGroup?.visible) {
        const u = (t * 0.16) % 1;
        safetyPathCurve.getPointAt(u, safetyPulseMesh.position);
        const pScale = 0.85 + Math.sin(t * 6.0) * 0.22;
        safetyPulseMesh.scale.set(pScale, pScale, pScale);
      }

      // 2. Cinematic Tour mode
      if (isCinematicTour && !isExploring) {
        tourAngle += delta * 0.28;
        const radius = 5.2;
        camera.position.x = Math.sin(tourAngle) * radius;
        camera.position.z = Math.cos(tourAngle) * radius - 1.2;
        camera.position.y = 2.4 + Math.sin(tourAngle * 2) * 0.4;
        camera.lookAt(0, 1.4, -2.0);
        if (orbitControls) orbitControls.target.set(0, 1.4, -2.0);
      } else if (isExploring && pointerControls && pointerControls.isLocked) {
        // 3. First-Person Movement
        const fwd = Number(keys.KeyW || keys.ArrowUp) - Number(keys.KeyS || keys.ArrowDown);
        const side = Number(keys.KeyD || keys.ArrowRight) - Number(keys.KeyA || keys.ArrowLeft);
        const len = Math.hypot(fwd, side);
        if (len > 0) {
          pointerControls.moveForward((fwd / len) * SPEED * delta);
          pointerControls.moveRight((side / len) * SPEED * delta);
        }
        const bounds = getActiveConfig().bounds;
        camera.position.y = 1.65;
        camera.position.x = THREE.MathUtils.clamp(camera.position.x, -bounds.x, bounds.x);
        camera.position.z = THREE.MathUtils.clamp(camera.position.z, -bounds.z, bounds.z);
      } else if (orbitControls) {
        orbitControls.update();
      }

      // Dynamic light flicker & screen pulse
      if (lampLight) {
        lampLight.intensity = (lightingPreset === "midnight" ? 4.8 : 3.8) +
          Math.sin(t * 1.7) * 0.25 + Math.sin(t * 3.3) * 0.1;
      }
      if (winLight && lightingPreset !== "midnight") {
        winLight.intensity = (lightingPreset === "sunset" ? 3.5 : 6.5) + Math.sin(t * 0.4) * 0.25;
      }

      // Telemetry callback
      if (onTelemetryUpdate && camera) {
        onTelemetryUpdate({
          x: camera.position.x.toFixed(2),
          y: camera.position.y.toFixed(2),
          z: camera.position.z.toFixed(2),
          fov: camera.fov,
          mode: isExploring ? "First-Person" : (isCinematicTour ? "Cinematic Tour" : "Orbit Showcase")
        });
      }

      if (renderer && scene && camera) {
        renderer.render(scene, camera);
      }
    }
    animate();
  }

  /* ─── Atmosphere & Lighting Presets (#090A10 / #FF5A26 / #8E6BFF) ─── */
  function setLightingPreset(preset) {
    lightingPreset = preset;
    const fsLightSpan = fullscreenHud.querySelector(".btn-light-cycle span");

    if (preset === "day") {
      if (currentSpaceId === "playroom") {
        scene.background.set("#f3ede2");
        scene.fog.color.set("#f3ede2");
        sunLight.color.set("#fffaf0");
        sunLight.intensity = 2.65;
        hemiLight.intensity = 1.45;
        fillLight.intensity = 0.35;
        if (winLight) winLight.intensity = 6.5;
        if (fsLightSpan) fsLightSpan.textContent = "Sunlit Playroom";
      } else {
        scene.background.set("#090A10");
        scene.fog.color.set("#090A10");
        sunLight.color.set("#f5f0e8");
        sunLight.intensity = 2.55;
        hemiLight.intensity = 1.15;
        fillLight.intensity = 0.45;
        if (winLight) winLight.intensity = 6.2;
        if (fsLightSpan) fsLightSpan.textContent = "Obsidian Studio";
      }
    } else if (preset === "sunset") {
      scene.background.set("#140D0C");
      scene.fog.color.set("#140D0C");
      sunLight.color.set("#ff5a26");
      sunLight.intensity = 2.3;
      hemiLight.intensity = 0.7;
      fillLight.intensity = 0.4;
      if (winLight) winLight.intensity = 3.8;
      if (fsLightSpan) fsLightSpan.textContent = "Ember Glow";
    } else if (preset === "midnight") {
      scene.background.set("#090814");
      scene.fog.color.set("#090814");
      sunLight.intensity = 0.25;
      hemiLight.intensity = 0.35;
      fillLight.intensity = 0.35;
      if (winLight) winLight.intensity = 0.7;
      if (monitorGlowLight) monitorGlowLight.intensity = 2.6;
      if (fsLightSpan) fsLightSpan.textContent = "Violet Night";
    }
  }

  function cycleLightingPreset() {
    if (lightingPreset === "day") setLightingPreset("sunset");
    else if (lightingPreset === "sunset") setLightingPreset("midnight");
    else setLightingPreset("day");
    return lightingPreset;
  }

  /* ─── Wireframe vs PBR Rendering Mode ─── */
  function toggleWireframeMode() {
    isWireframe = !isWireframe;
    allMeshes.forEach(m => {
      if (m.material) {
        m.material.wireframe = isWireframe;
      }
    });
    const fsMeshSpan = fullscreenHud.querySelector(".btn-wireframe-toggle span");
    if (fsMeshSpan) fsMeshSpan.textContent = isWireframe ? "PBR Textures" : "Wireframe Mesh";
    return isWireframe;
  }

  /* ─── Cinematic Tour ─── */
  function toggleCinematicTour() {
    if (isExploring && pointerControls && pointerControls.isLocked) {
      pointerControls.unlock();
    }
    isCinematicTour = !isCinematicTour;
    if (orbitControls) orbitControls.enabled = !isCinematicTour;
    const tourSpan = fullscreenHud.querySelector(".btn-tour-toggle span");
    if (tourSpan) tourSpan.textContent = isCinematicTour ? "Stop Tour" : "Cinematic Tour";
    return isCinematicTour;
  }

  /* ─── Fullscreen & Viewport Handling ─── */
  let isFullscreen = false;

  function toggleFullscreen() {
    if (!isFullscreen) enterFullscreen();
    else exitFullscreen();
  }

  function enterFullscreen() {
    isFullscreen = true;
    container.classList.add("viewer-is-fullscreen");
    fullscreenHud.style.display = "flex";
    updateFsHudMode(isExploring ? "First-Person" : "Orbit");

    if (container.requestFullscreen) {
      container.requestFullscreen().catch(() => {});
    }
    setTimeout(handleResize, 100);
  }

  function exitFullscreen() {
    isFullscreen = false;
    container.classList.remove("viewer-is-fullscreen");
    fullscreenHud.style.display = "none";

    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    if (pointerControls && pointerControls.isLocked) {
      pointerControls.unlock();
    }
    setTimeout(handleResize, 100);
  }

  const onFullscreenChange = () => {
    if (!document.fullscreenElement && isFullscreen) exitFullscreen();
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);

  // Fullscreen HUD Buttons
  const fsExitBtn = fullscreenHud.querySelector(".btn-fs-exit");
  if (fsExitBtn) fsExitBtn.addEventListener("click", exitFullscreen);

  const fsModeBtn = fullscreenHud.querySelector(".btn-mode-toggle");
  if (fsModeBtn) {
    fsModeBtn.addEventListener("click", () => {
      if (isExploring) {
        if (pointerControls && pointerControls.isLocked) pointerControls.unlock();
      } else {
        enterExplore();
      }
    });
  }

  const fsTourBtn = fullscreenHud.querySelector(".btn-tour-toggle");
  if (fsTourBtn) fsTourBtn.addEventListener("click", toggleCinematicTour);

  const fsWireframeBtn = fullscreenHud.querySelector(".btn-wireframe-toggle");
  if (fsWireframeBtn) fsWireframeBtn.addEventListener("click", toggleWireframeMode);

  const fsLightBtn = fullscreenHud.querySelector(".btn-light-cycle");
  if (fsLightBtn) fsLightBtn.addEventListener("click", cycleLightingPreset);

  function updateFsHudMode(modeName) {
    const span = fullscreenHud.querySelector(".btn-mode-toggle span");
    if (span) span.textContent = modeName;
  }

  function enterExplore() {
    if (!pointerControls) return;
    isCinematicTour = false;
    const cfg = getActiveConfig();
    camera.position.set(0, 1.65, Math.min(4.2, cfg.bounds.z - 0.8));
    camera.lookAt(0, 1.4, -1.5);
    pointerControls.lock();
  }

  function resetCamera() {
    if (pointerControls && pointerControls.isLocked) pointerControls.unlock();
    isCinematicTour = false;
    const initCam = getActiveConfig().defaultCamera;
    camera.position.set(...initCam.pos);
    if (orbitControls) {
      orbitControls.target.set(...initCam.target);
      orbitControls.update();
    }
  }

  function setViewPreset(name) {
    const presets = getActiveConfig().presets;
    const preset = presets.find((p) => p.id === name) || presets[0];
    if (!preset) return;
    if (pointerControls && pointerControls.isLocked) pointerControls.unlock();
    isCinematicTour = false;
    camera.position.set(...preset.pos);
    if (orbitControls) {
      orbitControls.target.set(...preset.target);
      orbitControls.update();
    }
  }

  function focusHotspot(id) {
    const item = HOTSPOTS_DATA.find((h) => h.id === id);
    if (!item) return null;
    if (pointerControls && pointerControls.isLocked) pointerControls.unlock();
    isCinematicTour = false;
    const target = item.position;
    const b = getActiveConfig().bounds;
    camera.position.set(
      THREE.MathUtils.clamp(target.x + 2.2, -b.x, b.x),
      Math.max(1.75, target.y + 0.65),
      THREE.MathUtils.clamp(target.z + 2.8, -b.z, b.z)
    );
    if (orbitControls) {
      orbitControls.target.copy(target);
      orbitControls.update();
    }
    if (onHotspotClick) onHotspotClick(item);
    return item;
  }

  function setCameraFov(fov) {
    if (!camera) return;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  /* ─── Resize Handling ─── */
  function handleResize() {
    if (!container || !renderer || !camera) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }

  const resizeObserver = new ResizeObserver(handleResize);
  resizeObserver.observe(container);

  // Initialize Scene
  initScene();

  // Public Controller API
  return {
    enterExplore,
    resetCamera,
    toggleFullscreen,
    enterFullscreen,
    exitFullscreen,
    setLightingPreset,
    cycleLightingPreset,
    toggleWireframeMode,
    toggleCinematicTour,
    toggleSafetyPath,
    setSafetyPathVisible,
    getSafetyPathVisible: () => showSafetyPath,
    setCameraFov,
    setViewPreset,
    setSpaceType,
    getSpaceConfig: getActiveConfig,
    getPresets: () => getActiveConfig().presets,
    focusHotspot,
    getHotspotsData: () => HOTSPOTS_DATA.map((h) => ({
      id: h.id,
      title: h.title,
      desc: h.desc,
      coords: `(${h.position.x.toFixed(1)}m, ${h.position.y.toFixed(1)}m, ${h.position.z.toFixed(1)}m)`
    })),
    getIsFullscreen: () => isFullscreen,
    getIsExploring: () => isExploring,
    getIsTour: () => isCinematicTour,
    getIsWireframe: () => isWireframe,
    getLightingPreset: () => lightingPreset,
    destroy() {
      isDestroyed = true;
      if (animationFrameId) cancelAnimationFrame(animationFrameId);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      resizeObserver.disconnect();

      if (renderer?.domElement) {
        renderer.domElement.removeEventListener("click", onCanvasClick);
        renderer.domElement.removeEventListener("mousemove", onCanvasMouseMove);
      }
      disposeSceneGroup();

      if (pointerControls && pointerControls.isLocked) pointerControls.unlock();

      if (renderer) {
        renderer.dispose();
        if (renderer.domElement && renderer.domElement.parentNode) {
          renderer.domElement.parentNode.removeChild(renderer.domElement);
        }
      }
      container.innerHTML = "";
    }
  };
}
