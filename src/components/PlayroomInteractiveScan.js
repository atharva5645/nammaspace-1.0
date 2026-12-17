/**
 * PlayroomInteractiveScan.js
 * Interactive 3DGS Walkthrough & Spatial Zone Inspector for NammaSpace Playroom.
 * Combines real 3DGS video frame scrubbing (drag, click zone, or auto-tour)
 * with live synchronized POI annotations and a 2D floorplan camera-cone minimap.
 */

const VIDEO_SRC = "/public/media/playroom-tour.mp4";
const VIDEO_DURATION_FALLBACK = 19.49;

export const PLAYROOM_SCAN_ZONES = [
  {
    id: "table",
    hotspotId: "table",
    step: "01",
    label: "Kids Table & ABC Mat",
    time: 0.4,
    range: [0, 4.2],
    safety: "94% Open Clearance",
    metric: "EVA Mat · 2.4m × 2.0m",
    mapPos: { x: 118, y: 102, angle: -38 },
    pins: [
      {
        title: "Birch Table & Boombox Toy",
        detail: "Play activity table with red boombox & wooden abacus · Clear height 0.52m",
        tag: "SAFE ACTIVITY ZONE",
        x: 42,
        y: 38
      },
      {
        title: "ABC Foam Puzzle Mat",
        detail: "Interlocking A–Z cushioned EVA tiles · Zero slip hazard",
        tag: "SOFT FLOOR",
        x: 36,
        y: 72
      },
      {
        title: "Red Double-Decker Toy Bus",
        detail: "Floor obstacle tagged in spatial clearance mesh",
        tag: "OBSTACLE TAG",
        x: 65,
        y: 59
      }
    ]
  },
  {
    id: "lounge",
    hotspotId: "lounge",
    step: "02",
    label: "Beanbag & Story Wall",
    time: 5.2,
    range: [4.2, 9.2],
    safety: "Soft Lounge Nook",
    metric: "3 Cushions + Story Shelf",
    mapPos: { x: 64, y: 82, angle: -128 },
    pins: [
      {
        title: "Red Beanbag Lounge",
        detail: "Soft curved reading seat flanked by cloud, lion & sun pillows",
        tag: "SOFT SEATING",
        x: 48,
        y: 74
      },
      {
        title: "Wall Storybook Rack",
        detail: "3-tier child-height shelf · Flush-mounted (0.14m wall projection)",
        tag: "WALL FIXTURE",
        x: 53,
        y: 25
      },
      {
        title: "Sun & Lion Pillows",
        detail: "Corner perimeter padding along window curtain",
        tag: "SOFT EDGE",
        x: 74,
        y: 56
      }
    ]
  },
  {
    id: "desk",
    hotspotId: "desk",
    step: "03",
    label: "Standing Desk & Bookcase",
    time: 10.4,
    range: [9.2, 14.2],
    safety: "Parent Work Bay",
    metric: "Raised 1.05m Standing Height",
    mapPos: { x: 52, y: 38, angle: 132 },
    pins: [
      {
        title: "Standing Workstation Desk",
        detail: "Portrait studio monitor, keyboard & handprint art elevated above reach",
        tag: "ELEVATED ZONE",
        x: 68,
        y: 35
      },
      {
        title: "Built-In White Library",
        detail: "Full-height storage unit with enclosed lower safety doors",
        tag: "STORAGE WALL",
        x: 34,
        y: 44
      }
    ]
  },
  {
    id: "rug",
    hotspotId: "rug",
    step: "04",
    label: "Rainbow Rug & Buggy Bay",
    time: 16.4,
    range: [14.2, 19.6],
    safety: "1.6m Clear Roam Corridor",
    metric: "Pine Timber + Rainbow Rug",
    mapPos: { x: 96, y: 46, angle: 44 },
    pins: [
      {
        title: "Rainbow Striped Play Rug",
        detail: "Wooden ABC puzzle, stacking cups & toy car sorted along corridor edge",
        tag: "PRIMARY PLAY ZONE",
        x: 56,
        y: 52
      },
      {
        title: "Folded Baby Stroller",
        detail: "Parked chassis along cupboard boundary · 1.1m aisle kept clear",
        tag: "PERIMETER CLEARANCE",
        x: 28,
        y: 19
      }
    ]
  }
];

export function createPlayroomScanView(container, options = {}) {
  if (!container) return null;

  const {
    compact = false,
    onSwitchToTwin = null,
    onToggleSafePath = null,
    onClose = null
  } = options;

  let destroyed = false;
  let blobUrl = null;
  let duration = VIDEO_DURATION_FALLBACK;
  let isPlaying = true;
  let playbackRate = 1;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartTime = 0;
  let activePin = null;
  let rafId = null;

  container.innerHTML = `
    <div class="ns-prscan-shell ${compact ? "is-compact" : ""}">
      <video
        id="prScanVideo"
        class="ns-prscan-video"
        src="${VIDEO_SRC}"
        playsinline
        muted
        loop
        autoplay
        preload="auto"
      ></video>

      <div class="ns-prscan-drag-layer" id="prScanDragLayer" title="Drag horizontally to scrub through the 3DGS Playroom walkthrough"></div>

      <!-- Synchronized Zone POI Pins -->
      <div class="ns-prscan-pins" id="prScanPins"></div>

      <!-- Selected Pin Inspector Card -->
      <div class="ns-prscan-pin-card" id="prScanPinCard" style="display:none;"></div>

      <!-- Top HUD -->
      <div class="ns-prscan-top-hud">
        <div class="ns-prscan-status-pill">
          <span class="ns-prscan-live-dot"></span>
          <span id="prScanZoneTitle">3DGS NEURAL WALKTHROUGH · KIDS TABLE</span>
          <span class="ns-prscan-fps-chip">90 FPS CAPTURE</span>
        </div>

        <div class="ns-prscan-top-actions">
          ${onToggleSafePath ? `<button type="button" class="ns-prscan-chip-btn" id="prScanSafePathBtn">✦ Safe A* Route</button>` : ""}
          ${onSwitchToTwin ? `<button type="button" class="ns-prscan-chip-btn is-accent" id="prScanTwinBtn">⬡ Open 3D Twin</button>` : ""}
          ${onClose ? `<button type="button" class="ns-prscan-chip-btn" id="prScanCloseBtn">✕</button>` : ""}
        </div>
      </div>

      <!-- Drag hint -->
      <div class="ns-prscan-drag-hint" id="prScanDragHint">
        ↔ Drag left / right across view to scrub 3DGS camera path · Click pins to inspect
      </div>

      <!-- 2D Floorplan Camera Cone Minimap -->
      <div class="ns-prscan-minimap" aria-label="Playroom Spatial Minimap">
        <div class="ns-prscan-minimap-head">
          <span>FLOOR MAP</span>
          <span id="prScanSafetyChip">SAFE ROAM</span>
        </div>
        <svg viewBox="0 0 160 130" class="ns-prscan-minimap-svg">
          <rect x="6" y="6" width="148" height="118" rx="6" fill="#073125" stroke="#1f6d52" stroke-width="1.2"/>
          <!-- ABC Foam Mat -->
          <rect x="92" y="72" width="54" height="44" rx="4" fill="rgba(195,247,107,0.16)" stroke="#c3f76b" stroke-opacity="0.45" stroke-width="0.9"/>
          <!-- Rainbow Rug -->
          <rect x="62" y="24" width="56" height="42" rx="4" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.28)" stroke-width="0.9"/>
          <!-- Standing Desk & Shelf -->
          <rect x="14" y="14" width="40" height="22" rx="2" fill="rgba(255,255,255,0.16)"/>
          <!-- Beanbag -->
          <circle cx="32" cy="96" r="14" fill="rgba(255,90,38,0.45)" stroke="#ff8b66" stroke-width="1"/>
          <!-- Suggested Obstacle-Free Path -->
          <path d="M 118 102 C 95 92, 82 88, 64 82 C 52 72, 48 54, 52 38 C 66 36, 86 40, 96 46"
                fill="none" stroke="#c3f76b" stroke-width="1.4" stroke-dasharray="3 2.5" stroke-opacity="0.8"/>
          <!-- Live Camera Frustum Cone -->
          <g id="prScanCamCone" transform="translate(118, 102) rotate(-38)">
            <path d="M 0 0 L 22 -12 L 22 12 Z" fill="rgba(195, 247, 107, 0.32)"/>
            <circle cx="0" cy="0" r="4" fill="#c3f76b" stroke="#032d22" stroke-width="1.5"/>
          </g>
          ${PLAYROOM_SCAN_ZONES.map((z) => `
            <g class="ns-prscan-map-node" data-map-zone="${z.id}" style="cursor:pointer;">
              <circle cx="${z.mapPos.x}" cy="${z.mapPos.y}" r="5.5" fill="#032d22" stroke="#c3f76b" stroke-width="1.4"/>
              <text x="${z.mapPos.x}" y="${z.mapPos.y + 2.4}" text-anchor="middle" font-size="6" font-weight="700" fill="#ffffff">${z.step}</text>
            </g>
          `).join("")}
        </svg>
      </div>

      <!-- Bottom Interactive Scrub & Zone Deck -->
      <div class="ns-prscan-bottom-bar">
        <div class="ns-prscan-zones-row">
          ${PLAYROOM_SCAN_ZONES.map((z, idx) => `
            <button type="button" class="ns-prscan-zone-btn ${idx === 0 ? "active" : ""}" data-zone-id="${z.id}">
              <span>${z.step}</span>
              <strong>${z.label}</strong>
            </button>
          `).join("")}
        </div>

        <div class="ns-prscan-controls-row">
          <button type="button" class="ns-prscan-play-btn" id="prScanPlayBtn" aria-label="Play or pause walkthrough">❚❚</button>
          <input type="range" id="prScanRange" class="ns-prscan-range" min="0" max="1000" value="0" aria-label="Scrub Playroom 3DGS timeline"/>
          <span class="ns-prscan-time" id="prScanTimeReadout">0.0s / 19.5s</span>
          <button type="button" class="ns-prscan-speed-btn" id="prScanSpeedBtn">1.0×</button>
        </div>
      </div>
    </div>
  `;

  const video = container.querySelector("#prScanVideo");
  const dragLayer = container.querySelector("#prScanDragLayer");
  const pinsWrap = container.querySelector("#prScanPins");
  const pinCard = container.querySelector("#prScanPinCard");
  const zoneTitle = container.querySelector("#prScanZoneTitle");
  const safetyChip = container.querySelector("#prScanSafetyChip");
  const camCone = container.querySelector("#prScanCamCone");
  const rangeEl = container.querySelector("#prScanRange");
  const timeEl = container.querySelector("#prScanTimeReadout");
  const playBtn = container.querySelector("#prScanPlayBtn");
  const speedBtn = container.querySelector("#prScanSpeedBtn");
  const dragHint = container.querySelector("#prScanDragHint");

  // Buffer video into a Blob URL so frame scrubbing is instant even on local static HTTP servers
  fetch(VIDEO_SRC)
    .then((res) => (res.ok ? res.blob() : null))
    .then((blob) => {
      if (!blob || destroyed || !video) return;
      const t = video.currentTime || 0;
      const wasPlaying = !video.paused;
      blobUrl = URL.createObjectURL(blob);
      video.src = blobUrl;
      video.addEventListener(
        "loadedmetadata",
        () => {
          if (destroyed) return;
          if (Number.isFinite(video.duration) && video.duration > 1) duration = video.duration;
          video.currentTime = Math.min(t, duration - 0.05);
          video.playbackRate = playbackRate;
          if (wasPlaying) video.play().catch(() => {});
        },
        { once: true }
      );
    })
    .catch(() => {});

  video?.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(video.duration) && video.duration > 1) {
      duration = video.duration;
    }
  });

  function getZoneForTime(t) {
    return PLAYROOM_SCAN_ZONES.find((z) => t >= z.range[0] && t < z.range[1]) || PLAYROOM_SCAN_ZONES[0];
  }

  let currentZoneId = "";

  function renderPinsForZone(zone) {
    if (!pinsWrap) return;
    if (currentZoneId === zone.id) return;
    currentZoneId = zone.id;
    activePin = null;
    if (pinCard) pinCard.style.display = "none";

    pinsWrap.innerHTML = zone.pins
      .map(
        (p, i) => `
      <button
        type="button"
        class="ns-prscan-pin"
        data-pin-idx="${i}"
        style="left:${p.x}%; top:${p.y}%;"
        title="${p.title}"
      >
        <span class="ns-prscan-pin-pulse"></span>
        <span class="ns-prscan-pin-label">${p.title}</span>
      </button>
    `
      )
      .join("");

    pinsWrap.querySelectorAll(".ns-prscan-pin").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const idx = Number(btn.getAttribute("data-pin-idx"));
        const p = zone.pins[idx];
        if (!p) return;
        activePin = p;
        setPlayingState(false);
        pinsWrap.querySelectorAll(".ns-prscan-pin").forEach((b) => b.classList.remove("is-selected"));
        btn.classList.add("is-selected");
        if (pinCard) {
          pinCard.innerHTML = `
            <div class="ns-prscan-pin-card-head">
              <span>${p.tag}</span>
              <button type="button" id="prScanPinClose" aria-label="Close pin detail">✕</button>
            </div>
            <h4>${p.title}</h4>
            <p>${p.detail}</p>
            ${
              onSwitchToTwin
                ? `<button type="button" class="ns-prscan-pin-jump" id="prScanPinJump">Inspect "${zone.label}" in 3D Twin ↗</button>`
                : ""
            }
          `;
          pinCard.style.display = "block";
          pinCard.querySelector("#prScanPinClose")?.addEventListener("click", () => {
            pinCard.style.display = "none";
            pinsWrap.querySelectorAll(".ns-prscan-pin").forEach((b) => b.classList.remove("is-selected"));
          });
          pinCard.querySelector("#prScanPinJump")?.addEventListener("click", () => {
            onSwitchToTwin(zone.hotspotId);
          });
        }
      });
    });
  }

  function interpolateCameraPose(t) {
    const pct = Math.max(0, Math.min(1, t / Math.max(1, duration)));
    const zones = PLAYROOM_SCAN_ZONES;
    const f = pct * (zones.length - 1);
    const i0 = Math.min(zones.length - 1, Math.floor(f));
    const i1 = Math.min(zones.length - 1, i0 + 1);
    const alpha = f - i0;
    const a = zones[i0].mapPos;
    const b = zones[i1].mapPos;
    const x = a.x + (b.x - a.x) * alpha;
    const y = a.y + (b.y - a.y) * alpha;
    const angle = a.angle + (b.angle - a.angle) * alpha;
    return { x, y, angle };
  }

  function syncUi() {
    if (destroyed || !video) return;
    const t = video.currentTime || 0;
    const dur = Number.isFinite(video.duration) && video.duration > 1 ? video.duration : duration;
    duration = dur;

    if (rangeEl && !isDragging) {
      rangeEl.value = String(Math.round((t / dur) * 1000));
    }
    if (timeEl) {
      timeEl.textContent = `${t.toFixed(1)}s / ${dur.toFixed(1)}s`;
    }

    const zone = getZoneForTime(t);
    if (zoneTitle) zoneTitle.textContent = `3DGS NEURAL SCAN · ${zone.step} ${zone.label.toUpperCase()}`;
    if (safetyChip) safetyChip.textContent = zone.safety.toUpperCase();

    container.querySelectorAll(".ns-prscan-zone-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-zone-id") === zone.id);
    });

    if (camCone) {
      const pose = interpolateCameraPose(t);
      camCone.setAttribute("transform", `translate(${pose.x.toFixed(1)}, ${pose.y.toFixed(1)}) rotate(${pose.angle.toFixed(1)})`);
    }

    renderPinsForZone(zone);
    rafId = requestAnimationFrame(syncUi);
  }

  function setPlayingState(play) {
    isPlaying = play;
    if (playBtn) playBtn.textContent = play ? "❚❚" : "▶";
    if (!video) return;
    if (play) {
      video.playbackRate = playbackRate;
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }

  function seekTo(sec) {
    if (!video) return;
    const wrapped = ((sec % duration) + duration) % duration;
    video.currentTime = Math.min(Math.max(0, wrapped), Math.max(0.1, duration - 0.04));
  }

  // Pointer drag scrubbing (makes video scrub horizontally like orbiting 3D frames)
  const onPointerDown = (e) => {
    isDragging = true;
    dragStartX = e.clientX;
    dragStartTime = video ? video.currentTime : 0;
    if (dragLayer) dragLayer.classList.add("is-grabbing");
    if (dragHint) dragHint.style.opacity = "0";
    setPlayingState(false);
    dragLayer?.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e) => {
    if (!isDragging || !dragLayer) return;
    const width = Math.max(320, dragLayer.clientWidth || 640);
    const dx = e.clientX - dragStartX;
    const deltaSeconds = (dx / width) * duration * 0.9;
    seekTo(dragStartTime + deltaSeconds);
  };

  const onPointerUp = (e) => {
    if (!isDragging) return;
    isDragging = false;
    if (dragLayer) dragLayer.classList.remove("is-grabbing");
    try {
      dragLayer?.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  dragLayer?.addEventListener("pointerdown", onPointerDown);
  dragLayer?.addEventListener("pointermove", onPointerMove);
  dragLayer?.addEventListener("pointerup", onPointerUp);
  dragLayer?.addEventListener("pointercancel", onPointerUp);

  rangeEl?.addEventListener("input", () => {
    setPlayingState(false);
    const ratio = Number(rangeEl.value) / 1000;
    seekTo(ratio * duration);
  });

  playBtn?.addEventListener("click", () => {
    setPlayingState(!isPlaying);
  });

  speedBtn?.addEventListener("click", () => {
    playbackRate = playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 0.5 : 1;
    speedBtn.textContent = `${playbackRate.toFixed(1)}×`;
    if (video) video.playbackRate = playbackRate;
  });

  container.querySelectorAll(".ns-prscan-zone-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const z = PLAYROOM_SCAN_ZONES.find((item) => item.id === btn.getAttribute("data-zone-id"));
      if (!z) return;
      seekTo(z.time);
      setPlayingState(true);
    });
  });

  container.querySelectorAll("[data-map-zone]").forEach((node) => {
    node.addEventListener("click", () => {
      const z = PLAYROOM_SCAN_ZONES.find((item) => item.id === node.getAttribute("data-map-zone"));
      if (!z) return;
      seekTo(z.time);
    });
  });

  container.querySelector("#prScanTwinBtn")?.addEventListener("click", () => {
    if (onSwitchToTwin) onSwitchToTwin(null);
  });

  container.querySelector("#prScanSafePathBtn")?.addEventListener("click", () => {
    if (onToggleSafePath) onToggleSafePath();
  });

  container.querySelector("#prScanCloseBtn")?.addEventListener("click", () => {
    if (onClose) onClose();
  });

  // Start playback and HUD sync loop
  setPlayingState(true);
  rafId = requestAnimationFrame(syncUi);

  return {
    jumpToZone(zoneId) {
      const z = PLAYROOM_SCAN_ZONES.find((item) => item.id === zoneId);
      if (z) seekTo(z.time);
    },
    destroy() {
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;
      }
      container.innerHTML = "";
    }
  };
}
