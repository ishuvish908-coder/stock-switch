import {
  deliveryCancelled,
  pickupBoard,
  timelineDays,
  effectiveScenario,
} from "./operations.mjs";
import { computeAnalyticsBundle } from "./analytics.mjs";
import {
  createInitialState,
  loadPersistedState,
  savePersistedState,
  clearPersistedState,
  appendActivity,
} from "./storage.mjs";
import {
  overviewView,
  disruptionView,
  plannerView,
  analyticsView,
} from "./views-command.mjs";
import {
  inventoryView,
  suppliersView,
  shopView,
  warehouseView,
  simulatorView,
  activityView,
  settingsView,
} from "./views-operations.mjs";
import { ensureBackendAuth, switchDemoAccount } from "./api.mjs";
import {
  digitalTwinView,
  monteCarloView,
  agentsCommandView,
  initNexoraMiniWidget,
} from "./views-intelligence.mjs";
import {
  inventoryIntelView,
  forecastingView,
  procurementView,
  customersView,
  reportsView,
  manageDataView,
} from "./views-enterprise.mjs";
import { initGlobalSupplyGlobe } from "./globe3d.mjs";
import {
  el,
  btn,
  badge,
  shortDate,
  money,
  navIcon,
  openModal,
  showToast,
} from "./ui.mjs";

export { deliveryCancelled, pickupBoard };

const NAV_GROUPS = [
  {
    label: "Command Center",
    items: [
      { id: "overview", label: "Executive Overview", icon: "overview" },
      { id: "disruption", label: "Disruption Monitor", icon: "disruption" },
      { id: "planner", label: "Smart Recovery Planner", icon: "planner" },
    ],
  },
  {
    label: "Operations",
    items: [
      { id: "shop", label: "Shop Operations", icon: "shop" },
      { id: "warehouse", label: "Warehouse & Dispatch", icon: "warehouse" },
      { id: "inventory", label: "Inventory Stock", icon: "inventory" },
      { id: "suppliers", label: "Suppliers", icon: "suppliers" },
    ],
  },
  {
    label: "AI & Simulation",
    items: [
      { id: "forecasting", label: "Demand Forecast (ML)", icon: "analytics" },
      { id: "simulator", label: "What-If Simulator", icon: "simulator" },
    ],
  },
  {
    label: "Data, Reports & Setup",
    items: [
      { id: "manage-data", label: "Manage Data (CRUD)", icon: "settings" },
      { id: "analytics", label: "Impact Analytics", icon: "analytics" },
      { id: "settings", label: "Settings & Roles", icon: "settings" },
    ],
  },
];

const VIEW_MAP = {
  overview: overviewView,
  "digital-twin": digitalTwinView,
  disruption: disruptionView,
  planner: plannerView,
  agents: agentsCommandView,
  "inventory-intel": inventoryIntelView,
  forecasting: forecastingView,
  suppliers: suppliersView,
  "monte-carlo": monteCarloView,
  simulator: simulatorView,
  inventory: inventoryView,
  procurement: procurementView,
  shop: shopView,
  warehouse: warehouseView,
  customers: customersView,
  "manage-data": manageDataView,
  analytics: analyticsView,
  reports: reportsView,
  activity: activityView,
  settings: settingsView,
};

function initLiveParticles() {
  const canvas = document.getElementById("live-particles-canvas");
  if (!canvas || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) return;

  let w = 0;
  let h = 0;
  const resize = () => {
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
  };
  resize();
  window.addEventListener("resize", resize, { passive: true });

  const particles = Array.from({ length: 28 }, (_, i) => ({
    x: Math.random() * w,
    y: Math.random() * h,
    r: 1 + Math.random() * 1.6,
    vx: (Math.random() - 0.5) * 0.22,
    vy: (Math.random() - 0.5) * 0.22,
    color: i % 3 === 0 ? "rgba(255, 107, 120, 0.45)" : "rgba(22, 217, 210, 0.45)",
  }));

  let rafId = 0;
  const tick = () => {
    if (!document.hidden) {
      ctx2d.clearRect(0, 0, w, h);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0) p.x = w;
        else if (p.x > w) p.x = 0;
        if (p.y < 0) p.y = h;
        else if (p.y > h) p.y = 0;
        ctx2d.beginPath();
        ctx2d.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx2d.fillStyle = p.color;
        ctx2d.fill();
      }
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

async function start() {
  initLiveParticles();
  const globeHud = document.getElementById("globe-hud");
  const globeNodePanel = document.getElementById("globe-node-panel");
  const globeNodeTitle = document.getElementById("globe-node-title");
  const globeNodeMeta = document.getElementById("globe-node-meta");
  const globeNodeDetail = document.getElementById("globe-node-detail");
  const globeInteractBtn = document.getElementById("globe-interact-btn");
  const globeRotateBtn = document.getElementById("globe-rotate-btn");
  let globeInteractive = false;

  const globeCtrl = initGlobalSupplyGlobe({
    onNodeSelect: node => {
      if (!globeNodePanel || !node) return;
      if (globeNodeTitle) globeNodeTitle.textContent = node.name;
      if (globeNodeMeta) globeNodeMeta.textContent = `${node.kind} · ${node.source} · ${node.status.toUpperCase()}`;
      if (globeNodeDetail) globeNodeDetail.textContent = node.detail;
      globeNodePanel.hidden = false;
    },
  });

  if (!globeCtrl.active && globeHud) {
    globeHud.hidden = true;
  } else {
    document.getElementById("globe-node-close")?.addEventListener("click", () => {
      if (globeNodePanel) globeNodePanel.hidden = true;
    });
    globeInteractBtn?.addEventListener("click", () => {
      globeInteractive = !globeInteractive;
      globeCtrl.setInteractiveMode(globeInteractive);
      globeHud?.classList.toggle("is-interactive", globeInteractive);
      globeInteractBtn.textContent = globeInteractive ? "Exit 3D Orbit" : "Orbit / Click Nodes";
    });
    document.getElementById("globe-zoom-in")?.addEventListener("click", () => globeCtrl.zoomIn());
    document.getElementById("globe-zoom-out")?.addEventListener("click", () => globeCtrl.zoomOut());
    globeRotateBtn?.addEventListener("click", () => {
      const spinning = globeCtrl.toggleAutoRotate();
      globeRotateBtn.textContent = spinning ? "Pause Spin" : "Resume Spin";
    });
  }
  const workspace = document.getElementById("workspace");
  const navContainer = document.getElementById("sidebar-nav");
  const sidebar = document.getElementById("sidebar");
  const sidebarOverlay = document.getElementById("sidebar-overlay");
  const menuToggle = document.getElementById("menu-toggle");
  const topScenario = document.getElementById("top-scenario");
  const topMeta = document.getElementById("top-meta");
  const topStatusPill = document.getElementById("top-status-pill");
  const topBudgetPill = document.getElementById("top-budget-pill");
  const topResetBtn = document.getElementById("top-reset-btn");
  const themeToggleBtn = document.getElementById("theme-toggle-btn");
  const landingView = document.getElementById("landing-view");
  const appShell = document.getElementById("app-shell");
  const sidebarUserPill = document.getElementById("sidebar-user-pill");
  const backToLandingBtn = document.getElementById("back-to-landing-btn");
  const loginForm = document.getElementById("demo-login-form");
  const loginBusinessIdInput = document.getElementById("login-business-id");
  const loginEmailInput = document.getElementById("login-email");
  const loginPasswordInput = document.getElementById("login-password");
  const loginStatusMsg = document.getElementById("login-status-msg");
  const queryForm = document.getElementById("landing-query-form");
  const queryStatusMsg = document.getElementById("query-status-msg");

  queryForm?.addEventListener("submit", e => {
    e.preventDefault();
    const qName = document.getElementById("query-name")?.value?.trim() || "Partner";
    if (queryStatusMsg) {
      queryStatusMsg.textContent = `Thank you, ${qName}. Query logged for ops-manager@stockswitch.in (+91-731-400-8820).`;
    }
    queryForm.reset();
  });

  function enterApp() {
    sessionStorage.setItem("nexus_entered", "1");
    if (landingView) landingView.hidden = true;
    if (appShell) appShell.hidden = false;
    window.scrollTo(0, 0);
  }

  function showLanding() {
    sessionStorage.removeItem("nexus_entered");
    if (appShell) appShell.hidden = true;
    if (landingView) landingView.hidden = false;
    window.scrollTo(0, 0);
  }

  window.scrollTo(0, 0);
  if (sessionStorage.getItem("nexus_entered") === "1" || window.location.hash) {
    enterApp();
  }

  backToLandingBtn?.addEventListener("click", showLanding);
  document.getElementById("landing-explore-top")?.addEventListener("click", () => {
    document.getElementById("demo-login-section")?.scrollIntoView({ behavior: "smooth" });
  });
  document.getElementById("landing-explore-btn")?.addEventListener("click", () => {
    document.getElementById("demo-login-section")?.scrollIntoView({ behavior: "smooth" });
  });

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("stock_switch_theme", theme);
    globeCtrl.setTheme?.(theme);
    if (themeToggleBtn) {
      themeToggleBtn.textContent = theme === "dark" ? "☀️ Light" : "🌙 Dark";
    }
  }
  applyTheme(localStorage.getItem("stock_switch_theme") || "dark");
  themeToggleBtn?.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  try {
    const response = await fetch("./data/pickups.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load data/pickups.json.");
    const baseScenario = await response.json();

    const state = loadPersistedState(baseScenario);
    const hashPage = window.location.hash.replace("#", "");
    if (hashPage && VIEW_MAP[hashPage]) {
      state.activePage = hashPage;
    }

    const authState = await ensureBackendAuth();
    const ctx = {
      baseScenario,
      scenario: baseScenario,
      state,
      bundle: null,
      shops: [],
      warehouses: [],
      nameOf: id => id,
      simDraft: null,
      backendOnline: authState.online,
      currentUser: authState.user,
      switchAccount: async (email, password = "SupplyGuard@2027", businessId = null) => {
        if (ctx.backendOnline) {
          const u = await switchDemoAccount(email, password, businessId);
          ctx.currentUser = u;
          if (sidebarUserPill) sidebarUserPill.textContent = `${u.role} · ${u.full_name.split(" ")[0]}`;
          showToast(`Signed in as ${u.full_name} (${u.org_name})`, "success");
        } else {
          ctx.currentUser = { email, full_name: email.split("@")[0], role: "Demo Mode", org_name: "Offline Demo" };
          if (sidebarUserPill) sidebarUserPill.textContent = "Demo Mode · Offline";
          showToast(`Demo mode switched to ${email}`, "success");
        }
        if (email.startsWith("warehouse@")) state.activePage = "warehouse";
        else if (email.startsWith("shop@")) state.activePage = "shop";
        else if (email.startsWith("proc@")) state.activePage = "procurement";
        refresh();
      },
      navigate,
      refresh,
    };

    if (sidebarUserPill && ctx.currentUser) {
      sidebarUserPill.textContent = `${ctx.currentUser.role || "Demo"} · ${ctx.currentUser.full_name?.split(" ")[0] || "Active"}`;
    }

    loginForm?.addEventListener("submit", async e => {
      e.preventDefault();
      const bid = loginBusinessIdInput?.value?.trim() || null;
      const email = loginEmailInput?.value?.trim() || "admin@indore-retail.in";
      const pw = loginPasswordInput?.value || "SupplyGuard@2027";
      if (loginStatusMsg) loginStatusMsg.textContent = "Authenticating…";
      try {
        if (ctx.backendOnline) {
          const u = await switchDemoAccount(email, pw, bid);
          ctx.currentUser = u;
          if (sidebarUserPill) sidebarUserPill.textContent = `${u.role} · ${u.full_name.split(" ")[0]}`;
        }
        if (loginStatusMsg) loginStatusMsg.textContent = "";
        enterApp();
        refresh();
      } catch (err) {
        if (loginStatusMsg) loginStatusMsg.textContent = err.message || "Sign-in failed";
      }
    });

    document.querySelectorAll("[data-demo-email]").forEach(btnEl => {
      btnEl.addEventListener("click", async () => {
        const email = btnEl.getAttribute("data-demo-email");
        const bid = btnEl.getAttribute("data-demo-bid");
        if (loginBusinessIdInput && bid) loginBusinessIdInput.value = bid;
        if (loginEmailInput) loginEmailInput.value = email;
        if (loginPasswordInput) loginPasswordInput.value = "SupplyGuard@2027";
        try {
          await ctx.switchAccount(email, "SupplyGuard@2027", bid);
          enterApp();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    initNexoraMiniWidget(() => ctx);

    function closeMobileNav() {
      sidebar?.classList.remove("is-open");
      if (sidebarOverlay) sidebarOverlay.hidden = true;
      menuToggle?.setAttribute("aria-expanded", "false");
    }

    function openMobileNav() {
      sidebar?.classList.add("is-open");
      if (sidebarOverlay) sidebarOverlay.hidden = false;
      menuToggle?.setAttribute("aria-expanded", "true");
    }

    menuToggle?.addEventListener("click", () => {
      if (sidebar?.classList.contains("is-open")) closeMobileNav();
      else openMobileNav();
    });
    sidebarOverlay?.addEventListener("click", closeMobileNav);

    function renderSidebar(bundle) {
      if (!navContainer) return;
      navContainer.replaceChildren();
      const { kpis } = bundle;

      for (const group of NAV_GROUPS) {
        const groupTitle = el("div", "nav-group-label", group.label);
        const list = el("ul", "nav-list");

        for (const item of group.items) {
          const isActive = state.activePage === item.id;
          let countBadge = null;
          if (item.id === "disruption" && kpis.disruption.active) {
            countBadge = el("span", "nav-pill pill-risk", `${kpis.disruption.days}d`);
          } else if (item.id === "planner" && kpis.atRiskPickups > 0) {
            countBadge = el("span", "nav-pill pill-risk", String(kpis.atRiskPickups));
          } else if (item.id === "warehouse" && state.dispatches.length > 0) {
            countBadge = el("span", "nav-pill pill-neutral", String(state.dispatches.length));
          }

          const navButton = el(
            "button",
            `nav-item${isActive ? " is-active" : ""}`,
            navIcon(item.icon),
            el("span", "nav-label", item.label),
            countBadge,
          );
          navButton.type = "button";
          navButton.dataset.page = item.id;
          if (isActive) navButton.setAttribute("aria-current", "page");
          navButton.addEventListener("click", () => {
            closeMobileNav();
            navigate(item.id);
          });
          list.appendChild(el("li", "", navButton));
        }

        navContainer.append(groupTitle, list);
      }
    }

    function renderTopBar(effScenario, bundle) {
      const { kpis } = bundle;
      const days = timelineDays(effScenario, kpis.board);
      const dateSpan = days.length
        ? `${shortDate(days[0])} – ${shortDate(days.at(-1))}`
        : "";

      if (topScenario) topScenario.textContent = effScenario.name;
      if (topMeta) topMeta.textContent = `${effScenario.product} · ${dateSpan} · Indore (IST)`;

      if (topStatusPill) {
        topStatusPill.replaceChildren(
          kpis.atRiskPickups > 0
            ? badge(`${kpis.atRiskPickups} Pickups At Risk`, "risk")
            : kpis.disruption.active
              ? badge("Disruption Mitigated (6/6)", "covered")
              : badge("All 6 Pickups Covered", "covered"),
        );
      }
      if (topBudgetPill) {
        topBudgetPill.replaceChildren(
          badge(`Budget: ${money(kpis.remainingBudget)} / ${money(kpis.budget)}`, kpis.remainingBudget < 200 && kpis.atRiskPickups > 0 ? "warning" : "neutral"),
        );
      }
    }

    function navigate(pageId) {
      if (!VIEW_MAP[pageId]) return;
      state.activePage = pageId;
      if (window.location.hash !== "#" + pageId) {
        history.replaceState(null, "", "#" + pageId);
      }
      refresh();
      workspace?.scrollTo?.({ top: 0 });
    }

    function refresh(focusId = null) {
      const eff = effectiveScenario(baseScenario, state);
      const bundle = computeAnalyticsBundle(eff, state);
      const names = new Map(eff.locations.map(loc => [loc.id, loc.name]));

      ctx.scenario = eff;
      ctx.bundle = bundle;
      ctx.shops = eff.locations.filter(loc => loc.kind === "shop");
      ctx.warehouses = eff.locations.filter(loc => loc.kind === "warehouse");
      ctx.nameOf = id => names.get(id) ?? eff.quotes.find(q => q.id === id)?.source ?? id;
      globeCtrl.updateData(ctx);

      savePersistedState(state);
      renderTopBar(eff, bundle);
      renderSidebar(bundle);

      const renderFn = VIEW_MAP[state.activePage] || overviewView;
      const rendered = renderFn(ctx);
      const nodes = (Array.isArray(rendered) ? rendered : [rendered]).filter(Boolean);
      workspace.classList.remove("view-enter");
      void workspace.offsetWidth;
      workspace.classList.add("view-enter");
      workspace.replaceChildren(...nodes);

      if (focusId) {
        const elToFocus = document.getElementById(focusId);
        if (elToFocus) {
          elToFocus.focus();
          if (elToFocus.tagName === "INPUT" && elToFocus.type === "text") {
            const len = elToFocus.value.length;
            elToFocus.setSelectionRange?.(len, len);
          }
        }
      }
    }

    topResetBtn?.addEventListener("click", () => {
      openModal({
        title: "Reset Demonstration Scenario?",
        body: el("p", "", "Restore the original PS-03 dataset (Seven Days Without a Supplier), clear all manual/approved dispatches, and reset inventory and budget to baseline?"),
        actions: [
          close => btn("Cancel", "ghost", close),
          close => btn("Reset to Baseline", "danger", () => {
            clearPersistedState();
            const fresh = createInitialState(baseScenario);
            const currentActive = state.activePage;
            Object.keys(state).forEach(k => delete state[k]);
            Object.assign(state, fresh);
            state.activePage = currentActive;
            ctx.simDraft = null;
            appendActivity(state, "System", "Reset demo session to original PS-03 baseline.");
            showToast("Demo reset to baseline scenario.", "success");
            close();
            refresh();
          }),
        ],
      });
    });

    window.addEventListener("hashchange", () => {
      const target = window.location.hash.replace("#", "");
      if (target && VIEW_MAP[target] && target !== state.activePage) {
        state.activePage = target;
        refresh();
      }
    });

    refresh();
  } catch (err) {
    workspace?.replaceChildren(
      el(
        "div",
        "card error-panel",
        el("h2", "", "Unable to initialize Save the Orders"),
        el("p", "", "Verify data/pickups.json exists and serve this directory over HTTP (e.g. python -m http.server 8000 --bind 127.0.0.1)."),
        el("pre", "code", String(err?.message || err)),
      ),
    );
    console.error(err);
  }
}

if (typeof document !== "undefined") start();
