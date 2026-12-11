const STORAGE_KEY = "save_the_orders_platform_v1";

export const DEMO_PRESETS = [
  {
    id: "default",
    name: "Seven Days Without a Supplier (PS-03 Baseline)",
    description: "Exact supplied PS-03 dataset: Indore warehouse (12 units @ ₹20), Palasia backup (24 units @ ₹40), ₹1,200 budget, 6 pickups across Rau & Vijay Nagar.",
    apply: baseScenario => ({
      presetId: "default",
      disruption: {
        active: false,
        supplier: baseScenario.supplier,
        start: baseScenario.start,
        days: baseScenario.days,
      },
      budgetOverride: null,
      demandScalePct: 100,
      stockAdjustments: {},
      quoteOverrides: {},
    }),
  },
  {
    id: "tight-budget",
    name: "Tight Budget Crisis (₹500 Cap)",
    description: "Simulates an active 7-day pause with only ₹500 budget — demonstrates Pareto triage saving 2/3 urgent pickups instead of full 24-unit recovery.",
    apply: baseScenario => ({
      presetId: "tight-budget",
      disruption: {
        active: true,
        supplier: baseScenario.supplier,
        start: baseScenario.start,
        days: baseScenario.days,
      },
      budgetOverride: 500,
      demandScalePct: 100,
      stockAdjustments: {},
      quoteOverrides: {},
    }),
  },
  {
    id: "late-van",
    name: "Delayed Backup Van (ETA 16:00)",
    description: "Backup supplier arrives at 26 Mar 16:00 instead of 10:00 — demonstrates why late-arriving backup stock cannot cover Rau's 12:00 deadline.",
    apply: baseScenario => ({
      presetId: "late-van",
      disruption: {
        active: true,
        supplier: baseScenario.supplier,
        start: baseScenario.start,
        days: baseScenario.days,
      },
      budgetOverride: null,
      demandScalePct: 100,
      stockAdjustments: {},
      quoteOverrides: { "Q-22": { eta: "2027-03-26T16:00" } },
    }),
  },
  {
    id: "demand-surge",
    name: "Weekend Demand Surge (+30% Orders)",
    description: "7-day supplier shutdown paired with +30% customer order quantities — highlights warehouse shortage and customer rescheduling call list.",
    apply: baseScenario => ({
      presetId: "demand-surge",
      disruption: {
        active: true,
        supplier: baseScenario.supplier,
        start: baseScenario.start,
        days: baseScenario.days,
      },
      budgetOverride: null,
      demandScalePct: 130,
      stockAdjustments: {},
      quoteOverrides: {},
    }),
  },
];

export function createInitialState(baseScenario) {
  const shops = baseScenario.locations.filter(l => l.kind === "shop");
  const quotes = baseScenario.quotes.filter(q => baseScenario.locations.some(l => l.id === q.source));
  return {
    version: 1,
    activePage: "overview",
    presetId: "default",
    disruption: {
      active: false,
      supplier: baseScenario.supplier,
      start: baseScenario.start,
      days: baseScenario.days,
    },
    budgetOverride: null,
    demandScalePct: 100,
    stockAdjustments: {},
    quoteOverrides: {},
    dispatches: [],
    approvals: [],
    rejections: [],
    approvedFingerprints: [],
    pinnedOrders: [],
    movements: [],
    activities: [
      {
        id: "ACT-001",
        timestamp: new Date().toISOString(),
        category: "System",
        description: `Initialized scenario "${baseScenario.name}" (${baseScenario.orders.length} pickups, ₹${baseScenario.budget} budget).`,
        reference: baseScenario.supplier,
        quantity: null,
        cost: null,
      },
    ],
    savedSimulations: [],
    selectedPlanId: "plan-c",
    shopFilter: shops[0]?.id || "rau",
    quoteSelection: quotes[0]?.id || baseScenario.quotes[0]?.id || "",
    destinationSelection: shops[0]?.id || "rau",
    settings: {
      persistLocal: true,
      demoMode: true,
      budgetWarningPct: 80,
      preferredStrategy: "plan-c",
    },
  };
}

export function loadPersistedState(baseScenario) {
  const fallback = createInitialState(baseScenario);
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1) return fallback;
    if (parsed.settings && parsed.settings.persistLocal === false) return fallback;

    return {
      ...fallback,
      ...parsed,
      disruption: { ...fallback.disruption, ...(parsed.disruption || {}) },
      settings: { ...fallback.settings, ...(parsed.settings || {}) },
      stockAdjustments: parsed.stockAdjustments || {},
      quoteOverrides: parsed.quoteOverrides || {},
      dispatches: Array.isArray(parsed.dispatches) ? parsed.dispatches : [],
      approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
      rejections: Array.isArray(parsed.rejections) ? parsed.rejections : [],
      approvedFingerprints: Array.isArray(parsed.approvedFingerprints) ? parsed.approvedFingerprints : [],
      pinnedOrders: Array.isArray(parsed.pinnedOrders) ? parsed.pinnedOrders : [],
      movements: Array.isArray(parsed.movements) ? parsed.movements : [],
      activities: Array.isArray(parsed.activities) && parsed.activities.length ? parsed.activities : fallback.activities,
      savedSimulations: Array.isArray(parsed.savedSimulations) ? parsed.savedSimulations : [],
    };
  } catch {
    return fallback;
  }
}

export function savePersistedState(state) {
  try {
    if (typeof localStorage === "undefined") return false;
    if (state?.settings?.persistLocal === false) {
      localStorage.removeItem(STORAGE_KEY);
      return false;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function clearPersistedState() {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage quota / privacy mode restrictions
  }
}

export function appendActivity(state, category, description, details = {}) {
  const nextNum = state.activities.length + 1;
  const entry = {
    id: "ACT-" + String(nextNum).padStart(3, "0"),
    timestamp: new Date().toISOString(),
    category,
    description,
    reference: details.reference ?? "—",
    quantity: details.quantity ?? null,
    cost: details.cost ?? null,
  };
  state.activities.unshift(entry);
  return entry;
}

export function appendMovement(state, type, locationName, deltaUnits, note) {
  const entry = {
    id: "MOV-" + String(state.movements.length + 1).padStart(3, "0"),
    timestamp: new Date().toISOString(),
    type,
    location: locationName,
    delta: deltaUnits,
    note,
  };
  state.movements.unshift(entry);
  return entry;
}
