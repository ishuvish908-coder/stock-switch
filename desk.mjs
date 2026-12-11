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
      { id: "inventory", label: "Inventory Management", icon: "inventory" },
      { id: "suppliers", label: "Supplier Intelligence", icon: "suppliers" },
      { id: "shop", label: "Shop Operations", icon: "shop" },
      { id: "warehouse", label: "Warehouse & Dispatch", icon: "warehouse" },
    ],
  },
  {
    label: "Intelligence & Audit",
    items: [
      { id: "simulator", label: "What-If Simulator", icon: "simulator" },
      { id: "analytics", label: "Impact Analytics", icon: "analytics" },
      { id: "activity", label: "Activity History", icon: "activity" },
      { id: "settings", label: "Settings", icon: "settings" },
    ],
  },
];

const VIEW_MAP = {
  overview: overviewView,
  disruption: disruptionView,
  planner: plannerView,
  inventory: inventoryView,
  suppliers: suppliersView,
  shop: shopView,
  warehouse: warehouseView,
  simulator: simulatorView,
  analytics: analyticsView,
  activity: activityView,
  settings: settingsView,
};

async function start() {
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

  try {
    const response = await fetch("./data/pickups.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load data/pickups.json.");
    const baseScenario = await response.json();

    const state = loadPersistedState(baseScenario);
    const hashPage = window.location.hash.replace("#", "");
    if (hashPage && VIEW_MAP[hashPage]) {
      state.activePage = hashPage;
    }

    const ctx = {
      baseScenario,
      scenario: baseScenario,
      state,
      bundle: null,
      shops: [],
      warehouses: [],
      nameOf: id => id,
      simDraft: null,
      navigate,
      refresh,
    };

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

      savePersistedState(state);
      renderTopBar(eff, bundle);
      renderSidebar(bundle);

      const renderFn = VIEW_MAP[state.activePage] || overviewView;
      const nodes = renderFn(ctx).filter(Boolean);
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
