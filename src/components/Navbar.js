/**
 * Navbar.js — Rock-Solid Fixed Single-Row Capsule Navbar (White + Forest Emerald)
 */

import { auth } from "../auth.js";
import { router } from "../router.js";

export function createNavbar() {
  const header = document.createElement("header");
  header.className = "ns-workbench-header";
  header.id = "navbar";

  let activeSection = "home";

  function syncBodyState(currentPath) {
    const isExplore = currentPath === "/explore";
    header.style.display = isExplore ? "none" : "block";
    const appRoot = document.getElementById("app-root");
    if (appRoot) {
      appRoot.classList.toggle("is-fullscreen-route", isExplore);
    }
  }

  function updateActivePill(targetKey) {
    activeSection = targetKey;
    header.querySelectorAll(".ns-pill-link").forEach((link) => {
      const key = link.dataset.navKey;
      link.classList.toggle("active", key === targetKey);
    });
  }

  function render() {
    const user = auth.getCurrentUser();
    const currentPath = router.getCurrentPath();
    syncBodyState(currentPath);

    const activeKey = currentPath === "/about" ? "about" : (currentPath === "/" ? activeSection : "");

    header.innerHTML = `
      <div class="ns-header-inner">
        <a class="ns-wordmark" href="/" data-route="/" aria-label="NammaSpace home">
          <span class="ns-mark">N</span>
          <span>NammaSpace</span>
        </a>

        <nav class="ns-nav-capsule" aria-label="Primary">
          <a href="/" data-route="/" data-nav-key="home" class="ns-pill-link ${activeKey === "home" ? "active" : ""}">Home</a>
          <a href="#visual-caps" data-scroll="visual-caps" data-nav-key="visual-caps" class="ns-pill-link ${activeKey === "visual-caps" ? "active" : ""}">Capabilities</a>
          <a href="#eco-venues" data-scroll="eco-venues" data-nav-key="eco-venues" class="ns-pill-link ${activeKey === "eco-venues" ? "active" : ""}">Venues</a>
          <a href="#scenarios" data-scroll="scenarios" data-nav-key="scenarios" class="ns-pill-link ${activeKey === "scenarios" ? "active" : ""}">3D Scenarios</a>
          <a href="#workbench-intake" data-scroll="workbench-intake" data-nav-key="workbench-intake" class="ns-pill-link ${activeKey === "workbench-intake" ? "active" : ""}">Workbench</a>
          <a href="/about" data-route="/about" data-nav-key="about" class="ns-pill-link ${activeKey === "about" ? "active" : ""}">About</a>
        </nav>

        <div class="ns-header-right">
          <a href="/workspace" data-route="/workspace" class="ns-text-button ns-nav-hide-sm ${currentPath === "/workspace" ? "active" : ""}">
            Saved
          </a>
          ${
            user
              ? `<a href="/profile" data-route="/profile" class="ns-text-button ns-nav-hide-sm">${escapeHtml(user.name.split(" ")[0])}</a>`
              : `<a href="/login" data-route="/login" class="ns-text-button ns-nav-hide-sm">Sign in</a>`
          }
          <a href="/explore" data-route="/explore" class="ns-demo-button" aria-label="Open 3D Viewer">
            <span class="ns-demo-label-long">3D Viewer ↗</span>
            <span class="ns-demo-label-short">3D ↗</span>
          </a>
          <button type="button" class="ns-nav-burger" id="nsNavBurger" aria-expanded="false" aria-label="Menu">
            <span></span><span></span><span></span>
          </button>
        </div>
      </div>

      <div class="ns-nav-drawer" id="nsNavDrawer">
        <a href="/" data-route="/" class="${currentPath === "/" ? "active" : ""}">Home</a>
        <a href="#visual-caps" data-scroll="visual-caps">Capabilities</a>
        <a href="#eco-venues" data-scroll="eco-venues">Venues</a>
        <a href="#scenarios" data-scroll="scenarios">3D Scenarios</a>
        <a href="#workbench-intake" data-scroll="workbench-intake">Workbench</a>
        <a href="/about" data-route="/about" class="${currentPath === "/about" ? "active" : ""}">About</a>
        <a href="/workspace" data-route="/workspace">Saved Projects</a>
        <a href="/explore" data-route="/explore" class="ns-drawer-cta">Launch 3D Viewer ↗</a>
      </div>
    `;

    const burger = header.querySelector("#nsNavBurger");
    const drawer = header.querySelector("#nsNavDrawer");

    function closeDrawer() {
      drawer?.classList.remove("open");
      burger?.setAttribute("aria-expanded", "false");
    }

    burger?.addEventListener("click", () => {
      const open = drawer?.classList.toggle("open");
      burger.setAttribute("aria-expanded", String(Boolean(open)));
    });

    header.querySelectorAll("a[data-route]").forEach((link) => {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        closeDrawer();
        const route = link.getAttribute("data-route");
        if (route === "/") activeSection = "home";
        if (route === "/" && router.getCurrentPath() === "/") {
          updateActivePill("home");
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          router.navigate(route);
        }
      });
    });

    header.querySelectorAll("a[data-scroll]").forEach((link) => {
      link.addEventListener("click", (e) => {
        e.preventDefault();
        closeDrawer();
        const id = link.getAttribute("data-scroll");
        updateActivePill(id);
        if (router.getCurrentPath() !== "/") {
          router.navigate("/");
          setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }), 90);
        } else {
          document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
        }
      });
    });
  }

  auth.onAuthStateChanged(() => render());
  window.addEventListener("routechange", () => render());

  render();
  return header;
}

function escapeHtml(str) {
  if (!str) return "";
  return str.replace(/[&<>'"]/g, (tag) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;"
  }[tag] || tag));
}
