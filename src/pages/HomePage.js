/**
 * HomePage.js — NammaSpace Warm Linen & Terracotta Workbench (Exact nammaspace-1-0.onrender.com layout)
 * Replaces the rotating 3D wireframe preview with the horizontal Auditorium Hall / Playroom / Mall showcase.
 */

import { router } from "../router.js";
import { createSpaceViewer, SPACES_CATALOG } from "../viewer.js";
import { createSpatialParticleField } from "../effects.js";
import { createPlayroomScanView } from "../components/PlayroomInteractiveScan.js";

const RENDER_DEMO_BASE = "https://nammaspace-1-0.onrender.com/?view=demo&scene=";
const SAVED_PROJECTS_KEY = "ns_saved_projects_v1";

const HERO_SLIDES = [
  {
    id: "auditorium",
    badge: "01 · AUDITORIUM HALL",
    projectNote: "SAC Auditorium — 13 interactive POIs & obstacle-free A* stage routing.",
    image: "/public/images/spaces/auditorium.jpg"
  },
  {
    id: "playroom",
    badge: "02 · PLAYROOM STUDIO",
    projectNote: "Playroom Studio — interactive 3DGS walkthrough, room-scale WebGL twin & A* safe routing.",
    image: "/public/images/spaces/playroom.jpg"
  },
  {
    id: "mall",
    badge: "03 · SHOPPING MALL",
    projectNote: "Retail Atrium & Concourse — multi-level escalator & aisle navigation.",
    image: "/public/images/spaces/mall.jpg"
  }
];

const FEATURED_SPACES = [
  {
    id: "auditorium",
    title: "Auditorium Hall",
    subtitle: "Performances, conferences, and large assemblies",
    renderScene: "sac-auditorium",
    dimensions: "14m × 16m · 13 POIs",
    image: "/public/images/spaces/auditorium.jpg"
  },
  {
    id: "playroom",
    title: "Playroom",
    subtitle: "Kids table, ABC mat, reading corner & rainbow play rug",
    renderScene: "playroom",
    dimensions: "8m × 8m · 3D Twin + 3DGS",
    image: "/public/images/spaces/playroom.jpg"
  },
  {
    id: "mall",
    title: "Shopping Mall",
    subtitle: "Retail, entertainment, and commercial hubs",
    renderScene: "supermarket-001",
    dimensions: "16m × 18m · Multi-Level",
    image: "/public/images/spaces/mall.jpg"
  }
];

const VISUAL_CAPABILITIES = [
  {
    tag: "01 · CAPTURE",
    title: "Precision Wireframe",
    metric: "1:1 Scale",
    desc: "Anchor corners, walls & ceiling clearance from photos.",
    svg: `
      <svg viewBox="0 0 64 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M32 6L54 16V34L32 44L10 34V16L32 6Z" stroke="#1B4332" stroke-width="1.8" stroke-dasharray="3 2"/>
        <path d="M32 6V24M32 24L54 16M32 24L10 16M32 24V44" stroke="#2D6A4F" stroke-width="1.4"/>
        <circle cx="32" cy="6" r="2.6" fill="#1B4332"/>
        <circle cx="54" cy="16" r="2.6" fill="#1B4332"/>
        <circle cx="10" cy="16" r="2.6" fill="#1B4332"/>
      </svg>
    `
  },
  {
    tag: "02 · RECONSTRUCT",
    title: "Solid 3D Twin",
    metric: "WebGL 2.0",
    desc: "Browser-native meshes calibrated for 60 FPS exploration.",
    svg: `
      <svg viewBox="0 0 64 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M32 6L54 16V34L32 44V24L10 16L32 6Z" fill="#E9F2EC" stroke="#1B4332" stroke-width="1.6"/>
        <path d="M10 16L32 24V44L10 34V16Z" fill="#D4E6DA" stroke="#1B4332" stroke-width="1.6"/>
        <path d="M32 24L54 16V34L32 44V24Z" fill="#B7D7C2" stroke="#1B4332" stroke-width="1.6"/>
      </svg>
    `
  },
  {
    tag: "03 · ANNOTATE",
    title: "Spatial POIs",
    metric: "Clickable Pins",
    desc: "Inspect stages, kiosks, entrances & zones inline.",
    svg: `
      <svg viewBox="0 0 64 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <ellipse cx="32" cy="37" rx="20" ry="6" fill="#E9F2EC" stroke="#2D6A4F" stroke-width="1.4"/>
        <path d="M32 10C25.9 10 21 14.9 21 21C21 29.2 32 37 32 37C32 37 43 29.2 43 21C43 14.9 38.1 10 32 10Z" fill="#1B4332"/>
        <circle cx="32" cy="20.5" r="4" fill="#FFFFFF"/>
      </svg>
    `
  },
  {
    tag: "04 · NAVIGATE",
    title: "Obstacle Routing",
    metric: "Shortest A*",
    desc: "Compute collision-free indoor paths across rooms.",
    svg: `
      <svg viewBox="0 0 64 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <rect x="10" y="9" width="44" height="30" rx="5" fill="#F8FAF9" stroke="#CBD5E1" stroke-width="1.4"/>
        <rect x="24" y="16" width="12" height="10" rx="2" fill="#E2E8F0" stroke="#64748B" stroke-width="1.2"/>
        <path d="M16 33L22 33L42 15L48 15" stroke="#1B4332" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="3 2"/>
        <circle cx="16" cy="33" r="3.2" fill="#2D6A4F"/>
        <circle cx="48" cy="15" r="3.2" fill="#A9643D"/>
      </svg>
    `
  }
];

const SIDES = [
  { id: "side_a", label: "Side A · Front", hint: "Wide wall shot" },
  { id: "side_b", label: "Side B · Right", hint: "Corner overlap" },
  { id: "side_c", label: "Side C · Back", hint: "Opposite wall" },
  { id: "side_d", label: "Side D · Left", hint: "Closing sweep" }
];

function getSavedProjects() {
  try {
    const raw = localStorage.getItem(SAVED_PROJECTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveProjectRecord(proj) {
  try {
    const list = getSavedProjects();
    list.unshift(proj);
    localStorage.setItem(SAVED_PROJECTS_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    // ignore storage errors
  }
}

export function createHomePage() {
  const container = document.createElement("div");
  container.className = "ns-workbench";

  let step = 0; // 0 = Project, 1 = Capture, 2 = Dimensions
  let selectedSpace = "auditorium";
  let scenarioSpace = "auditorium";
  let slideIdx = 0;
  let slideTimer = null;
  let slidePaused = false;
  let submittedDraft = null;
  let scenarioViewer = null;
  let scenarioScanView = null;
  let playroomSubMode = "twin"; // "twin" | "scan"
  let scenarioObserver = null;
  let particleField = null;
  const formState = {
    projectName: "",
    roomName: "Room 1",
    units: "m",
    sideUploads: { side_a: [], side_b: [], side_c: [], side_d: [] },
    floorPlanName: "",
    plyName: "",
    anchorLength: "4.2",
    ceilingHeight: "3.2",
    endpointA: "Corner A",
    endpointB: "Corner B"
  };

  function openDemoViewer(spaceId = selectedSpace) {
    try {
      sessionStorage.setItem("ns_explore_space", spaceId);
    } catch {
      // ignore
    }
    router.navigate("/explore");
  }

  function render() {
    const unitLabel = formState.units === "ft" ? "ft" : "m";
    const totalUploaded = Object.values(formState.sideUploads).reduce((sum, arr) => sum + arr.length, 0);

    const activeSlide = HERO_SLIDES[slideIdx] || HERO_SLIDES[0];

    container.innerHTML = `
      <!-- ══════════ STARTING HERO BANNER (Balanced 2-Column Visual Deck + Copy) ══════════ -->
      <section class="ns-ev-hero" id="heroSlideSection" aria-label="NammaSpace Hero">
        <svg class="ns-ev-contours" viewBox="0 0 1440 520" fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" aria-hidden="true">
          <path d="M-80 420C220 260 540 480 860 300C1140 140 1320 220 1520 110" stroke="rgba(181, 228, 140, 0.08)" stroke-width="1.5"/>
          <path d="M-60 220C280 80 610 340 940 170C1190 40 1360 150 1520 60" stroke="rgba(255, 255, 255, 0.06)" stroke-width="1.2"/>
          <circle cx="240" cy="280" r="190" stroke="rgba(181, 228, 140, 0.06)" stroke-width="1"/>
          <circle cx="1210" cy="290" r="175" stroke="rgba(181, 228, 140, 0.07)" stroke-width="1"/>
        </svg>

        <div class="ns-ev-hero-inner">
          <!-- Left Column: Expanded Venue Preview Card & Switcher Tabs -->
          <div class="ns-ev-left">
            <div class="ns-ev-slide-deck">
              <div class="ns-ev-space-shot ns-ev-space-shot--slide" data-open-space="${activeSlide.id}" role="button" tabindex="0" title="Open ${activeSlide.badge} in 3D Demo Viewer">
                <img id="evSlideImg" src="${activeSlide.image}" alt="${activeSlide.badge}" />
                <span class="ns-ev-shot-label" id="evSlideShotLabel">${activeSlide.badge}</span>
              </div>

              <!-- Slide Switcher Pills -->
              <div class="ns-ev-slide-tabs" role="tablist" aria-label="Featured Project Slides">
                ${HERO_SLIDES.map((sl, i) => `
                  <button
                    type="button"
                    class="ns-ev-slide-tab ${i === slideIdx ? "active" : ""}"
                    data-hero-slide="${i}"
                    role="tab"
                    aria-selected="${i === slideIdx}"
                  >
                    ${sl.id === "auditorium" ? "01 Auditorium" : sl.id === "playroom" ? "02 Playroom" : "03 Mall"}
                  </button>
                `).join("")}
              </div>
            </div>
          </div>

          <!-- Right Column: Spatial Engine Identity, Headline & CTAs -->
          <div class="ns-ev-center">
            <span class="ns-ev-eyebrow">NAMMASPACE · 3D SPATIAL TWIN ENGINE</span>
            <h1 class="ns-ev-h1">
              Turn Spaces <span class="ns-ev-accent">Into</span><br/>
              Interactive<br/>
              <span class="ns-ev-accent">3D Digital Twins.</span>
            </h1>
            <p class="ns-ev-lead" id="evSlideNote">
              ${activeSlide.projectNote}
            </p>
            <div class="ns-ev-btn-row">
              <button type="button" id="evHeroLaunchBtn" class="ns-ev-cta">
                Open 3D Twin <span>↗</span>
              </button>
              <a href="#eco-venues" id="evHeroExploreBtn" class="ns-ev-cta-ghost">
                3 Venues ↓
              </a>
            </div>
          </div>
        </div>
      </section>

      <!-- ══════════ INDOOR ECOSYSTEM SHOWCASE (Auditorium Hall · Playroom · Shopping Mall) ══════════ -->
      <section class="ns-eco-hero-banner" id="eco-venues" aria-label="Indoor Ecosystem Venues">
        <div class="ns-eco-banner-head">
          <div class="ns-eyebrow">INDOOR ECOSYSTEM</div>
          <h2 class="ns-eco-banner-h2">
            Every Space.<br/>
            <span>One Connected Future.</span>
          </h2>
          <p class="ns-eco-banner-lead">
            Select a reconstructed venue to inspect in interactive 3D.
          </p>
        </div>

        <div class="ns-eco-banner-stage">
          <div class="ns-eco-banner-grid" role="list">
            ${FEATURED_SPACES.map((sp) => `
              <article class="ns-eco-banner-card ${sp.id === selectedSpace ? "active" : ""}" role="listitem">
                <button
                  type="button"
                  class="ns-eco-banner-btn"
                  data-open-space="${sp.id}"
                  aria-label="Open ${sp.title} in 3D Demo Viewer"
                >
                  <div class="ns-eco-banner-img-wrap">
                    <img src="${sp.image}" alt="${sp.title} — ${sp.subtitle}" loading="eager" />
                  </div>
                  <div class="ns-eco-banner-rail-node" aria-hidden="true"></div>
                  <h3>${sp.title}</h3>
                  <p>${sp.subtitle}</p>
                  <div class="ns-eco-card-foot">
                    <span class="ns-eco-dim-chip">${sp.dimensions}</span>
                    <span class="ns-eco-open-chip">Explore 3D ↗</span>
                  </div>
                </button>
              </article>
            `).join("")}
          </div>
          <div class="ns-eco-banner-track" aria-hidden="true">
            <span class="ns-eco-banner-dashes"></span>
          </div>
        </div>
      </section>

      <!-- ══════════ CORE CAPABILITIES (EV Infra White B5 Band) ══════════ -->
      <section class="ns-visual-caps" id="visual-caps" aria-label="Core Capabilities">
        <div class="ns-ev-sec-head">
          <p class="ns-ev-sec-eyebrow">CORE CAPABILITIES</p>
          <h2 class="ns-ev-sec-h2">Map Smarter.<br/><span>Navigate Everywhere.</span></h2>
        </div>

        <div class="ns-visual-caps-grid">
          ${VISUAL_CAPABILITIES.map((cap) => `
            <article class="ns-visual-cap-card">
              <div class="ns-visual-cap-bay">
                <div class="ns-visual-cap-top">
                  <span class="ns-visual-cap-tag">${cap.tag}</span>
                  <span class="ns-visual-cap-metric">${cap.metric}</span>
                </div>
                <div class="ns-visual-cap-art">${cap.svg}</div>
              </div>
              <div class="ns-visual-cap-body">
                <h3>${cap.title}</h3>
                <p>${cap.desc}</p>
              </div>
            </article>
          `).join("")}
        </div>
      </section>

      <!-- ══════════ INTERACTIVE MULTI-SPACE 3D SCENARIOS (EV Infra k5 Band) ══════════ -->
      <section class="ns-scenarios-sec" id="scenarios" aria-label="Interactive 3D Scenarios">
        <div class="ns-scenarios-inner">
          <div class="ns-ev-sec-head">
            <p class="ns-ev-sec-eyebrow">3D SPATIAL SCENARIOS</p>
            <h2 class="ns-ev-sec-h2">One Platform, <span>Multiple Venues</span></h2>
          </div>

          <div class="ns-scenarios-grid">
            <div class="ns-scenarios-viewport-card">
              <div class="ns-scenarios-vp-head">
                <span class="ns-scenarios-vp-badge" id="scenarioVpBadge">● AUDITORIUM HALL · LIVE 3D</span>
                <div class="ns-scenarios-vp-actions">
                  <div class="ns-pr-mode-pills" id="scenarioPrModes" style="display:none;">
                    <button type="button" class="ns-pr-mode-pill active" data-pr-mode="twin">⬡ 3D Twin</button>
                    <button type="button" class="ns-pr-mode-pill" data-pr-mode="scan">✦ 3DGS Scrub</button>
                    <button type="button" class="ns-pr-mode-pill is-on" id="scenarioPrSafeBtn" title="Toggle obstacle-free A* floor corridor">↱ Safe Path</button>
                  </div>
                  <button type="button" id="scenarioFullBtn" class="ns-scenarios-full-btn">Fullscreen ↗</button>
                </div>
              </div>
              <div id="homeScenario3DHost" class="ns-scenarios-3d-host"></div>
              <div id="homeScenarioScanHost" class="ns-scenarios-scan-host" style="display:none;"></div>
            </div>

            <div class="ns-scenarios-cards" role="tablist" aria-label="Select 3D Scenario">
              ${FEATURED_SPACES.map((sp) => `
                <button
                  type="button"
                  class="ns-scenario-card ${sp.id === scenarioSpace ? "active" : ""}"
                  data-scenario-id="${sp.id}"
                  role="tab"
                  aria-selected="${sp.id === scenarioSpace}"
                >
                  <div class="ns-scenario-thumb">
                    <img src="${sp.image}" alt="${sp.title}" loading="lazy" />
                  </div>
                  <div class="ns-scenario-copy">
                    <div class="ns-scenario-title-row">
                      <strong>${sp.title}</strong>
                      <span class="ns-eco-dim-chip">${sp.dimensions}</span>
                    </div>
                    <p>${sp.subtitle}</p>
                  </div>
                  <span class="ns-scenario-arrow">→</span>
                </button>
              `).join("")}
            </div>
          </div>
        </div>
      </section>

      <div class="ns-workbench-layout" id="workbench-intake">
        <!-- ══════════ LEFT COLUMN: COMPACT VISUAL CAPTURE WORKSPACE ══════════ -->
        <section class="ns-intake-main">
          <div class="ns-eyebrow">SPATIAL WORKSPACE</div>
          <h1>Build a measured 3D model.</h1>
          <p class="ns-intro">
            Upload wall captures and lock real-world metric scale in 3 quick visual steps.
          </p>

          <!-- Live Demo Strip -->
          <div class="ns-hero-demo-bar" id="heroDemoBar" role="button" tabindex="0">
            <div class="ns-hero-demo-bar-left">
              <span class="ns-hero-demo-bar-badge">LIVE DEMO</span>
              <div class="ns-hero-demo-bar-text">
                Want to explore the 3D room viewer right now?
                <span>Walk through Auditorium Hall, Playroom &amp; Mall 3D scans with interactive FPS walking &amp; orbit controls.</span>
              </div>
            </div>
            <button type="button" class="ns-hero-demo-btn" id="heroOpenDemoBtn">Open Demo Room ↗</button>
          </div>

          <div id="workbenchWizardHost"></div>
        </section>

        <!-- ══════════ RIGHT COLUMN: VISUAL 3-STAGE PIPELINE + LIVE DEMO LAUNCHER ══════════ -->
        <aside class="ns-side-panel">
          <div class="ns-preview-card ns-visual-stage-card">
            <div class="ns-preview-top">
              <span>3-STAGE SPATIAL PIPELINE</span>
              <span class="ns-beta-pill">VISUAL WORKFLOW</span>
            </div>

            <div class="ns-stage-visual-grid">
              <div class="ns-stage-visual-tile active">
                <span class="ns-stage-tile-num">01</span>
                <svg viewBox="0 0 80 56" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                  <path d="M40 6L68 18V40L40 52L12 40V18L40 6Z" stroke="#14563E" stroke-width="1.8" stroke-dasharray="3 2"/>
                  <path d="M40 6V28M40 28L68 18M40 28L12 18M40 28V52" stroke="#2D6A4F" stroke-width="1.3"/>
                  <circle cx="40" cy="28" r="3" fill="#14563E"/>
                </svg>
                <strong>Wireframe</strong>
                <small>Scale &amp; bounds</small>
              </div>

              <div class="ns-stage-visual-tile">
                <span class="ns-stage-tile-num">02</span>
                <svg viewBox="0 0 80 56" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                  <path d="M40 6L68 18V40L40 52V28L12 18L40 6Z" fill="#E9F2EC" stroke="#14563E" stroke-width="1.6"/>
                  <path d="M12 18L40 28V52L12 40V18Z" fill="#D4E6DA" stroke="#14563E" stroke-width="1.6"/>
                  <path d="M40 28L68 18V40L40 52V28Z" fill="#B7D7C2" stroke="#14563E" stroke-width="1.6"/>
                </svg>
                <strong>Solid Twin</strong>
                <small>Surface meshes</small>
              </div>

              <div class="ns-stage-visual-tile">
                <span class="ns-stage-tile-num">03</span>
                <svg viewBox="0 0 80 56" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                  <rect x="14" y="10" width="52" height="36" rx="6" fill="#F8FAF9" stroke="#CBD5E1" stroke-width="1.5"/>
                  <path d="M22 38L36 22L48 30L58 18" stroke="#14563E" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="3 2"/>
                  <circle cx="22" cy="38" r="3.5" fill="#2D6A4F"/>
                  <circle cx="58" cy="18" r="3.5" fill="#A9643D"/>
                </svg>
                <strong>POIs &amp; Routes</strong>
                <small>A* navigation</small>
              </div>
            </div>

            <div class="ns-preview-caption">
              <strong>Explore Live Reconstructed Spaces</strong>
              <span>Interactive Auditorium Hall, Playroom &amp; Shopping Mall 3D views</span>
              <div class="ns-preview-launch-overlay">
                <button type="button" class="ns-card-launch-btn" id="sideLaunchBtn">
                  Launch 3D Demo Viewer ↗
                </button>
              </div>
            </div>
          </div>

          <div class="ns-trust-note" style="margin-top: 12px;">
            <span>◈</span>
            <p>
              <strong>Human-approved stages ·</strong> Review wireframe dimensions before mesh generation.
            </p>
          </div>
        </aside>
      </div>

      <!-- ══════════ FINALE CTA WITH FLOWING WAVE PARTICLES (EV Infra $5 Band) ══════════ -->
      <section class="ns-ev-finale" id="spatial-field" aria-label="Launch NammaSpace 3D Platform">
        <div id="spatialParticleHost" class="ns-particle-canvas"></div>
        <div class="ns-ev-finale-inner">
          <h2>
            Map Tomorrow’s<br/>
            <span>Indoor Spaces Today.</span>
          </h2>
          <p>
            Turn auditoriums, playrooms, and retail hubs into interactive, obstacle-free 3D twins.
          </p>
          <button type="button" id="finaleLaunchBtn" class="ns-ev-cta">
            Launch NammaSpace <span>↗</span>
          </button>
        </div>
      </section>
    `;

    renderWizard();
    bindPageEvents();
    mountParticles();
    setupScenarioViewer();
  }

  function renderWizard() {
    const host = container.querySelector("#workbenchWizardHost");
    if (!host) return;
    const unitLabel = formState.units === "ft" ? "ft" : "m";
    const totalUploaded = Object.values(formState.sideUploads).reduce((sum, arr) => sum + arr.length, 0);

    host.innerHTML = `
      <!-- 3-Step Stepper -->
      <nav class="ns-stepper" aria-label="Project setup progress">
        ${["Project", "Capture", "Dimensions"].map((label, idx) => `
          <button
            type="button"
            class="ns-step ${idx === step && !submittedDraft ? "active" : ""} ${idx < step || submittedDraft ? "complete" : ""}"
            data-jump-step="${idx}"
          >
            <span>${idx < step || submittedDraft ? "✓" : `0${idx + 1}`}</span>
            ${label}
          </button>
        `).join("")}
      </nav>

      ${
        submittedDraft
          ? `
            <section class="ns-draft-state" aria-live="polite">
              <div class="ns-draft-icon">✓</div>
              <div class="ns-eyebrow">CAPTURE PREFLIGHT READY</div>
              <h2>${escapeHtml(submittedDraft.projectName)} is ready for 3D review</h2>
              <p>
                Your capture setup is saved locally with calibrated scale anchors (${escapeHtml(submittedDraft.anchorLength)} ${escapeHtml(submittedDraft.units)}).
              </p>
              <div class="ns-draft-summary">
                <span>Room / area</span><strong>${escapeHtml(submittedDraft.roomName)}</strong>
                <span>Scale anchor</span><strong>${escapeHtml(submittedDraft.anchorLength)} ${escapeHtml(submittedDraft.units)} (${escapeHtml(submittedDraft.endpointA)} ↔ ${escapeHtml(submittedDraft.endpointB)})</strong>
                <span>Ceiling height</span><strong>${escapeHtml(submittedDraft.ceilingHeight)} ${escapeHtml(submittedDraft.units)}</strong>
                <span>Uploaded photos</span><strong>${submittedDraft.photoCount} files attached</strong>
              </div>
              <div class="ns-form-actions">
                <button type="button" class="ns-secondary-button" id="resetIntakeBtn">+ Start another project</button>
                <button type="button" class="ns-primary-button" id="launchAfterSubmitBtn">Open 3D Demo Viewer ↗</button>
              </div>
            </section>
          `
          : `
            <form class="ns-form-panel" id="intakeForm" novalidate>
              ${
                step === 0
                  ? `
                    <div class="ns-section-heading">
                      <div>
                        <h2>Name your project</h2>
                        <p>Start with a project name and area unit.</p>
                      </div>
                      <span class="ns-required-note">1 field required</span>
                    </div>

                    <div class="ns-field-label">
                      <label for="projectNameInput">Project name <span class="ns-req-star">*</span></label>
                      <input type="text" id="projectNameInput" value="${escapeHtml(formState.projectName)}" placeholder="e.g. Green Street renovation" required />
                    </div>

                    <div class="ns-fields-two">
                      <div class="ns-field-label">
                        <label for="roomNameInput">Room or area</label>
                        <input type="text" id="roomNameInput" value="${escapeHtml(formState.roomName)}" placeholder="Room 1" />
                      </div>
                      <div class="ns-field-label">
                        <label for="unitsSelect">Measurement units</label>
                        <select id="unitsSelect">
                          <option value="m" ${formState.units === "m" ? "selected" : ""}>Metric — metres (m)</option>
                          <option value="ft" ${formState.units === "ft" ? "selected" : ""}>Imperial — feet (ft)</option>
                        </select>
                      </div>
                    </div>
                  `
                  : step === 1
                    ? `
                      <div class="ns-section-heading">
                        <div>
                          <h2>Upload room captures</h2>
                          <p>Add photos from each wall direction.</p>
                        </div>
                        <span class="ns-required-note">${totalUploaded} photo(s) queued</span>
                      </div>

                      <div class="ns-side-upload-grid">
                        ${SIDES.map((s) => {
                          const count = formState.sideUploads[s.id].length;
                          return `
                            <label class="ns-side-upload ${count > 0 ? "has-files" : ""}">
                              <input type="file" accept="image/*" multiple data-upload-side="${s.id}" hidden />
                              <span class="ns-side-upload-icon">${count > 0 ? count : "+"}</span>
                              <strong>${s.label}</strong>
                              <small>${count > 0 ? `${count} selected` : s.hint}</small>
                            </label>
                          `;
                        }).join("")}
                      </div>

                      <div class="ns-optional-capture-grid">
                        <label class="ns-optional-capture">
                          <input type="file" accept="image/*,.pdf" id="floorPlanInput" hidden />
                          <span>📐</span>
                          <div>
                            <strong>Optional floor sketch</strong>
                            <small>${formState.floorPlanName ? escapeHtml(formState.floorPlanName) : "PNG, JPG or PDF"}</small>
                          </div>
                        </label>
                        <label class="ns-optional-capture">
                          <input type="file" accept=".ply,.splat,.spz" id="plyCloudInput" hidden />
                          <span>☁️</span>
                          <div>
                            <strong>Optional point cloud</strong>
                            <small>${formState.plyName ? escapeHtml(formState.plyName) : "Depth .PLY evidence"}</small>
                          </div>
                        </label>
                      </div>
                    `
                    : `
                      <div class="ns-section-heading">
                        <div>
                          <h2>Anchor real-world dimensions</h2>
                          <p>Lock metric scale with one known span and ceiling height.</p>
                        </div>
                        <span class="ns-required-note">Scale calibration</span>
                      </div>

                      <div class="ns-fields-two">
                        <div class="ns-field-label">
                          <label for="anchorLenInput">Known span (${unitLabel})</label>
                          <div class="ns-input-unit">
                            <input type="number" step="0.1" min="0.5" id="anchorLenInput" value="${escapeHtml(formState.anchorLength)}" />
                            <span>${unitLabel}</span>
                          </div>
                        </div>
                        <div class="ns-field-label">
                          <label for="ceilingHeightInput">Ceiling height (${unitLabel})</label>
                          <div class="ns-input-unit">
                            <input type="number" step="0.1" min="1.5" id="ceilingHeightInput" value="${escapeHtml(formState.ceilingHeight)}" />
                            <span>${unitLabel}</span>
                          </div>
                        </div>
                      </div>

                      <div class="ns-fields-two">
                        <div class="ns-field-label">
                          <label for="endpointAInput">Point A label</label>
                          <input type="text" id="endpointAInput" value="${escapeHtml(formState.endpointA)}" />
                        </div>
                        <div class="ns-field-label">
                          <label for="endpointBInput">Point B label</label>
                          <input type="text" id="endpointBInput" value="${escapeHtml(formState.endpointB)}" />
                        </div>
                      </div>
                    `
              }

              <div id="intakeError" class="ns-submit-error" style="display: none;" role="alert"></div>

              <div class="ns-form-actions">
                ${
                  step > 0
                    ? `<button type="button" class="ns-secondary-button" id="stepBackBtn">← Back</button>`
                    : `<span class="ns-encrypted-note">Secure project upload</span>`
                }
                ${
                  step < 2
                    ? `<button type="button" class="ns-primary-button ${step === 0 && !formState.projectName.trim() ? "is-muted" : ""}" id="stepNextBtn">Continue →</button>`
                    : `<button type="submit" class="ns-primary-button" id="stepSubmitBtn">Create Spatial Draft →</button>`
                }
              </div>
            </form>
          `
      }
    `;
    bindWizardEvents(host);
  }

  function setupScenarioViewer() {
    const vpHost = container.querySelector("#homeScenario3DHost");
    if (!vpHost) return;

    const mountViewer = () => {
      if (scenarioViewer) return;
      scenarioViewer = createSpaceViewer(vpHost, {
        spaceType: scenarioSpace,
        autoStartOrbit: true,
        showHotspots: true
      });
    };

    if (typeof IntersectionObserver !== "undefined") {
      scenarioObserver = new IntersectionObserver((entries) => {
        if (entries[0]?.isIntersecting) {
          mountViewer();
          scenarioObserver?.disconnect();
        }
      }, { rootMargin: "220px" });
      scenarioObserver.observe(vpHost);
    } else {
      mountViewer();
    }
  }

  function setPlayroomScenarioMode(mode, focusHotspotId = null) {
    playroomSubMode = mode;
    const host3d = container.querySelector("#homeScenario3DHost");
    const hostScan = container.querySelector("#homeScenarioScanHost");
    const badge = container.querySelector("#scenarioVpBadge");
    const safeBtn = container.querySelector("#scenarioPrSafeBtn");

    container.querySelectorAll("[data-pr-mode]").forEach((p) => {
      p.classList.toggle("active", p.dataset.prMode === mode);
    });
    if (safeBtn) safeBtn.style.display = mode === "twin" ? "inline-flex" : "none";

    if (mode === "scan" && scenarioSpace === "playroom") {
      if (host3d) host3d.style.display = "none";
      if (hostScan) {
        hostScan.style.display = "block";
        if (!scenarioScanView) {
          scenarioScanView = createPlayroomScanView(hostScan, {
            compact: true,
            onSwitchToTwin: (hid) => setPlayroomScenarioMode("twin", hid)
          });
        }
      }
      if (badge) badge.textContent = "● PLAYROOM · 3DGS DRAG-SCRUB SCAN";
    } else {
      if (scenarioScanView) {
        scenarioScanView.destroy();
        scenarioScanView = null;
      }
      if (hostScan) hostScan.style.display = "none";
      if (host3d) host3d.style.display = "block";
      if (!scenarioViewer && host3d) {
        scenarioViewer = createSpaceViewer(host3d, {
          spaceType: scenarioSpace,
          autoStartOrbit: true,
          showHotspots: true
        });
      }
      if (focusHotspotId && scenarioViewer?.focusHotspot) {
        scenarioViewer.focusHotspot(focusHotspotId);
      }
      const cfg = SPACES_CATALOG[scenarioSpace];
      if (badge && cfg) badge.textContent = `● ${cfg.label.toUpperCase()} · LIVE 3D`;
    }
  }

  function mountParticles() {
    if (particleField) {
      particleField.destroy?.();
      particleField = null;
    }
    const host = container.querySelector("#spatialParticleHost");
    if (host) {
      particleField = createSpatialParticleField(host, { theme: "evinfra" });
    }
  }

  function setSlide(idx) {
    slideIdx = ((idx % HERO_SLIDES.length) + HERO_SLIDES.length) % HERO_SLIDES.length;
    const sl = HERO_SLIDES[slideIdx];
    selectedSpace = sl.id;

    const imgEl = container.querySelector("#evSlideImg");
    const shotLabel = container.querySelector("#evSlideShotLabel");
    const noteEl = container.querySelector("#evSlideNote");
    const shotBtn = container.querySelector(".ns-ev-space-shot--slide");

    if (imgEl) imgEl.src = sl.image;
    if (shotLabel) shotLabel.textContent = sl.badge;
    if (noteEl) noteEl.textContent = sl.projectNote;
    if (shotBtn) shotBtn.setAttribute("data-open-space", sl.id);

    container.querySelectorAll("[data-hero-slide]").forEach((btn, i) => {
      const active = i === slideIdx;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
  }

  function startSlideTimer() {
    if (slideTimer) clearInterval(slideTimer);
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    slideTimer = setInterval(() => {
      if (!slidePaused) setSlide(slideIdx + 1);
    }, 4500);
  }

  function bindPageEvents() {
    container.querySelector("#evHeroLaunchBtn")?.addEventListener("click", () => openDemoViewer(selectedSpace));
    container.querySelector("#finaleLaunchBtn")?.addEventListener("click", () => openDemoViewer(selectedSpace));
    container.querySelector("#scenarioFullBtn")?.addEventListener("click", () => openDemoViewer(scenarioSpace));
    container.querySelector("#evHeroExploreBtn")?.addEventListener("click", (e) => {
      e.preventDefault();
      container.querySelector("#eco-venues")?.scrollIntoView({ behavior: "smooth" });
    });

    const heroSec = container.querySelector("#heroSlideSection");
    heroSec?.addEventListener("mouseenter", () => { slidePaused = true; });
    heroSec?.addEventListener("mouseleave", () => { slidePaused = false; });

    container.querySelectorAll("[data-hero-slide]").forEach((btn) => {
      btn.addEventListener("click", () => setSlide(Number(btn.dataset.heroSlide)));
    });

    container.querySelectorAll("[data-scenario-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextId = btn.dataset.scenarioId || "auditorium";
        scenarioSpace = nextId;
        selectedSpace = nextId;
        container.querySelectorAll("[data-scenario-id]").forEach((b) => {
          const on = b.dataset.scenarioId === nextId;
          b.classList.toggle("active", on);
          b.setAttribute("aria-selected", String(on));
        });
        const prModes = container.querySelector("#scenarioPrModes");
        if (prModes) prModes.style.display = nextId === "playroom" ? "inline-flex" : "none";

        if (nextId !== "playroom") {
          setPlayroomScenarioMode("twin");
        } else {
          // Default Playroom selection opens the live 3D Twin while keeping 3DGS Scrub one click away
          setPlayroomScenarioMode(playroomSubMode);
        }

        const badge = container.querySelector("#scenarioVpBadge");
        const cfg = SPACES_CATALOG[nextId];
        if (badge && cfg && !(nextId === "playroom" && playroomSubMode === "scan")) {
          badge.textContent = `● ${cfg.label.toUpperCase()} · LIVE 3D`;
        }
        if (!scenarioViewer) {
          const vpHost = container.querySelector("#homeScenario3DHost");
          if (vpHost) scenarioViewer = createSpaceViewer(vpHost, { spaceType: nextId, autoStartOrbit: true, showHotspots: true });
        } else {
          scenarioViewer.setSpaceType(nextId);
        }
      });
    });

    container.querySelectorAll("[data-pr-mode]").forEach((pill) => {
      pill.addEventListener("click", () => {
        setPlayroomScenarioMode(pill.dataset.prMode || "twin");
      });
    });

    const prSafeBtn = container.querySelector("#scenarioPrSafeBtn");
    prSafeBtn?.addEventListener("click", () => {
      if (!scenarioViewer?.toggleSafetyPath) return;
      const visible = scenarioViewer.toggleSafetyPath();
      prSafeBtn.classList.toggle("is-on", visible);
    });

    container.querySelector("#heroDemoBar")?.addEventListener("click", () => openDemoViewer(selectedSpace));
    container.querySelector("#heroOpenDemoBtn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      openDemoViewer(selectedSpace);
    });
    container.querySelector("#sideLaunchBtn")?.addEventListener("click", () => openDemoViewer(selectedSpace));

    container.querySelectorAll("[data-open-space]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedSpace = btn.dataset.openSpace || "auditorium";
        openDemoViewer(selectedSpace);
      });
    });
  }

  function bindWizardEvents(host) {
    host.querySelectorAll("[data-jump-step]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetIdx = Number(btn.dataset.jumpStep);
        if (submittedDraft) submittedDraft = null;
        if (targetIdx === 0 || formState.projectName.trim()) {
          step = targetIdx;
          renderWizard();
        }
      });
    });

    const projInput = host.querySelector("#projectNameInput");
    const roomInput = host.querySelector("#roomNameInput");
    const unitSel = host.querySelector("#unitsSelect");
    const nextBtn = host.querySelector("#stepNextBtn");

    projInput?.addEventListener("input", () => {
      formState.projectName = projInput.value;
      if (nextBtn) nextBtn.classList.toggle("is-muted", !formState.projectName.trim());
    });
    roomInput?.addEventListener("input", () => { formState.roomName = roomInput.value; });
    unitSel?.addEventListener("change", () => { formState.units = unitSel.value; });

    host.querySelectorAll("[data-upload-side]").forEach((input) => {
      input.addEventListener("change", () => {
        const sideId = input.dataset.uploadSide;
        formState.sideUploads[sideId] = Array.from(input.files || []).map((f) => f.name);
        renderWizard();
      });
    });

    host.querySelector("#floorPlanInput")?.addEventListener("change", (e) => {
      formState.floorPlanName = e.target.files?.[0]?.name || "";
      renderWizard();
    });
    host.querySelector("#plyCloudInput")?.addEventListener("change", (e) => {
      formState.plyName = e.target.files?.[0]?.name || "";
      renderWizard();
    });

    host.querySelector("#anchorLenInput")?.addEventListener("input", (e) => { formState.anchorLength = e.target.value; });
    host.querySelector("#ceilingHeightInput")?.addEventListener("input", (e) => { formState.ceilingHeight = e.target.value; });
    host.querySelector("#endpointAInput")?.addEventListener("input", (e) => { formState.endpointA = e.target.value; });
    host.querySelector("#endpointBInput")?.addEventListener("input", (e) => { formState.endpointB = e.target.value; });

    host.querySelector("#stepBackBtn")?.addEventListener("click", () => {
      step = Math.max(0, step - 1);
      renderWizard();
    });

    nextBtn?.addEventListener("click", () => {
      const errEl = host.querySelector("#intakeError");
      if (step === 0 && !formState.projectName.trim()) {
        if (errEl) {
          errEl.textContent = "Please enter a project name to continue.";
          errEl.style.display = "block";
        }
        projInput?.focus();
        return;
      }
      step = Math.min(2, step + 1);
      renderWizard();
    });

    host.querySelector("#intakeForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const total = Object.values(formState.sideUploads).reduce((s, a) => s + a.length, 0);
      submittedDraft = {
        id: "proj_" + Date.now(),
        projectName: formState.projectName.trim() || "Untitled Space",
        roomName: formState.roomName.trim() || "Room 1",
        units: formState.units,
        anchorLength: formState.anchorLength || "4.2",
        ceilingHeight: formState.ceilingHeight || "3.2",
        endpointA: formState.endpointA || "Corner A",
        endpointB: formState.endpointB || "Corner B",
        photoCount: total,
        createdAt: new Date().toISOString()
      };
      saveProjectRecord(submittedDraft);
      renderWizard();
    });

    host.querySelector("#resetIntakeBtn")?.addEventListener("click", () => {
      submittedDraft = null;
      step = 0;
      formState.projectName = "";
      renderWizard();
    });
    host.querySelector("#launchAfterSubmitBtn")?.addEventListener("click", () => openDemoViewer(selectedSpace));
  }

  render();
  startSlideTimer();

  return {
    element: container,
    destroy() {
      if (slideTimer) clearInterval(slideTimer);
      scenarioObserver?.disconnect();
      scenarioScanView?.destroy?.();
      scenarioViewer?.destroy?.();
      particleField?.destroy?.();
    }
  };
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str).replace(/[&<>'"]/g, (tag) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;"
  }[tag] || tag));
}
