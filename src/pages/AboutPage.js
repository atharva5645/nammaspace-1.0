/**
 * AboutPage.js — Namma Space Architecture & Concise System Overview
 */

import { router } from "../router.js";

export function createAboutPage() {
  const container = document.createElement("div");
  container.className = "page-about ns-about-page";

  container.innerHTML = `
    <!-- Dark Green Header Banner -->
    <section class="ns-about-hero">
      <div class="ns-container">
        <div class="ns-about-hero-inner">
          <span class="ns-eyebrow ns-eyebrow--violet">ABOUT NAMMA SPACE</span>
          <h1 class="ns-about-title">
            Spatial intelligence for every indoor environment.
          </h1>
          <p class="ns-about-lead">
            Namma Space reconstructs physical interiors into browser-native 3D digital twins, making spaces searchable, explorable, and navigable without specialized hardware or installs.
          </p>
        </div>
      </div>
    </section>

    <!-- Equivalent 2-Column Overview -->
    <section class="ns-section ns-section--slate">
      <div class="ns-container">
        <div class="ns-about-eq-grid">
          <div class="ns-about-panel">
            <span class="ns-eyebrow ns-eyebrow--violet">PLATFORM MISSION</span>
            <h2 class="ns-h2" style="margin-bottom: 12px;">True 3D scale, native to the open web.</h2>
            <p class="ns-about-p">
              Static photos and floor plans flatten room depth and obscure spatial clearances. Namma Space builds dimension-aware WebGL environments where users can orbit, walk in first-person, inspect points of interest, and compute obstacle-free indoor routes.
            </p>
            <div class="ns-about-actions" style="margin-top: 20px;">
              <a href="/explore" data-route="/explore" class="ns-btn-ember">Launch 3D Explorer ↗</a>
              <a href="/workspace" data-route="/workspace" class="ns-btn-slate-outline">Open Workspace →</a>
            </div>
          </div>

          <div class="ns-about-panel ns-about-panel--stats">
            <span class="ns-eyebrow ns-eyebrow--violet">VERIFIED TWIN METRICS</span>
            <h2 class="ns-h2" style="margin-bottom: 14px;">Core environment specifications.</h2>
            <div class="ns-eq-stats-grid">
              <div class="ns-eq-stat">
                <strong>10m × 10m</strong>
                <span>1:1 Twin Footprint</span>
              </div>
              <div class="ns-eq-stat">
                <strong>3.5m</strong>
                <span>Ceiling Height</span>
              </div>
              <div class="ns-eq-stat">
                <strong>5 POIs</strong>
                <span>3D Scene Markers</span>
              </div>
              <div class="ns-eq-stat">
                <strong>60 FPS</strong>
                <span>WebGL 2.0 Rendering</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 4-Stage Pipeline -->
    <section class="ns-section ns-section--void">
      <div class="ns-container">
        <div class="ns-section-head">
          <div>
            <span class="ns-eyebrow ns-eyebrow--violet">SPATIAL PIPELINE</span>
            <h2 class="ns-h2">Four stages from capture to navigation.</h2>
          </div>
          <p class="ns-head-sub">End-to-end reconstruction and indoor routing workflow.</p>
        </div>

        <div class="ns-about-steps">
          <article class="ns-card">
            <div class="ns-card-top">
              <span class="ns-wf-badge">01</span>
            </div>
            <h3>Multi-View Capture</h3>
            <p>Photograph walls and room features with overlapping coverage using any standard camera.</p>
          </article>

          <article class="ns-card">
            <div class="ns-card-top">
              <span class="ns-wf-badge">02</span>
            </div>
            <h3>Pose Estimation</h3>
            <p>Feature matching aligns viewpoints and solves relative camera geometry in 3D space.</p>
          </article>

          <article class="ns-card">
            <div class="ns-card-top">
              <span class="ns-wf-badge">03</span>
            </div>
            <h3>Mesh Synthesis</h3>
            <p>Watertight geometry and surface materials are calibrated to true 1:1 room dimensions.</p>
          </article>

          <article class="ns-card">
            <div class="ns-card-top">
              <span class="ns-wf-badge">04</span>
            </div>
            <h3>3D &amp; Routing</h3>
            <p>Explore in WebGL at 60 FPS and compute shortest obstacle-aware paths between POIs.</p>
          </article>
        </div>
      </div>
    </section>

    <!-- Equivalent 2-Column Stack & Repository -->
    <section class="ns-section ns-section--slate">
      <div class="ns-container">
        <div class="ns-about-eq-grid">
          <div class="ns-about-card">
            <span class="ns-eyebrow ns-eyebrow--violet">TECHNOLOGY STACK</span>
            <h2 class="ns-h2" style="margin-bottom: 14px;">Built on open web standards.</h2>
            <div class="ns-tech-pills-grid">
              <span>Three.js v0.186</span>
              <span>WebGL 2.0</span>
              <span>ACES Filmic</span>
              <span>PointerLock API</span>
              <span>Computer Vision</span>
              <span>Photogrammetry</span>
              <span>Graph Pathfinding</span>
              <span>Vite Bundler</span>
            </div>
          </div>

          <div class="ns-about-card">
            <span class="ns-eyebrow ns-eyebrow--violet">PROJECT OVERVIEW</span>
            <h2 class="ns-h2" style="margin-bottom: 14px;">Namma Space Platform</h2>
            <div class="ns-about-specs">
              <div class="ns-about-spec">
                <span>Platform</span>
                <strong>NammaSpace Studio</strong>
              </div>
              <div class="ns-about-spec">
                <span>Core Stack</span>
                <strong>Three.js · WebGL 2.0</strong>
              </div>
              <div class="ns-about-spec">
                <span>Delivery</span>
                <strong>Zero-Install Browser</strong>
              </div>
            </div>
            <div class="ns-about-actions" style="margin-top: 18px;">
              <a href="/explore" data-route="/explore" class="ns-btn-ember">
                Launch 3D Viewer ↗
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  `;

  container.querySelectorAll("a[data-route]").forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      router.navigate(link.getAttribute("data-route"));
    });
  });

  return container;
}
