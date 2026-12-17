/**
 * Footer.js — EV Infra-Inspired Dark Emerald Footer for NammaSpace
 */

import { router } from "../router.js";

export function createFooter() {
  const year = new Date().getFullYear();
  const footer = document.createElement("footer");
  footer.className = "site-footer ns-footer ns-ev-footer";

  function syncVisibility() {
    footer.style.display = router.getCurrentPath() === "/explore" ? "none" : "block";
  }

  footer.innerHTML = `
    <div class="ns-ev-footer-inner">
      <div class="ns-ev-footer-top">
        <a href="/" data-route="/" class="ns-ev-footer-brand" aria-label="NammaSpace Home">
          <span class="ns-mark ns-mark--lime">N</span>
          <span>NammaSpace</span>
        </a>
        <p class="ns-ev-footer-desc">
          Intelligent 3D digital twins and obstacle-free navigation for auditoriums, playrooms, malls, and commercial indoor venues.
        </p>
      </div>

      <div class="ns-ev-footer-bottom">
        <span>© ${year} NammaSpace. All rights reserved.</span>
        <div class="ns-ev-footer-links">
          <a href="/explore" data-route="/explore">3D Demo Viewer</a>
          <span>·</span>
          <a href="/about" data-route="/about">Architecture &amp; Specs</a>
          <span>·</span>
          <a href="/workspace" data-route="/workspace">Workspace</a>
        </div>
      </div>
    </div>
  `;

  footer.querySelectorAll("a[data-route]").forEach((link) => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      router.navigate(link.getAttribute("data-route"));
    });
  });

  window.addEventListener("routechange", syncVisibility);
  syncVisibility();
  return footer;
}
