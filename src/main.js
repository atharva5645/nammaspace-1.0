/**
 * main.js — Namma Space Application Entry Point
 * Initializes router, routes, navbar, footer, and global scroll state.
 */

import { router } from "./router.js";
import { createNavbar } from "./components/Navbar.js";
import { createFooter } from "./components/Footer.js";
import { initParticles } from "./effects.js";

import { createHomePage } from "./pages/HomePage.js";
import { createExplorePage } from "./pages/ExplorePage.js";
import { createAboutPage } from "./pages/AboutPage.js";
import { createLoginPage } from "./pages/LoginPage.js";
import { createSignupPage } from "./pages/SignupPage.js";
import { createWorkspacePage } from "./pages/WorkspacePage.js";
import { createProfilePage } from "./pages/ProfilePage.js";

const globalParticlesCanvas = document.getElementById("globalParticles");
const navbarRoot = document.getElementById("navbar-root");
const appRoot = document.getElementById("app-root");
const footerRoot = document.getElementById("footer-root");

if (globalParticlesCanvas) {
  initParticles(globalParticlesCanvas, { global: true });
}

if (navbarRoot) {
  navbarRoot.appendChild(createNavbar());
}

if (footerRoot) {
  footerRoot.appendChild(createFooter());
}

router.register("/", createHomePage, {
  title: "Namma Space — Indoor Spatial Intelligence"
});

router.register("/explore", createExplorePage, {
  title: "Explore 3D Digital Twin | Namma Space"
});

router.register("/about", createAboutPage, {
  title: "Architecture & Vision | Namma Space"
});

router.register("/login", createLoginPage, {
  title: "Log In | Namma Space"
});

router.register("/signup", createSignupPage, {
  title: "Sign Up | Namma Space"
});

router.register("/workspace", createWorkspacePage, {
  requiresAuth: true,
  title: "Workspace · Spatial Hub | Namma Space"
});

router.register("/profile", createProfilePage, {
  requiresAuth: true,
  title: "Profile & Settings | Namma Space"
});

if (appRoot) {
  router.init(appRoot);
}

window.addEventListener("scroll", () => {
  const navbar = document.getElementById("navbar");
  if (navbar) {
    navbar.classList.toggle("scrolled", window.scrollY > 18);
  }
}, { passive: true });
