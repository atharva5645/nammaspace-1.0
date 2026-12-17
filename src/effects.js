/**
 * effects.js — Spatial Particle Animations, Scroll Reveals, and Hero 3D Preview
 */

import * as THREE from "three";

export function initParticles(canvas, options = {}) {
  if (!canvas) return { destroy: () => {} };
  const ctx = canvas.getContext("2d");
  if (!ctx) return { destroy: () => {} };

  const isGlobal = Boolean(options.global);
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isCompact = window.innerWidth < 768;
  const PARTICLE_COUNT = isGlobal ? (isCompact ? 16 : 28) : (isCompact ? 14 : 24);

  const PALETTE = [
    "27, 67, 50",    // forest emerald #1b4332
    "45, 106, 79",   // sage emerald #2d6a4f
    "100, 116, 139", // cool slate #64748b
    "169, 100, 61"   // subtle warm accent
  ];

  let W = 0;
  let H = 0;
  let dpr = 1;
  let animId = 0;
  let destroyed = false;
  let isInView = true;
  let isTabActive = !document.hidden;

  const targetParallax = { x: 0, y: 0 };
  const currentParallax = { x: 0, y: 0 };
  const particles = [];

  const rand = (min, max) => Math.random() * (max - min) + min;

  function seedParticles(width, height) {
    particles.length = 0;
    const sw = Math.max(width, 320);
    const sh = Math.max(height, 320);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const color = PALETTE[i % PALETTE.length];
      const depth = rand(0.35, 1.0);
      particles.push({
        x: rand(0, sw),
        y: rand(0, sh),
        vx: rand(-0.06, 0.06),
        vy: rand(-0.14, -0.03),
        r: rand(0.65, 1.45),
        a: rand(0.11, 0.34),
        depth,
        phase: rand(0, Math.PI * 2),
        color
      });
    }
  }

  function resize() {
    if (destroyed) return;
    const host = isGlobal ? null : canvas.parentElement;
    const nextW = (host && host.clientWidth) || window.innerWidth;
    const nextH = (host && host.clientHeight) || window.innerHeight;
    if (!nextW || !nextH) return;

    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const prevW = W;
    const prevH = H;
    W = nextW;
    H = nextH;

    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!particles.length) {
      seedParticles(W, H);
    } else if (prevW > 0 && prevH > 0) {
      const sx = W / prevW;
      const sy = H / prevH;
      for (let i = 0; i < particles.length; i++) {
        particles[i].x *= sx;
        particles[i].y *= sy;
      }
    }
  }

  resize();
  seedParticles(W || window.innerWidth, H || window.innerHeight);

  const pointerTarget = isGlobal ? window : (canvas.parentElement || canvas);
  const updateParallax = (clientX, clientY) => {
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    targetParallax.x = ((clientX / vw) - 0.5) * 14;
    targetParallax.y = ((clientY / vh) - 0.5) * 10;
  };
  const onPointerMove = (e) => updateParallax(e.clientX, e.clientY);
  const onTouchMove = (e) => {
    const t = e.touches && e.touches[0];
    if (t) updateParallax(t.clientX, t.clientY);
  };
  const onPointerLeave = () => {
    targetParallax.x = 0;
    targetParallax.y = 0;
  };

  pointerTarget.addEventListener("pointermove", onPointerMove, { passive: true });
  pointerTarget.addEventListener("touchmove", onTouchMove, { passive: true });
  (isGlobal ? document : pointerTarget).addEventListener("mouseleave", onPointerLeave, { passive: true });
  window.addEventListener("resize", resize);

  const ro = !isGlobal && typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(canvas.parentElement || canvas);

  const io = !isGlobal && typeof IntersectionObserver !== "undefined"
    ? new IntersectionObserver(
        (entries) => {
          isInView = entries[0]?.isIntersecting ?? true;
        },
        { threshold: 0.01 }
      )
    : null;
  if (io) io.observe(canvas.parentElement || canvas);

  const onVis = () => {
    isTabActive = !document.hidden;
  };
  document.addEventListener("visibilitychange", onVis);

  const initRaf = requestAnimationFrame(resize);

  let tick = 0;
  function renderFrame() {
    if (!W || !H) return;
    ctx.clearRect(0, 0, W, H);
    tick += 0.01;

    currentParallax.x += (targetParallax.x - currentParallax.x) * 0.04;
    currentParallax.y += (targetParallax.y - currentParallax.y) * 0.04;

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (!reduced) {
        p.x += p.vx + Math.sin(tick * 0.7 + p.phase) * 0.04;
        p.y += p.vy;

        if (p.x < -10) p.x = W + 10;
        if (p.x > W + 10) p.x = -10;
        if (p.y < -10) p.y = H + 10;
        if (p.y > H + 10) p.y = -10;
      }

      const px = p.x + currentParallax.x * p.depth;
      const py = p.y + currentParallax.y * p.depth;
      const pulse = reduced ? p.a : p.a * (0.72 + 0.28 * Math.sin(tick * 1.1 + p.phase));

      // Delicate atmospheric mote glow + pinpoint core (no spiderweb clutter)
      ctx.beginPath();
      ctx.arc(px, py, p.r * 2.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${p.color}, ${(pulse * 0.14).toFixed(3)})`;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(px, py, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${p.color}, ${pulse.toFixed(3)})`;
      ctx.fill();
    }
  }

  function loop() {
    if (destroyed) return;
    animId = requestAnimationFrame(loop);
    if (!isInView || !isTabActive) return;
    renderFrame();
  }

  renderFrame();
  if (!reduced) loop();

  return {
    destroy() {
      destroyed = true;
      cancelAnimationFrame(initRaf);
      if (animId) cancelAnimationFrame(animId);
      ro?.disconnect();
      io?.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      pointerTarget.removeEventListener("pointermove", onPointerMove);
      pointerTarget.removeEventListener("touchmove", onTouchMove);
      (isGlobal ? document : pointerTarget).removeEventListener("mouseleave", onPointerLeave);
      window.removeEventListener("resize", resize);
    }
  };
}

export function initScrollReveals(root) {
  if (!root) return { destroy: () => {} };
  const els = Array.from(root.querySelectorAll(".ns-reveal"));
  if (!els.length) return { destroy: () => {} };

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced || typeof IntersectionObserver === "undefined") {
    els.forEach((el) => el.classList.add("is-visible"));
    return { destroy: () => {} };
  }

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.08 }
  );

  els.forEach((el) => io.observe(el));
  return {
    destroy() {
      io.disconnect();
    }
  };
}

/**
 * Lightweight Dark Green, Ivory & Yellow 3D Indoor Hero Environment with Clickable POI Markers
 */
export function createHeroSpatialPreview(container, onSelectPoi) {
  if (!container) return { destroy: () => {}, selectPoi: () => {} };

  const POIS = [
    { id: "living", label: "Living Workspace", metric: "Central 3D Room View", pos: new THREE.Vector3(0, 0.65, 0.2) },
    { id: "work", label: "Workstation Rig", metric: "Desk & Display Zone", pos: new THREE.Vector3(-1.45, 0.9, -1.1) },
    { id: "lounge", label: "Lounge Suite", metric: "Seating & Daylight Zone", pos: new THREE.Vector3(1.5, 0.85, -0.9) },
    { id: "corridor", label: "Entryway", metric: "Walkable Route Node", pos: new THREE.Vector3(0.2, 0.7, -1.9) }
  ];

  let renderer, scene, camera, rafId = 0, destroyed = false;
  let dragging = false, userInteracted = false, lastX = 0, rotY = -0.68, targetRotY = -0.52;
  let isInView = true, isTabActive = !document.hidden;
  const poiMeshes = [];
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();

  try {
    const w = container.clientWidth || 1100;
    const h = container.clientHeight || 620;
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    scene = new THREE.Scene();

    camera = new THREE.PerspectiveCamera(40, w / h, 0.1, 45);
    // Start slightly pulled back for a smooth initial camera entrance
    const startCamY = reduced ? 3.55 : 4.35;
    const startCamZ = reduced ? 5.65 : 7.15;
    const restCamY = 3.55;
    const restCamZ = 5.65;
    camera.position.set(0, startCamY, startCamZ);
    camera.lookAt(0, 0.42, -0.25);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.setClearColor(0x000000, 0);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const amb = new THREE.AmbientLight(0xf5f0e8, 0.85);
    scene.add(amb);
    const dir = new THREE.DirectionalLight(0xf5f0e8, 1.3);
    dir.position.set(5, 8, 6);
    scene.add(dir);
    const rim = new THREE.DirectionalLight(0x8e6bff, 0.5);
    rim.position.set(-5, 3, -4);
    scene.add(rim);

    const rootGroup = new THREE.Group();
    if (!reduced) {
      rootGroup.scale.setScalar(0.95);
    }
    scene.add(rootGroup);

    // Architectural grid & Deep Obsidian floor slab
    const grid = new THREE.GridHelper(6.4, 16, 0x222638, 0x11131c);
    grid.position.y = 0.01;
    rootGroup.add(grid);

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(5.6, 0.12, 4.8),
      new THREE.MeshStandardMaterial({ color: 0x1c1f2e, roughness: 0.82 })
    );
    floor.position.y = -0.06;
    rootGroup.add(floor);

    // Warm Alabaster & Deep Obsidian architectural blocks
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xf5f0e8, roughness: 0.85 });
    const blockSlate = new THREE.MeshStandardMaterial({ color: 0x11131c, roughness: 0.65 });
    const blockVoid = new THREE.MeshStandardMaterial({ color: 0x090a10, roughness: 0.7 });
    const blockMid = new THREE.MeshStandardMaterial({ color: 0x2a2e42, roughness: 0.75 });

    const addPart = (geo, mat, x, y, z) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      rootGroup.add(m);
      return m;
    };

    addPart(new THREE.BoxGeometry(5.6, 1.65, 0.12), wallMat, 0, 0.825, -2.34);
    addPart(new THREE.BoxGeometry(0.12, 1.65, 4.8), wallMat, -2.74, 0.825, 0);
    addPart(new THREE.BoxGeometry(1.7, 1.15, 0.1), blockMid, -0.9, 0.575, -0.55);
    addPart(new THREE.BoxGeometry(0.1, 1.15, 1.6), blockMid, 0.85, 0.575, -1.25);
    addPart(new THREE.BoxGeometry(1.3, 0.42, 0.65), blockVoid, -1.5, 0.21, -1.1);
    addPart(new THREE.BoxGeometry(1.4, 0.38, 0.72), blockSlate, 1.55, 0.19, -0.9);
    addPart(new THREE.BoxGeometry(0.9, 0.24, 0.9), blockSlate, 0.0, 0.12, 0.4);

    // Electric Violet wireframe spatial scan cage
    const cageEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(5.6, 1.65, 4.8));
    const cage = new THREE.LineSegments(cageEdges, new THREE.LineBasicMaterial({ color: 0x8e6bff, transparent: true, opacity: 0.42 }));
    cage.position.y = 0.825;
    rootGroup.add(cage);

    // Ember Orange route polyline on floor
    const routePts = [
      new THREE.Vector3(-1.5, 0.04, 1.4),
      new THREE.Vector3(0.0, 0.04, 0.4),
      new THREE.Vector3(0.2, 0.04, -1.4),
      new THREE.Vector3(1.5, 0.04, -0.9)
    ];
    const routeGeo = new THREE.BufferGeometry().setFromPoints(routePts);
    const routeLine = new THREE.Line(routeGeo, new THREE.LineBasicMaterial({ color: 0xff5a26 }));
    rootGroup.add(routeLine);

    // Clickable Ember Orange & Electric Violet POI markers
    POIS.forEach((p, idx) => {
      const markerGroup = new THREE.Group();
      markerGroup.position.copy(p.pos);

      const core = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 16, 16),
        new THREE.MeshBasicMaterial({ color: idx === 0 ? 0xff5a26 : 0x8e6bff })
      );
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.16, 0.22, 24),
        new THREE.MeshBasicMaterial({ color: 0xf5f0e8, side: THREE.DoubleSide, transparent: true, opacity: idx === 0 ? 0.95 : 0.45 })
      );
      ring.rotation.x = -Math.PI / 2;
      markerGroup.add(core, ring);
      markerGroup.userData = { poi: p, core, ring };
      rootGroup.add(markerGroup);
      poiMeshes.push(markerGroup);
    });

    const onDown = (e) => {
      dragging = true;
      userInteracted = true;
      lastX = e.clientX;
    };
    const onMove = (e) => {
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      if (dragging) {
        targetRotY += (e.clientX - lastX) * 0.008;
        lastX = e.clientX;
      } else {
        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects(poiMeshes, true);
        renderer.domElement.style.cursor = hits.length ? "pointer" : "grab";
      }
    };
    const onUp = () => { dragging = false; };
    const onClick = (e) => {
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(poiMeshes, true);
      if (hits.length) {
        let obj = hits[0].object;
        while (obj.parent && !obj.userData?.poi) obj = obj.parent;
        if (obj.userData?.poi && onSelectPoi) {
          userInteracted = true;
          highlightPoi(obj.userData.poi.id);
          onSelectPoi(obj.userData.poi);
        }
      }
    };

    function highlightPoi(id) {
      poiMeshes.forEach((mg) => {
        const active = mg.userData.poi.id === id;
        mg.userData.core.material.color.setHex(active ? 0xff5a26 : 0x8e6bff);
        mg.userData.ring.material.opacity = active ? 0.95 : 0.4;
      });
    }

    renderer.domElement.style.touchAction = "pan-y";
    renderer.domElement.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    renderer.domElement.addEventListener("click", onClick);

    const updateSize = () => {
      if (!container || !renderer || destroyed) return;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (!cw || !ch) return;
      camera.fov = cw < 560 ? 50 : cw < 900 ? 44 : 40;
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
      renderer.setSize(cw, ch);
    };
    updateSize();

    const ro = new ResizeObserver(updateSize);
    ro.observe(container);

    const io = new IntersectionObserver(
      (entries) => { isInView = entries[0]?.isIntersecting ?? true; },
      { threshold: 0.02 }
    );
    io.observe(container);

    const onVis = () => { isTabActive = !document.hidden; };
    document.addEventListener("visibilitychange", onVis);

    const clock = new THREE.Clock();

    const animate = () => {
      if (destroyed) return;
      rafId = requestAnimationFrame(animate);
      if (!isInView || !isTabActive) return;

      const t = clock.getElapsedTime();

      // Smooth initial camera & scale entrance that yields immediately if user interacts
      if (!reduced) {
        const currentScale = rootGroup.scale.x;
        if (currentScale < 0.999) {
          rootGroup.scale.setScalar(currentScale + (1 - currentScale) * 0.08);
        }
        if (!userInteracted) {
          camera.position.y += (restCamY - camera.position.y) * 0.045;
          camera.position.z += (restCamZ - camera.position.z) * 0.045;
          camera.lookAt(0, 0.42, -0.25);
        }
      }

      if (!dragging && !reduced) {
        targetRotY += 0.0018;
      }
      rotY += (targetRotY - rotY) * 0.08;
      rootGroup.rotation.y = rotY;

      poiMeshes.forEach((mg, i) => {
        const s = 1 + Math.sin(t * 2.8 + i) * 0.14;
        mg.userData.ring.scale.set(s, s, s);
      });

      renderer.render(scene, camera);
    };
    animate();

    return {
      selectPoi(id) {
        const p = POIS.find((item) => item.id === id);
        if (p) {
          highlightPoi(p.id);
          if (onSelectPoi) onSelectPoi(p);
        }
      },
      destroy() {
        destroyed = true;
        cancelAnimationFrame(rafId);
        ro.disconnect();
        io.disconnect();
        document.removeEventListener("visibilitychange", onVis);
        renderer.domElement.removeEventListener("pointerdown", onDown);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        renderer.domElement.removeEventListener("click", onClick);
        renderer.dispose();
        container.innerHTML = "";
      }
    };
  } catch {
    return { destroy: () => {}, selectPoi: () => {} };
  }
}


/**
 * Cinematic Three.js Spatial Particle Field & Interconnected Anchor Network
 * Uses BufferGeometry, Points + custom ShaderMaterial, and dynamic LineSegments.
 */
export function createSpatialParticleField(container, options = {}) {
  if (!container) return { destroy: () => {} };

  const theme = options.theme || "dark";
  const isLinen = theme === "linen";
  const isEvInfra = theme === "evinfra";
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isCompact = window.innerWidth < 768 || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);
  const PARTICLE_COUNT = isCompact ? 760 : 1400;
  const ANCHOR_COUNT = isCompact ? 16 : 26;
  const MAX_SEGMENTS = (ANCHOR_COUNT * (ANCHOR_COUNT - 1)) / 2;
  const CONNECT_DIST = 4.2;

  let renderer, scene, camera, pointsGeo, pointsMat, linesGeo, linesMat;
  let rafId = 0, initRaf = 0, destroyed = false;
  let isInView = true, isTabActive = !document.hidden;

  try {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || 520;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    scene = new THREE.Scene();

    camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 80);
    camera.position.set(0, 1.0, 16.0);
    camera.lookAt(0, 0, 0);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h);
    renderer.setClearColor(0x000000, 0);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    // ─── 1. Particle Cloud (BufferGeometry + Points Shader) ───
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const colors = new Float32Array(PARTICLE_COUNT * 3);
    const sizes = new Float32Array(PARTICLE_COUNT);
    const phases = new Float32Array(PARTICLE_COUNT);

    const palette = isLinen
      ? [
          new THREE.Color("#1b4332"), // deep forest
          new THREE.Color("#2d6a4f"), // emerald green
          new THREE.Color("#40916c"), // bright sage
          new THREE.Color("#475569"), // clean slate
          new THREE.Color("#a9643d")  // warm copper highlight
        ]
      : isEvInfra
        ? [
            new THREE.Color("#c3f76b"), // chartreuse lime highlight
            new THREE.Color("#95d5b2"), // mint sage glow
            new THREE.Color("#14563e"), // forest emerald
            new THREE.Color("#d5e2da"), // soft pale mist
            new THREE.Color("#b5e48c")  // bright emerald lime
          ]
        : [
            new THREE.Color("#8E6BFF"), // electric violet
            new THREE.Color("#A98FFF"), // soft violet glow
            new THREE.Color("#FF5A26"), // ember orange
            new THREE.Color("#F5F0E8"), // warm alabaster
            new THREE.Color("#FF7A4D")  // warm ember highlight
          ];

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      // Blend flowing spatial wave ribbon + volumetric indoor field
      const isRibbon = i < PARTICLE_COUNT * 0.64;
      let x, y, z;
      if (isRibbon) {
        const u = (i / (PARTICLE_COUNT * 0.64)) * Math.PI * 4 - Math.PI * 2;
        const spread = (Math.random() - 0.5) * 4.4;
        x = (u / (Math.PI * 2)) * 18.0 + (Math.random() - 0.5) * 1.5;
        y = Math.sin(u * 0.9) * 2.5 + Math.cos(u * 0.45) * 1.15 + spread * 0.55;
        z = Math.cos(u * 0.75) * 4.2 + (Math.random() - 0.5) * 5.2;
      } else {
        x = (Math.random() - 0.5) * 34;
        y = (Math.random() - 0.5) * 12;
        z = (Math.random() - 0.5) * 15 - 1.5;
      }

      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;

      const r = Math.random();
      const col = r < 0.54
        ? palette[Math.floor(Math.random() * 3)]
        : r < 0.82
          ? palette[3]
          : palette[4];

      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;

      sizes[i] = 1.2 + Math.random() * 2.2;
      phases[i] = Math.random() * Math.PI * 2;
    }

    pointsGeo = new THREE.BufferGeometry();
    pointsGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    pointsGeo.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    pointsGeo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    pointsGeo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));

    const uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: dpr },
      uMouse: { value: new THREE.Vector3(0, 0, 0) },
      uHover: { value: 0 },
      uReduced: { value: reduced ? 1.0 : 0.0 }
    };

    pointsMat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: isLinen ? THREE.NormalBlending : THREE.AdditiveBlending,
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aPhase;
        uniform float uTime;
        uniform float uPixelRatio;
        uniform vec3 uMouse;
        uniform float uHover;
        uniform float uReduced;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vColor = aColor;
          vec3 pos = position;

          float t = uTime * (1.0 - uReduced * 0.92);
          float wave1 = sin(pos.x * 0.25 + t * 0.65 + aPhase) * 0.72;
          float wave2 = cos(pos.z * 0.28 + t * 0.48 + aPhase * 0.7) * 0.62;
          pos.y += wave1 + wave2 * 0.65;
          pos.x += sin(pos.y * 0.35 + t * 0.4 + aPhase) * 0.34;
          pos.z += cos(pos.x * 0.22 + t * 0.36 + aPhase) * 0.4;

          // Smooth mouse/touch spatial ripple displacement
          vec3 toMouse = pos - uMouse;
          float d = length(toMouse.xy);
          float influence = smoothstep(6.0, 0.0, d) * uHover * (1.0 - uReduced);
          pos += normalize(toMouse + vec3(0.001, 0.001, 0.0)) * influence * 1.45;
          pos.z += influence * 1.1;

          vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
          gl_Position = projectionMatrix * mvPosition;

          float depth = max(4.0, -mvPosition.z);
          gl_PointSize = clamp(aSize * uPixelRatio * (22.0 / depth), 1.4, 14.0);
          vAlpha = clamp(1.05 - depth / 30.0 + influence * 0.2, 0.2, 0.74);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          float dist = length(gl_PointCoord - vec2(0.5));
          if (dist > 0.5) discard;
          float glow = exp(-dist * 5.2);
          float core = smoothstep(0.36, 0.0, dist) * 0.58;
          float alpha = clamp((glow * 0.65 + core) * vAlpha, 0.0, 1.0);
          gl_FragColor = vec4(vColor, alpha);
        }
      `
    });

    const particlePoints = new THREE.Points(pointsGeo, pointsMat);
    scene.add(particlePoints);

    // ─── 2. Organic Interconnected Anchor Lines ───
    const anchors = [];
    for (let i = 0; i < ANCHOR_COUNT; i++) {
      anchors.push({
        bx: (Math.random() - 0.5) * 26,
        by: (Math.random() - 0.5) * 8.5,
        bz: (Math.random() - 0.5) * 10 - 1,
        phase: Math.random() * Math.PI * 2,
        speed: 0.38 + Math.random() * 0.38,
        x: 0, y: 0, z: 0
      });
    }

    const linePositions = new Float32Array(MAX_SEGMENTS * 6);
    const lineColors = new Float32Array(MAX_SEGMENTS * 6);
    linesGeo = new THREE.BufferGeometry();
    linesGeo.setAttribute("position", new THREE.BufferAttribute(linePositions, 3));
    linesGeo.setAttribute("color", new THREE.BufferAttribute(lineColors, 3));
    linesGeo.setDrawRange(0, 0);

    linesMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: isLinen ? 0.22 : 0.16,
      depthWrite: false,
      blending: isLinen ? THREE.NormalBlending : THREE.AdditiveBlending
    });

    const networkLines = new THREE.LineSegments(linesGeo, linesMat);
    scene.add(networkLines);

    // ─── 3. Pointer / Touch Interaction ───
    const targetMouse = new THREE.Vector3(0, 0, 0);
    let targetHover = 0;

    const updatePointer = (clientX, clientY) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
      targetMouse.set(nx * 11.5, ny * 5.2, 0);
      targetHover = 1;
    };

    const onPointerMove = (e) => updatePointer(e.clientX, e.clientY);
    const onPointerLeave = () => { targetHover = 0; };
    const onTouchMove = (e) => {
      if (e.touches && e.touches[0]) {
        updatePointer(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onTouchEnd = () => { targetHover = 0; };

    const hostSection = container.parentElement || container;
    hostSection.addEventListener("pointermove", onPointerMove, { passive: true });
    hostSection.addEventListener("pointerleave", onPointerLeave, { passive: true });
    hostSection.addEventListener("touchmove", onTouchMove, { passive: true });
    hostSection.addEventListener("touchend", onTouchEnd, { passive: true });

    // ─── 4. Resize, Visibility & Lifecycle ───
    const onResize = () => {
      if (!container || !renderer || destroyed) return;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (!cw || !ch) return;
      const curDpr = Math.min(window.devicePixelRatio || 1, 2);
      uniforms.uPixelRatio.value = curDpr;
      renderer.setPixelRatio(curDpr);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
      renderer.setSize(cw, ch);
    };

    const ro = new ResizeObserver(onResize);
    ro.observe(container);
    initRaf = requestAnimationFrame(onResize);

    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.length) return;
        isInView = entries[0].isIntersecting;
      },
      { threshold: 0.01 }
    );
    io.observe(container);

    const onVis = () => { isTabActive = !document.hidden; };
    document.addEventListener("visibilitychange", onVis);

    const clock = new THREE.Clock();

    const updateNetwork = (t) => {
      for (let i = 0; i < ANCHOR_COUNT; i++) {
        const a = anchors[i];
        a.x = a.bx + Math.sin(t * a.speed + a.phase) * 0.95;
        a.y = a.by + Math.sin(a.bx * 0.24 + t * 0.58 + a.phase) * 0.8 + Math.cos(t * 0.42 + a.phase) * 0.48;
        a.z = a.bz + Math.cos(a.bx * 0.2 + t * 0.34 + a.phase) * 0.68;
      }

      let ptr = 0;
      let vertexCount = 0;
      const posAttr = linesGeo.attributes.position;
      const colAttr = linesGeo.attributes.color;

      for (let i = 0; i < ANCHOR_COUNT; i++) {
        const a = anchors[i];
        for (let j = i + 1; j < ANCHOR_COUNT; j++) {
          const b = anchors[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dz = a.z - b.z;
          const d = Math.hypot(dx, dy, dz);
          if (d < CONNECT_DIST) {
            const fade = (1 - d / CONNECT_DIST);
            const isEmber = (i + j) % 4 === 0;
            const cr = isLinen ? (isEmber ? 0.66 : 0.45) * fade : isEvInfra ? (isEmber ? 0.76 : 0.25) * fade : (isEmber ? 1.0 : 0.62) * fade;
            const cg = isLinen ? (isEmber ? 0.39 : 0.38) * fade : isEvInfra ? (isEmber ? 0.96 : 0.72) * fade : (isEmber ? 0.38 : 0.48) * fade;
            const cb = isLinen ? (isEmber ? 0.24 : 0.32) * fade : isEvInfra ? (isEmber ? 0.42 : 0.54) * fade : (isEmber ? 0.18 : 1.0) * fade;

            linePositions[ptr] = a.x; linePositions[ptr + 1] = a.y; linePositions[ptr + 2] = a.z;
            linePositions[ptr + 3] = b.x; linePositions[ptr + 4] = b.y; linePositions[ptr + 5] = b.z;

            lineColors[ptr] = cr; lineColors[ptr + 1] = cg; lineColors[ptr + 2] = cb;
            lineColors[ptr + 3] = cr; lineColors[ptr + 4] = cg; lineColors[ptr + 5] = cb;

            ptr += 6;
            vertexCount += 2;
          }
        }
      }

      linesGeo.setDrawRange(0, vertexCount);
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
    };

    // Draw initial crisp frame immediately even if reduced motion is active
    updateNetwork(0);
    renderer.render(scene, camera);

    const animate = () => {
      if (destroyed) return;
      rafId = requestAnimationFrame(animate);
      if (!isInView || !isTabActive) return;

      const t = reduced ? 0 : clock.getElapsedTime();
      uniforms.uTime.value = t;
      uniforms.uMouse.value.lerp(targetMouse, 0.08);
      uniforms.uHover.value += (targetHover - uniforms.uHover.value) * 0.07;

      // Gentle camera sway with pointer
      if (!reduced) {
        const camTargetX = targetMouse.x * 0.05;
        const camTargetY = 1.0 + targetMouse.y * 0.05;
        camera.position.x += (camTargetX - camera.position.x) * 0.045;
        camera.position.y += (camTargetY - camera.position.y) * 0.045;
        camera.lookAt(0, 0, 0);
      }

      updateNetwork(t);
      renderer.render(scene, camera);
    };
    if (!reduced) animate();

    return {
      destroy() {
        destroyed = true;
        cancelAnimationFrame(initRaf);
        if (rafId) cancelAnimationFrame(rafId);
        ro.disconnect();
        io.disconnect();
        document.removeEventListener("visibilitychange", onVis);
        hostSection.removeEventListener("pointermove", onPointerMove);
        hostSection.removeEventListener("pointerleave", onPointerLeave);
        hostSection.removeEventListener("touchmove", onTouchMove);
        hostSection.removeEventListener("touchend", onTouchEnd);
        pointsGeo?.dispose();
        pointsMat?.dispose();
        linesGeo?.dispose();
        linesMat?.dispose();
        renderer?.dispose();
        container.innerHTML = "";
      }
    };
  } catch {
    return { destroy: () => {} };
  }
}
