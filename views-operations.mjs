import {
  dispatchedUnits,
  dispatchLimit,
  recordDispatch,
} from "./operations.mjs";
import {
  DEMO_PRESETS,
  createInitialState,
  appendActivity,
  appendMovement,
  clearPersistedState,
} from "./storage.mjs";
import { defaultSimulationParams, runWhatIfSimulation } from "./simulator.mjs";
import { renderGroupedBarChart } from "./charts.mjs";
import { apiFetch, getStoredGeminiKey, setStoredGeminiKey } from "./api.mjs";
import {
  exportDispatchReportCsv,
  exportInventoryReportCsv,
  exportActivityHistoryCsv,
} from "./exports.mjs";
import {
  el,
  btn,
  badge,
  pickupStatusBadge,
  panel,
  kpiCard,
  pageHeader,
  dataTable,
  emptyState,
  field,
  selectControl,
  numberInput,
  textInput,
  buildShortageTimeline,
  money,
  when,
  shortDate,
  formatIsoTimestamp,
  openModal,
  showToast,
} from "./ui.mjs";

export function inventoryView(ctx) {
  const { scenario, state, bundle, nameOf, refresh } = ctx;
  const { kpis } = bundle;

  state.invSearch = state.invSearch ?? "";
  state.invFilter = state.invFilter ?? "all";

  const searchInput = textInput("inv-search", {
    placeholder: "Search location name or ID...",
    value: state.invSearch,
  });
  const filterSelect = selectControl("inv-filter", [
    { id: "all", name: "All Locations" },
    { id: "shop", name: "Shops Only" },
    { id: "warehouse", name: "Warehouses Only" },
    { id: "low", name: "Low Stock / Negative Net" },
  ], state.invFilter);

  searchInput.addEventListener("input", () => {
    state.invSearch = searchInput.value;
    refresh(searchInput.id);
  });
  filterSelect.addEventListener("change", () => {
    state.invFilter = filterSelect.value;
    refresh(filterSelect.id);
  });

  const q = state.invSearch.trim().toLowerCase();
  const filteredLocs = kpis.inventorySummary.filter(loc => {
    if (state.invFilter === "shop" && loc.kind !== "shop") return false;
    if (state.invFilter === "warehouse" && loc.kind !== "warehouse") return false;
    if (state.invFilter === "low" && loc.available > 5 && loc.projectedNet >= 0) return false;
    if (q && !loc.name.toLowerCase().includes(q) && !loc.id.toLowerCase().includes(q)) return false;
    return true;
  });

  const rows = filteredLocs.map(loc => {
    const shopShortage = kpis.board
      .filter(o => o.location === loc.id && o.atRisk)
      .reduce((s, o) => s + o.shortage, 0);
    const lowStock = loc.available <= 4 || shopShortage > 0;
    return el(
      "tr",
      "",
      el("td", "", el("strong", "", loc.name), " ", el("small", "muted code", loc.id)),
      el("td", "", badge(loc.kind === "warehouse" ? "Warehouse" : "Retail Shop", loc.kind === "warehouse" ? "accent" : "neutral")),
      el("td", "number", `${loc.stock}u`),
      el("td", "number", `${loc.committedOrders}u`),
      el("td", "number", `${loc.outgoing}u`),
      el("td", "number", `${loc.incomingDispatches + loc.incomingDeliveries}u`),
      el("td", "number available-cell", `${loc.available}u`),
      el("td", "number", shopShortage > 0 ? `${shopShortage}u` : "0u"),
      el("td", "", lowStock ? badge("Low / Shortage", "risk") : badge("Healthy", "covered")),
    );
  });

  const lowLocations = kpis.inventorySummary.filter(l => l.available <= 4 || l.projectedNet < 0);
  const lowAlertBanner = lowLocations.length
    ? el(
      "div",
      "alert-item alert-warning",
      el("div", "alert-body",
        el("strong", "", `Low-Stock & Deficit Alert (${lowLocations.length} location(s))`),
        el("p", "", lowLocations.map(l => `${l.name}: ${l.available}u on hand, projected net ${l.projectedNet}u`).join(" · "))),
    )
    : null;

  // Inventory Adjustment Form
  const adjLocSelect = selectControl(
    "adj-location",
    scenario.locations.map(l => ({ id: l.id, name: l.name })),
    scenario.locations[0]?.id,
  );
  const adjTypeSelect = selectControl("adj-type", [
    { id: "add", name: "Add Stock (+)" },
    { id: "remove", name: "Remove Stock (-)" },
  ], "add");
  const adjUnitsInput = numberInput("adj-units", { min: 1, max: 99999, value: 4 });
  const adjReasonInput = textInput("adj-reason", { placeholder: "Cycle count, safety restock, shrinkage..." });

  const adjForm = el(
    "form",
    "form-grid",
    field("Location", adjLocSelect),
    field("Action", adjTypeSelect),
    field("Quantity (units)", adjUnitsInput),
    field("Reason / Note", adjReasonInput),
    el("div", "form-submit-row", (() => {
      const submit = btn("Apply Stock Adjustment", "primary");
      submit.type = "submit";
      return submit;
    })()),
  );
  adjForm.addEventListener("submit", e => {
    e.preventDefault();
    const qty = Math.floor(adjUnitsInput.valueAsNumber);
    if (!Number.isSafeInteger(qty) || qty < 1) {
      showToast("Enter a positive whole unit quantity.", "error");
      return;
    }
    const locId = adjLocSelect.value;
    const summary = kpis.inventorySummary.find(l => l.id === locId);
    const delta = adjTypeSelect.value === "add" ? qty : -qty;
    if (summary && summary.available + delta < 0) {
      showToast(`Negative inventory blocked: ${summary.name} only has ${summary.available} available unit(s).`, "error");
      return;
    }
    state.stockAdjustments[locId] = (state.stockAdjustments[locId] || 0) + delta;
    const note = adjReasonInput.value.trim() || "Manual inventory adjustment";
    appendMovement(state, delta > 0 ? "Stock Increase" : "Stock Deduction", nameOf(locId), delta, note);
    appendActivity(state, "Inventory", `Adjusted ${nameOf(locId)} stock by ${delta > 0 ? "+" : ""}${delta}u (${note}).`, {
      reference: locId,
      quantity: Math.abs(delta),
    });
    showToast(`Updated ${nameOf(locId)} inventory by ${delta > 0 ? "+" : ""}${delta} units.`, "success");
    refresh();
  });

  // Immediate Stock Transfer Form (between locations, zero negative stock)
  const trFromSelect = selectControl(
    "transfer-from",
    scenario.locations.map(l => ({ id: l.id, name: l.name })),
    scenario.locations.find(l => l.kind === "warehouse")?.id || scenario.locations[0]?.id,
  );
  const trToSelect = selectControl(
    "transfer-to",
    scenario.locations.map(l => ({ id: l.id, name: l.name })),
    scenario.locations.find(l => l.kind === "shop")?.id || scenario.locations[1]?.id,
  );
  const trUnitsInput = numberInput("transfer-units", { min: 1, max: 99999, value: 4 });
  const trForm = el(
    "form",
    "form-grid",
    field("From Location", trFromSelect),
    field("To Location", trToSelect),
    field("Units to Transfer", trUnitsInput),
    el("div", "form-submit-row", (() => {
      const submit = btn("Transfer Immediate Stock", "secondary");
      submit.type = "submit";
      return submit;
    })()),
  );
  trForm.addEventListener("submit", e => {
    e.preventDefault();
    const fromId = trFromSelect.value;
    const toId = trToSelect.value;
    const qty = Math.floor(trUnitsInput.valueAsNumber);
    if (fromId === toId) {
      showToast("Source and destination locations must be different.", "error");
      return;
    }
    if (!Number.isSafeInteger(qty) || qty < 1) {
      showToast("Enter a positive whole transfer quantity.", "error");
      return;
    }
    const fromLoc = kpis.inventorySummary.find(l => l.id === fromId);
    if (!fromLoc || fromLoc.available < qty) {
      showToast(`Transfer blocked: ${nameOf(fromId)} only has ${fromLoc ? fromLoc.available : 0} available unit(s).`, "error");
      return;
    }
    state.stockAdjustments[fromId] = (state.stockAdjustments[fromId] || 0) - qty;
    state.stockAdjustments[toId] = (state.stockAdjustments[toId] || 0) + qty;
    appendMovement(state, "Inter-Site Transfer", `${nameOf(fromId)} -> ${nameOf(toId)}`, qty, "Direct stock reallocation");
    appendActivity(state, "Inventory", `Transferred ${qty}u from ${nameOf(fromId)} to ${nameOf(toId)}.`, {
      reference: `${fromId}->${toId}`,
      quantity: qty,
    });
    showToast(`Transferred ${qty} units from ${nameOf(fromId)} to ${nameOf(toId)}.`, "success");
    refresh();
  });

  const movementRows = state.movements.map(m =>
    el(
      "tr",
      "",
      el("td", "code", m.id),
      el("td", "", badge(m.type, m.delta < 0 ? "warning" : "covered")),
      el("td", "", m.location),
      el("td", "number", `${m.delta > 0 ? "+" : ""}${m.delta}u`),
      el("td", "", m.note),
      el("td", "", formatIsoTimestamp(m.timestamp)),
    ),
  );

  return [
    pageHeader(
      "Inventory Management",
      "Monitor shop & depot balances, prevent negative stock, perform adjustments/transfers, and audit movements.",
      btn("Export Inventory Report (CSV)", "secondary", () => {
        exportInventoryReportCsv(kpis);
        showToast("Exported inventory CSV report.", "success");
      }),
    ),
    lowAlertBanner,
    panel(
      "Live Network Inventory",
      el("div", "filter-inline", searchInput, filterSelect),
      filteredLocs.length
        ? dataTable(
          ["Location", "Type", "Opening", "Reserved Orders", "Dispatched Out", "Incoming", "Available Now", "Shortage", "Health"],
          rows,
          "Live inventory across locations",
        )
        : emptyState("No locations match filter", "Clear search or change location filter."),
    ),
    el("div", "grid-2",
      panel("Inventory Adjustment (Protected Against Negative Stock)", "Immediately updates opening balances", adjForm),
      panel("Direct Stock Transfer", "Reallocate available units across network locations", trForm)),
    panel(
      "Stock Movement History",
      `${state.movements.length} recorded movement(s)`,
      movementRows.length
        ? dataTable(["ID", "Movement Type", "Location / Route", "Delta", "Notes", "Timestamp"], movementRows, "Stock movement history")
        : emptyState("No stock movements yet", "Adjustments, transfers, and approved plan dispatches will be logged here."),
    ),
  ];
}

export function suppliersView(ctx) {
  const { scenario, state, bundle, nameOf } = ctx;
  const { kpis } = bundle;

  state.supSort = state.supSort ?? "cost";
  const sortSelect = selectControl("sup-sort", [
    { id: "cost", name: "Sort by Unit Cost (Lowest)" },
    { id: "capacity", name: "Sort by Capacity (Highest)" },
    { id: "eta", name: "Sort by Earliest ETA" },
  ], state.supSort);
  sortSelect.addEventListener("change", () => {
    state.supSort = sortSelect.value;
    ctx.refresh(sortSelect.id);
  });

  const rowsData = [
    {
      name: scenario.supplier,
      category: "Primary Contract Supplier",
      sourceKind: "Primary PO Schedule (Simulated Dataset)",
      unitPrice: null,
      capacity: kpis.deliveries.reduce((s, d) => s + d.units, 0),
      remaining: kpis.disruption.active ? 0 : kpis.deliveries.reduce((s, d) => s + d.units, 0),
      eta: kpis.deliveries[0]?.eta || "—",
      status: kpis.disruption.active ? "Disrupted (" + kpis.disruption.days + "d Pause)" : "Active — On Schedule",
      tone: kpis.disruption.active ? "risk" : "covered",
      orders: kpis.deliveries.map(d => `${d.id} (${d.units}u)`).join(", "),
      reliability: kpis.disruption.active ? "Paused / Unreliable" : "98% Scheduled (Demo)",
    },
    ...scenario.quotes.map(q => {
      const wh = scenario.locations.find(l => l.id === q.source && l.kind === "warehouse");
      const used = dispatchedUnits(state.dispatches, "quote", q.id);
      const remCap = Math.max(0, q.capacity - used);
      const avail = wh ? Math.min(remCap, Math.max(0, wh.stock - dispatchedUnits(state.dispatches, "source", wh.id))) : remCap;
      return {
        name: nameOf(q.source),
        category: q.kind === "warehouse transfer" ? "Internal Depot Route" : "Emergency Backup Supplier",
        sourceKind: "Simulated Quote Data",
        unitPrice: q.costPerUnit,
        capacity: q.capacity,
        remaining: avail,
        eta: q.eta,
        status: avail > 0 ? "Available" : "Exhausted",
        tone: avail > 0 ? "covered" : "warning",
        orders: `${q.id} -> ${q.destinations.map(nameOf).join(" / ")}`,
        reliability: q.kind === "warehouse transfer" ? "100% Internal Fleet (Demo)" : "94% Spot Availability (Demo)",
      };
    }),
  ];

  const sortedQuotes = [...rowsData].sort((a, b) => {
    if (state.supSort === "capacity") return b.remaining - a.remaining;
    if (state.supSort === "eta") return String(a.eta).localeCompare(String(b.eta));
    return (a.unitPrice ?? 9999) - (b.unitPrice ?? 9999);
  });

  const tableRows = sortedQuotes.map(r =>
    el(
      "tr",
      "",
      el("td", "", el("strong", "", r.name), el("small", "block muted", r.sourceKind)),
      el("td", "", r.category),
      el("td", "number", r.unitPrice !== null ? money(r.unitPrice) : "Contract"),
      el("td", "number", `${r.remaining} / ${r.capacity}u`),
      el("td", "", r.eta !== "—" ? when(r.eta) : "—"),
      el("td", "", r.reliability),
      el("td", "", badge(r.status, r.tone)),
      el("td", "code", r.orders),
    ),
  );

  const chartPanel = panel(
    "Supplier Cost vs Capacity Comparison",
    "Derived from active recovery quotes in pickups.json",
    renderGroupedBarChart({
      data: bundle.charts.supplierComparison,
      series: [
        { key: "costPerUnit", label: "Cost / Unit (₹)", color: "#FF765E" },
        { key: "capacity", label: "Max Units", color: "#00D9D0" },
      ],
    }),
  );

  const poPanel = panel(
    "Associated Purchase Orders",
    "Primary supplier delivery schedule",
    dataTable(
      ["PO ID", "Supplier", "Destination", "Units", "Dispatch Time", "Expected ETA", "Status"],
      kpis.deliveries.map(d =>
        el(
          "tr",
          "",
          el("td", "code", d.id),
          el("td", "", d.supplier),
          el("td", "", nameOf(d.location)),
          el("td", "number", `${d.units}u`),
          el("td", "", when(d.dispatch)),
          el("td", "", when(d.eta)),
          el("td", "", d.cancelled ? badge("Cancelled", "risk") : badge("Scheduled", "covered")),
        ),
      ),
      "Supplier purchase orders",
    ),
  );

  return [
    pageHeader(
      "Supplier Intelligence",
      "Compare primary contract schedules, internal depot routes, and emergency wholesale suppliers.",
      badge("Simulated Demo Dataset · Not Live Vendor API", "accent"),
    ),
    el(
      "div",
      "alert-item alert-info",
      el("div", "alert-body",
        el("strong", "", "Data Transparency Notice"),
        el("p", "", "All supplier reliability scores, pricing (₹20–₹40/unit), and ETAs come from the local simulated PS-03 dataset (`data/pickups.json`). No external live vendor APIs are connected in this prototype.")),
    ),
    panel(
      "Supplier & Route Comparison Matrix",
      sortSelect,
      dataTable(
        ["Supplier / Source", "Category", "Unit Price", "Available / Cap", "Delivery ETA", "Reliability", "Status", "Routes / POs"],
        tableRows,
        "Supplier comparison table",
      ),
    ),
    el("div", "grid-2", chartPanel, poPanel),
  ];
}

export function shopView(ctx) {
  const { scenario, state, bundle, shops, nameOf, refresh } = ctx;
  const { kpis } = bundle;

  state.shopFilter = state.shopFilter || shops[0]?.id || "all";
  state.shopDateFilter = state.shopDateFilter || "all";
  state.shopStatusFilter = state.shopStatusFilter || "all";
  state.shopPriorityFilter = state.shopPriorityFilter || "all";

  const shopSelect = selectControl("shop-location", [
    { id: "all", name: "All Shops" },
    ...shops.map(s => ({ id: s.id, name: s.name })),
  ], state.shopFilter);

  const uniqueDates = [...new Set(kpis.board.map(o => o.due.slice(0, 10)))].sort();
  const dateSelect = selectControl("shop-date-filter", [
    { id: "all", name: "All Dates" },
    ...uniqueDates.map(d => ({ id: d, name: shortDate(d) })),
  ], state.shopDateFilter);

  const statusSelect = selectControl("shop-status-filter", [
    { id: "all", name: "All Statuses" },
    { id: "covered", name: "Covered Only" },
    { id: "risk", name: "At Risk Only" },
  ], state.shopStatusFilter);

  const prioritySelect = selectControl("shop-priority-filter", [
    { id: "all", name: "All Priorities" },
    { id: "pinned", name: "Pinned (Cannot Slip)" },
    { id: "standard", name: "Standard" },
  ], state.shopPriorityFilter);

  shopSelect.addEventListener("change", () => { state.shopFilter = shopSelect.value; refresh(shopSelect.id); });
  dateSelect.addEventListener("change", () => { state.shopDateFilter = dateSelect.value; refresh(dateSelect.id); });
  statusSelect.addEventListener("change", () => { state.shopStatusFilter = statusSelect.value; refresh(statusSelect.id); });
  prioritySelect.addEventListener("change", () => { state.shopPriorityFilter = prioritySelect.value; refresh(prioritySelect.id); });

  const pinnedSet = new Set(state.pinnedOrders || []);
  const filteredOrders = kpis.board.filter(o => {
    if (state.shopFilter !== "all" && o.location !== state.shopFilter) return false;
    if (state.shopDateFilter !== "all" && o.due.slice(0, 10) !== state.shopDateFilter) return false;
    if (state.shopStatusFilter === "covered" && o.atRisk) return false;
    if (state.shopStatusFilter === "risk" && !o.atRisk) return false;
    if (state.shopPriorityFilter === "pinned" && !pinnedSet.has(o.id)) return false;
    if (state.shopPriorityFilter === "standard" && pinnedSet.has(o.id)) return false;
    return true;
  });

  // Shop inventory summary cards
  const visibleShops = state.shopFilter === "all" ? shops : shops.filter(s => s.id === state.shopFilter);
  const shopCards = el(
    "div",
    "kpi-grid kpi-grid-2",
    ...visibleShops.map(shop => {
      const inv = kpis.inventorySummary.find(l => l.id === shop.id);
      const shopOrders = kpis.board.filter(o => o.location === shop.id);
      const riskCount = shopOrders.filter(o => o.atRisk).length;
      return kpiCard({
        label: shop.name,
        value: `${inv?.stock ?? shop.stock}u opening · ${shopOrders.length - riskCount}/${shopOrders.length} covered`,
        tone: riskCount > 0 ? "risk" : "covered",
        hint: `Incoming transfers: ${inv?.incomingDispatches || 0}u · Active PO arrivals: ${inv?.incomingDeliveries || 0}u · ${riskCount} at risk`,
      });
    }),
  );

  const orderRows = filteredOrders.map(order => {
    const isPinned = pinnedSet.has(order.id);
    const pinBtn = btn(isPinned ? "★ Pinned" : "☆ Pin", isPinned ? "secondary" : "ghost", () => {
      const next = new Set(state.pinnedOrders || []);
      if (next.has(order.id)) next.delete(order.id);
      else next.add(order.id);
      state.pinnedOrders = [...next];
      appendActivity(state, "Planner", `${isPinned ? "Unpinned" : "Pinned"} ${order.id} (${nameOf(order.location)}) priority flag.`, {
        reference: order.id,
      });
      showToast(`${order.id} ${isPinned ? "unpinned" : "marked as Cannot Slip priority"}.`, "info");
      refresh();
    });
    return el(
      "tr",
      "",
      el("td", "code", order.id),
      el("td", "", nameOf(order.location)),
      el("td", "", when(order.due)),
      el("td", "number", `${order.units}u`),
      el("td", "number", `${order.available}u`),
      el("td", "", pickupStatusBadge(order)),
      el("td", "", pinBtn),
    );
  });

  const incomingTransfers = state.dispatches
    .filter(d => state.shopFilter === "all" || d.location === state.shopFilter)
    .map(d =>
      el(
        "tr",
        "",
        el("td", "code", d.id),
        el("td", "", nameOf(d.source)),
        el("td", "", nameOf(d.location)),
        el("td", "number", `${d.units}u`),
        el("td", "", when(d.eta)),
        el("td", "", badge(d.status || "Dispatched", d.status === "Delivered" ? "covered" : "accent")),
      ),
    );

  const atRiskVisible = filteredOrders.filter(o => o.atRisk);
  const callNotice = atRiskVisible.length
    ? el(
      "div",
      "alert-item alert-critical",
      el("div", "alert-body",
        el("strong", "", `Shortage Alert: ${atRiskVisible.length} Pickup(s) Need Replenishment or Customer Reschedule`),
        el("p", "", atRiskVisible.map(o => `${o.id} (${nameOf(o.location)}, ${when(o.due)}): short ${o.shortage}u`).join(" · "))),
      btn("Plan Recovery", "primary", () => ctx.navigate("planner")),
    )
    : null;

  return [
    pageHeader("Shop Operations", "Rau & Vijay Nagar pickup queues, deadline stock checks, priority pinning, and incoming transfers."),
    shopCards,
    callNotice,
    panel(
      "Customer Pickup Commitments",
      el("div", "filter-inline", shopSelect, dateSelect, statusSelect, prioritySelect),
      filteredOrders.length
        ? dataTable(
          ["Order", "Shop", "Pickup Deadline", "Units Needed", "Available at Deadline", "Stock Check", "Priority"],
          orderRows,
          "Shop pickup commitments",
        )
        : emptyState("No matching pickup commitments", "Adjust shop, date, status, or priority filters."),
    ),
    el("div", "grid-2",
      panel(
        "Incoming Transfers & Supplier Recoveries",
        `${incomingTransfers.length} incoming shipment(s)`,
        incomingTransfers.length
          ? dataTable(["Transfer ID", "Source", "Receiving Shop", "Units", "ETA", "Status"], incomingTransfers, "Incoming shop transfers")
          : emptyState("No transfers dispatched yet", "Approve a plan in Smart Recovery Planner or create a manual transfer in Warehouse & Dispatch."),
      ),
      buildShortageTimeline(
        scenario,
        visibleShops,
        kpis.board.filter(o => state.shopFilter === "all" || o.location === state.shopFilter),
        { title: "Upcoming Shop Pickup Timeline", pinnedOrders: state.pinnedOrders },
      )),
  ];
}

export function warehouseView(ctx) {
  const { scenario, state, bundle, warehouses, nameOf, refresh } = ctx;
  const { kpis } = bundle;

  const stockRows = warehouses.map(w => {
    const used = dispatchedUnits(state.dispatches, "source", w.id);
    const avail = Math.max(0, w.stock - used);
    return el(
      "tr",
      "",
      el("td", "", w.name),
      el("td", "number", `${w.stock}u`),
      el("td", "number", `${used}u`),
      el("td", "number available-cell", `${avail}u`),
    );
  });

  const routeRows = scenario.quotes.map(q => {
    const used = dispatchedUnits(state.dispatches, "quote", q.id);
    const rem = Math.max(0, q.capacity - used);
    return el(
      "tr",
      "",
      el("td", "code", q.id),
      el("td", "", nameOf(q.source)),
      el("td", "", q.kind),
      el("td", "number", money(q.costPerUnit)),
      el("td", "number", `${used} / ${q.capacity}u`),
      el("td", "number", `${rem}u`),
      el("td", "", when(q.eta)),
    );
  });

  // Manual Dispatch Form (supports both Warehouse Q-17 and Backup Q-22, defaulting to Q-17!)
  const quotes = scenario.quotes.filter(q => q.destinations.length);
  const selectedQuote = quotes.find(q => q.id === state.quoteSelection) || quotes[0];
  state.quoteSelection = selectedQuote?.id || "";
  if (selectedQuote && !selectedQuote.destinations.includes(state.destinationSelection)) {
    state.destinationSelection = selectedQuote.destinations[0];
  }

  let formNode;
  if (!selectedQuote) {
    formNode = emptyState("No dispatch routes available", "Configure recovery quotes in the scenario.");
  } else {
    const routeSelect = selectControl(
      "route",
      quotes.map(q => ({ id: q.id, name: `${nameOf(q.source)} · ${q.id} (${q.kind})` })),
      selectedQuote.id,
    );
    const destSelect = selectControl(
      "destination",
      selectedQuote.destinations.map(id => ({ id, name: nameOf(id) })),
      state.destinationSelection,
    );
    routeSelect.addEventListener("change", () => {
      state.quoteSelection = routeSelect.value;
      refresh(routeSelect.id);
    });
    destSelect.addEventListener("change", () => {
      state.destinationSelection = destSelect.value;
    });

    const limit = dispatchLimit(scenario, state.dispatches, selectedQuote);
    const unitsInput = numberInput("dispatch-units", { min: 1, max: Math.max(1, limit), value: limit > 0 ? Math.min(6, limit) : 0 });
    unitsInput.disabled = limit === 0;
    const submitBtn = btn("Record Manual Dispatch", "primary");
    submitBtn.id = "dispatch-submit";
    submitBtn.type = "submit";
    submitBtn.disabled = limit === 0;

    formNode = el(
      "form",
      "dispatch-form",
      el("div", "form-fields", field("Dispatch Route", routeSelect), field("Receiving Shop", destSelect), field("Units", unitsInput)),
      el("p", "muted mono", `ETA ${when(selectedQuote.eta)} · ${money(selectedQuote.costPerUnit)}/unit · ${limit ? `Max ${limit} units available` : "Route limit reached (stock, capacity, or budget exhausted)"}`),
      submitBtn,
    );
    formNode.addEventListener("submit", e => {
      e.preventDefault();
      try {
        const item = recordDispatch(scenario, state.dispatches, selectedQuote, destSelect.value, unitsInput.valueAsNumber, {
          mode: "manual",
          status: "Dispatched",
        });
        state.dispatches.push(item);
        const isWh = warehouses.some(w => w.id === item.source);
        appendMovement(state, isWh ? "Manual Warehouse Dispatch" : "Manual Backup Purchase", `${nameOf(item.source)} -> ${nameOf(item.location)}`, item.units, `${item.id} · ₹${item.cost}`);
        appendActivity(state, "Dispatch", `Manual dispatch ${item.id}: ${item.units}u from ${nameOf(item.source)} to ${nameOf(item.location)} (${money(item.cost)}).`, {
          reference: item.id,
          quantity: item.units,
          cost: item.cost,
        });
        showToast(`${item.id} recorded · ${item.units}u to ${nameOf(item.location)}.`, "success");
        refresh();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  // Approved Plan Executable Instructions Queue
  const planInstructions = state.dispatches.filter(d => d.mode === "approved-plan");
  const instructionRows = planInstructions.map(d => {
    const nextActionLabel = d.status === "Approved — Ready to Dispatch"
      ? "Mark In Transit"
      : d.status === "In Transit"
        ? "Confirm Delivered"
        : null;
    const nextStatus = d.status === "Approved — Ready to Dispatch" ? "In Transit" : "Delivered";

    return el(
      "tr",
      "",
      el("td", "code", d.id),
      el("td", "", d.planId || "—", el("small", "block muted", d.planName || "")),
      el("td", "", `${nameOf(d.source)} -> ${nameOf(d.location)}`),
      el("td", "number", `${d.units}u`),
      el("td", "", when(d.eta)),
      el("td", "number", money(d.cost)),
      el("td", "", badge(d.status, d.status === "Delivered" ? "covered" : d.status === "In Transit" ? "accent" : "warning")),
      el("td", "", nextActionLabel
        ? btn(nextActionLabel, "secondary", () => {
          d.status = nextStatus;
          appendActivity(state, "Dispatch", `Updated ${d.id} dispatch status to "${nextStatus}".`, {
            reference: d.id,
            quantity: d.units,
          });
          showToast(`${d.id} marked ${nextStatus}.`, "success");
          refresh();
        })
        : badge("Completed", "covered")),
    );
  });

  // Full Dispatch Log
  const logRows = state.dispatches.map(d =>
    el(
      "tr",
      "",
      el("td", "code", d.id),
      el("td", "", badge(d.mode === "approved-plan" ? "Plan Auto" : "Manual", d.mode === "approved-plan" ? "accent" : "neutral")),
      el("td", "", nameOf(d.source)),
      el("td", "", nameOf(d.location)),
      el("td", "", when(d.eta)),
      el("td", "number", `${d.units}u`),
      el("td", "number", money(d.cost)),
      el("td", "", badge(d.status || "Dispatched", d.status === "Delivered" ? "covered" : "neutral")),
    ),
  );

  return [
    pageHeader(
      "Warehouse & Dispatch Centre",
      `${scenario.product} · Remaining budget: ${money(kpis.remainingBudget)} · Manage approved instructions & manual dispatches.`,
      btn("Export Dispatch Report (CSV)", "secondary", () => {
        exportDispatchReportCsv(state.dispatches, nameOf);
        showToast("Exported dispatch CSV report.", "success");
      }),
    ),
    el("div", "grid-2",
      panel("Warehouse Stock", "Live depot balance",
        dataTable(["Warehouse", "Opening", "Dispatched", "Available"], stockRows, "Warehouse stock"),
      ),
      panel("Manual Dispatch Slip", `Budget left: ${money(kpis.remainingBudget)}`, formNode)),
    panel("Route Capacities & Recovery Quotes", "Active transfer and backup vendor headroom",
      dataTable(["Quote", "Source", "Type", "Unit Cost", "Used / Cap", "Remaining", "ETA"], routeRows, "Route capacities"),
    ),
    panel(
      "Executable Dispatch Instructions (From Approved Plans)",
      planInstructions.length ? `${planInstructions.length} instruction(s) queued` : "Approve a plan in Smart Recovery Planner to generate instructions",
      planInstructions.length
        ? dataTable(["Transfer", "Plan", "Route", "Units", "ETA", "Cost", "Status", "Action"], instructionRows, "Approved dispatch instructions")
        : emptyState("No approved plan instructions yet", "Generating recovery plans never auto-dispatches stock; approve a plan first."),
    ),
    panel(
      "Complete Dispatch History",
      `${state.dispatches.length} dispatch(es) · ${money(kpis.spent)} total spend`,
      logRows.length
        ? dataTable(["Transfer ID", "Origin", "Source", "Receiving Shop", "ETA", "Units", "Cost", "Status"], logRows, "Dispatch log")
        : emptyState("No dispatches recorded this shift", "Record a manual dispatch above or approve a recovery plan."),
    ),
  ];
}

export function simulatorView(ctx) {
  const { baseScenario, state, refresh } = ctx;
  if (!ctx.simDraft) {
    ctx.simDraft = defaultSimulationParams(baseScenario, state);
  }
  const sim = ctx.simDraft;
  const result = runWhatIfSimulation(baseScenario, state, sim);

  const makeSlider = (id, label, min, max, step, value, unitLabel, onChange) => {
    const range = el("input", "range-control");
    range.id = id;
    range.type = "range";
    range.min = String(min);
    range.max = String(max);
    range.step = String(step);
    range.value = String(value);

    const num = numberInput(id + "-num", { min, max, step, value });
    const sync = val => {
      const clamped = Math.max(min, Math.min(max, Number(val)));
      range.value = String(clamped);
      num.value = String(clamped);
      onChange(clamped);
      refresh(id);
    };
    range.addEventListener("input", () => sync(range.valueAsNumber));
    num.addEventListener("change", () => sync(num.valueAsNumber));

    return el(
      "div",
      "sim-control",
      el("div", "sim-control-top", el("label", "field-label", label, el("span", "muted", ` (${unitLabel})`)), num),
      range,
    );
  };

  const controlsPanel = panel(
    "Simulation Levers (Isolated Sandbox)",
    "Changes here do NOT modify the live scenario unless you click Apply Scenario",
    el(
      "div",
      "sim-grid",
      makeSlider("sim-budget", "Recovery Budget", 0, 3000, 50, sim.budget, `₹${sim.budget}`, v => { sim.budget = v; }),
      makeSlider("sim-days", "Supplier Shutdown Duration", 0, 14, 1, sim.shutdownDays, `${sim.shutdownDays} days`, v => { sim.shutdownDays = v; }),
      makeSlider("sim-wh", "Warehouse Stock", 0, 50, 1, sim.warehouseStock, `${sim.warehouseStock} units`, v => { sim.warehouseStock = v; }),
      makeSlider("sim-eta", "Backup Supplier ETA Shift", -12, 48, 1, sim.supplierEtaShiftHours, `${sim.supplierEtaShiftHours >= 0 ? "+" : ""}${sim.supplierEtaShiftHours}h`, v => { sim.supplierEtaShiftHours = v; }),
      makeSlider("sim-price", "Backup Supplier Unit Price", 10, 120, 5, sim.backupUnitPrice, `₹${sim.backupUnitPrice}/u`, v => { sim.backupUnitPrice = v; }),
      makeSlider("sim-demand", "Customer Demand Scale", 50, 200, 10, sim.demandScalePct, `${sim.demandScalePct}%`, v => { sim.demandScalePct = v; }),
      makeSlider("sim-cap", "Route Capacity Scale", 25, 200, 25, sim.routeCapacityScalePct, `${sim.routeCapacityScalePct}%`, v => { sim.routeCapacityScalePct = v; }),
    ),
    el(
      "div",
      "panel-footer-actions",
      btn("Reset Simulation", "ghost", () => {
        ctx.simDraft = defaultSimulationParams(baseScenario, state);
        showToast("Simulation parameters reset to current baseline.", "info");
        refresh();
      }),
      btn("Save Simulation Locally", "secondary", () => {
        const snap = {
          id: "SIM-" + String(state.savedSimulations.length + 1).padStart(3, "0"),
          timestamp: new Date().toISOString(),
          params: { ...sim },
          cost: result.simulated.recommended?.feasible ? result.simulated.recommended.totalCost : null,
          saved: result.simulated.recommended?.savedCount ?? 0,
          risk: result.simulated.recommended?.stillAtRiskCount ?? result.simulated.kpis.atRiskPickups,
          planName: result.simulated.recommended?.name || "Infeasible",
        };
        state.savedSimulations.unshift(snap);
        appendActivity(state, "Simulation", `Saved simulation ${snap.id}: budget ₹${sim.budget}, ${sim.shutdownDays}d pause, ETA shift ${sim.supplierEtaShiftHours}h.`, {
          reference: snap.id,
          cost: snap.cost,
        });
        showToast(`Saved ${snap.id} locally.`, "success");
        refresh();
      }),
      btn("Apply Scenario to Live System", "primary", () => {
        openModal({
          title: "Apply Simulated Parameters to Live System?",
          body: el("div", "modal-stack",
            el("p", "", "This will update your live operational scenario (budget, shutdown duration, warehouse stock adjustment, backup supplier pricing/ETA, and demand scale). Existing dispatches remain untouched."),
            el("p", "muted", result.deltas.summary)),
          actions: [
            close => btn("Cancel", "ghost", close),
            close => btn("Confirm & Apply to Live", "primary", () => {
              state.budgetOverride = sim.budget;
              state.disruption.days = sim.shutdownDays;
              state.disruption.active = sim.shutdownDays > 0;
              state.demandScalePct = sim.demandScalePct;
              Object.assign(state.stockAdjustments, result.simulated.stockAdjustments);
              Object.assign(state.quoteOverrides, result.simulated.quoteOverrides);
              appendActivity(state, "Scenario", `Applied simulated scenario to live state (budget ₹${sim.budget}, ${sim.shutdownDays}d shutdown, ${sim.warehouseStock}u depot).`, {
                reference: "SIM-APPLY",
              });
              showToast("Simulated scenario applied to live workspace!", "success");
              close();
              refresh();
            }),
          ],
        });
      }),
    ),
  );

  const origRec = result.original.recommended;
  const simRec = result.simulated.recommended;
  const fmtDelta = (val, prefix = "", suffix = "") => (val > 0 ? `+${prefix}${val}${suffix}` : val < 0 ? `-${prefix}${Math.abs(val)}${suffix}` : "0");

  const compareCards = el(
    "div",
    "kpi-grid kpi-grid-4",
    kpiCard({
      label: "Original vs Simulated Cost",
      value: simRec?.feasible ? money(simRec.totalCost) : "Infeasible",
      hint: `Original: ${origRec?.feasible ? money(origRec.totalCost) : "—"} · Delta: ${fmtDelta(result.deltas.costDelta, "₹")}`,
      tone: result.deltas.costDelta > 0 ? "warning" : "covered",
    }),
    kpiCard({
      label: "Pickups Saved (Rec.)",
      value: `${simRec?.savedCount ?? 0} / ${result.simulated.plansResult.atRiskCount}`,
      hint: `Original: ${origRec?.savedCount ?? 0} · Delta: ${fmtDelta(result.deltas.savedDelta)}`,
      tone: result.deltas.savedDelta < 0 ? "risk" : "covered",
    }),
    kpiCard({
      label: "Remaining At-Risk Pickups",
      value: simRec?.feasible ? simRec.stillAtRiskCount : result.simulated.kpis.atRiskPickups,
      hint: `Pre-recovery shortages: ${result.simulated.kpis.atRiskPickups} (${result.simulated.kpis.shortageUnits}u short)`,
      tone: (simRec?.stillAtRiskCount ?? result.simulated.kpis.atRiskPickups) > 0 ? "risk" : "covered",
    }),
    kpiCard({
      label: "Simulated Health Score",
      value: `${result.simulated.health.total} / 100`,
      hint: `${result.simulated.health.status} · Backup ETA: ${result.simulated.backupEta ? when(result.simulated.backupEta) : "—"}`,
      tone: result.simulated.health.tone,
    }),
  );

  const deltaAlert = el(
    "div",
    `alert-item ${result.deltas.recommendationChanged ? "alert-warning" : "alert-info"}`,
    el("div", "alert-body",
      el("strong", "", result.deltas.recommendationChanged ? "Recommendation Sensitivity Triggered" : "Recommendation Outcome Summary"),
      el("p", "", result.deltas.summary)),
  );

  const simPlanRows = result.simulated.plansResult.plans.map(p =>
    el(
      "tr",
      p.id === result.simulated.plansResult.recommendedId ? "row-highlight" : "",
      el("td", "", el("strong", "", p.code), " ", p.name),
      el("td", "", p.feasible ? badge("Feasible", "covered") : badge("Infeasible", "risk")),
      el("td", "number", p.feasible ? money(p.totalCost) : "—"),
      el("td", "number", `${p.savedCount}/${result.simulated.plansResult.atRiskCount}`),
      el("td", "number", String(p.stillAtRiskCount)),
      el("td", "number", `${p.warehouseUnits}u / ${p.supplierUnits}u`),
      el("td", "number", `${p.score.total}/100`),
      el("td", "", p.reason),
    ),
  );

  const savedRows = state.savedSimulations.map(s =>
    el(
      "tr",
      "",
      el("td", "code", s.id),
      el("td", "number", money(s.params.budget)),
      el("td", "number", `${s.params.shutdownDays}d`),
      el("td", "number", `${s.params.warehouseStock}u`),
      el("td", "number", `${s.params.supplierEtaShiftHours >= 0 ? "+" : ""}${s.params.supplierEtaShiftHours}h`),
      el("td", "", s.planName),
      el("td", "number", s.cost !== null ? money(s.cost) : "Infeasible"),
      el("td", "number", `${s.saved} saved / ${s.risk} risk`),
      el("td", "", btn("Load", "ghost", () => {
        ctx.simDraft = { ...s.params };
        showToast(`Loaded simulation ${s.id}.`, "info");
        refresh();
      })),
    ),
  );

  return [
    pageHeader("What-If Simulator", "Stress-test recovery budgets, supplier delays, warehouse stock, prices, and demand surges without altering live data."),
    controlsPanel,
    deltaAlert,
    compareCards,
    panel(
      "Simulated Strategy Matrix",
      "Calculated live from sandbox settings",
      dataTable(["Strategy", "Status", "Cost", "Saved", "At Risk", "WH / Sup", "Score", "Outcome"], simPlanRows, "Simulated recovery strategies"),
    ),
    panel(
      "Saved Simulation Snapshots",
      `${state.savedSimulations.length} saved locally`,
      savedRows.length
        ? dataTable(["Sim ID", "Budget", "Pause", "WH Stock", "ETA Shift", "Rec. Plan", "Cost", "Outcome", "Action"], savedRows, "Saved simulations")
        : emptyState("No saved simulations", "Adjust sliders above and click Save Simulation Locally to compare snapshots."),
    ),
  ];
}

export function activityView(ctx) {
  const { state, refresh } = ctx;
  state.actCatFilter = state.actCatFilter || "all";
  state.actSearch = state.actSearch || "";

  const categories = ["all", "Disruption", "Planner", "Approval", "Rejection", "Dispatch", "Inventory", "Simulation", "Scenario", "System"];
  const catSelect = selectControl("act-cat", categories.map(c => ({ id: c, name: c === "all" ? "All Categories" : c })), state.actCatFilter);
  const searchInput = textInput("act-search", { placeholder: "Search order ID, supplier, or note...", value: state.actSearch });

  catSelect.addEventListener("change", () => { state.actCatFilter = catSelect.value; refresh(catSelect.id); });
  searchInput.addEventListener("input", () => { state.actSearch = searchInput.value; refresh(searchInput.id); });

  const q = state.actSearch.trim().toLowerCase();
  const items = state.activities.filter(a => {
    if (state.actCatFilter !== "all" && a.category !== state.actCatFilter) return false;
    if (q && !a.description.toLowerCase().includes(q) && !String(a.reference).toLowerCase().includes(q)) return false;
    return true;
  });

  const rows = items.map(a =>
    el(
      "tr",
      "",
      el("td", "code", a.id),
      el("td", "", formatIsoTimestamp(a.timestamp)),
      el("td", "", badge(a.category, a.category === "Approval" ? "covered" : a.category === "Rejection" || a.category === "Disruption" ? "risk" : "neutral")),
      el("td", "", a.description),
      el("td", "code", a.reference || "—"),
      el("td", "number", a.quantity !== null && a.quantity !== undefined ? `${a.quantity}u` : "—"),
      el("td", "number", a.cost !== null && a.cost !== undefined ? money(a.cost) : "—"),
    ),
  );

  return [
    pageHeader(
      "Activity History",
      "Full audit trail of cancellations, strategy generation, human approvals, rejections, dispatches, and resets.",
      btn("Export Activity Log (CSV)", "secondary", () => {
        exportActivityHistoryCsv(state.activities);
        showToast("Exported activity history CSV.", "success");
      }),
    ),
    panel(
      "Audit Event Ledger",
      el("div", "filter-inline", searchInput, catSelect),
      rows.length
        ? dataTable(["Event", "Time (IST)", "Category", "Description", "Reference", "Qty", "Cost"], rows, "Activity history ledger")
        : emptyState("No matching events", "Adjust search or category filter."),
    ),
  ];
}

export function settingsView(ctx) {
  const { baseScenario, state, refresh } = ctx;

  const persistToggle = el("input");
  persistToggle.id = "setting-persist";
  persistToggle.type = "checkbox";
  persistToggle.checked = state.settings.persistLocal !== false;
  persistToggle.addEventListener("change", () => {
    state.settings.persistLocal = persistToggle.checked;
    if (!persistToggle.checked) clearPersistedState();
    appendActivity(state, "System", `Local persistence ${persistToggle.checked ? "enabled" : "disabled"}.`);
    showToast(`LocalStorage persistence ${persistToggle.checked ? "enabled" : "disabled"}.`, "info");
    refresh();
  });

  const warnInput = numberInput("setting-warn-pct", { min: 10, max: 100, step: 5, value: state.settings.budgetWarningPct ?? 80 });
  const savePrefBtn = btn("Save Preferences", "primary", () => {
    state.settings.budgetWarningPct = Math.max(10, Math.min(100, Math.round(warnInput.valueAsNumber || 80)));
    showToast("Preferences saved.", "success");
    refresh();
  });

  const presetSelect = selectControl("setting-preset", DEMO_PRESETS.map(p => ({ id: p.id, name: p.name })), state.presetId || "default");
  const loadPresetBtn = btn("Apply Demo Scenario", "secondary", () => {
    const preset = DEMO_PRESETS.find(p => p.id === presetSelect.value);
    if (!preset) return;
    Object.assign(state, preset.apply(baseScenario));
    state.dispatches = [];
    state.approvals = [];
    state.rejections = [];
    state.approvedFingerprints = [];
    appendActivity(state, "Scenario", `Switched demo scenario to "${preset.name}".`, { reference: preset.id });
    showToast(`Loaded "${preset.name}".`, "success");
    refresh();
  });

  const resetDemoBtn = btn("Reset Demonstration Scenario", "danger", () => {
    openModal({
      title: "Reset Demonstration Scenario?",
      body: el("p", "", "This restores the exact original PS-03 starting dataset (Seven Days Without a Supplier), clears dispatches, approvals, adjustments, and resets saved local state."),
      actions: [
        close => btn("Cancel", "ghost", close),
        close => btn("Confirm Reset", "danger", () => {
          clearPersistedState();
          const fresh = createInitialState(baseScenario);
          Object.keys(state).forEach(k => delete state[k]);
          Object.assign(state, fresh);
          state.activePage = "settings";
          ctx.simDraft = null;
          appendActivity(state, "System", "Reset demonstration scenario to original PS-03 baseline.");
          showToast("Demonstration scenario restored to pristine baseline.", "success");
          close();
          refresh();
        }),
      ],
    });
  });

  return [
    pageHeader("Settings & Demo Control", "Manage local persistence, budget alerts, demonstration presets, and printable reports.", btn("Print Executive Report", "secondary", () => window.print())),
    el(
      "div",
      "grid-2",
      panel(
        "Demonstration Mode & Reset",
        badge("DEMO MODE ACTIVE", "accent"),
        el("p", "muted", "This prototype runs 100% locally in your browser using the PS-03 Indore pickup dataset and localStorage persistence."),
        el("div", "controls-row", field("Sample Scenario Preset", presetSelect), loadPresetBtn),
        el("div", "panel-footer-actions", resetDemoBtn),
      ),
      panel(
        "Operational Preferences",
        "Persisted automatically in browser storage",
        el("label", "checkbox-row", persistToggle, el("span", "", "Save workspace state automatically in localStorage across browser reloads")),
        field("Budget Warning Threshold (%)", warnInput, "Triggers alert when spend or planned spend crosses this % of budget"),
        el("div", "panel-footer-actions", savePrefBtn),
      ),
    ),
    panel(
      "Google Gemini API Integration (gemini-3.5-flash-lite)",
      "Optional: connect your Gemini API key for live LLM insights in Demand Forecast (ML) and Nexora AI.",
      el(
        "div",
        "controls-row",
        (() => {
          const keyIn = el("input", "input-control");
          keyIn.type = "password";
          keyIn.placeholder = getStoredGeminiKey() ? "Gemini key saved (paste to update)" : "Paste GEMINI_API_KEY (AQ... or AIza...)";
          keyIn.style.minWidth = "260px";
          const saveKeyBtn = btn("Connect Gemini API", "primary btn-sm", async () => {
            const val = keyIn.value.trim();
            setStoredGeminiKey(val);
            if (ctx.backendOnline) {
              try {
                const r = await apiFetch("/api/settings/gemini-key", {
                  method: "POST",
                  body: JSON.stringify({ api_key: val }),
                });
                keyIn.value = "";
                showToast(r.configured ? "Gemini API (gemini-3.5-flash-lite) connected!" : "Cleared Gemini API key (using fallback).", "success");
                return;
              } catch (err) {
                showToast(err.message, "error");
                return;
              }
            }
            keyIn.value = "";
            showToast(val ? "Gemini API (gemini-3.5-flash-lite) saved for direct browser calls!" : "Cleared Gemini API key (using fallback).", "success");
          });
          return el("div", "controls-row", keyIn, saveKeyBtn);
        })(),
      ),
    ),
    panel(
      "Industry Scenario & RBAC Role Switcher",
      ctx.backendOnline ? `Signed in as ${ctx.currentUser?.full_name || "Admin"} (${ctx.currentUser?.role || "Administrator"})` : "Backend offline (static local mode)",
      el(
        "div",
        "controls-row",
        btn("Scenario A: Electrical (Official PS-03)", "primary btn-sm", () => ctx.switchAccount?.("admin@indore-retail.in")),
        btn("Scenario B: Electronics [SYNTHETIC]", "secondary btn-sm", () => ctx.switchAccount?.("admin@deccan-tech.in")),
        btn("Scenario C: Grocery [SYNTHETIC]", "secondary btn-sm", () => ctx.switchAccount?.("admin@malwa-fresh.in")),
      ),
      el(
        "div",
        "controls-row",
        btn("Role: Operations Manager", "ghost btn-sm", () => ctx.switchAccount?.("ops@indore-retail.in")),
        btn("Role: Procurement Manager", "ghost btn-sm", () => ctx.switchAccount?.("proc@indore-retail.in")),
        btn("Role: Warehouse Staff", "ghost btn-sm", () => ctx.switchAccount?.("warehouse@indore-retail.in")),
        btn("Role: Shop Staff", "ghost btn-sm", () => ctx.switchAccount?.("shop@indore-retail.in")),
        btn("Role: Read-only Analyst", "ghost btn-sm", () => ctx.switchAccount?.("analyst@indore-retail.in")),
      ),
    ),
    panel(
      "System Diagnostics & Dataset Integrity",
      "Verified against data/pickups.json",
      el(
        "div",
        "kv-grid",
        el("div", "kv-item", el("span", "muted", "Active Scenario"), el("strong", "", baseScenario.name)),
        el("div", "kv-item", el("span", "muted", "Pickup Orders Loaded"), el("strong", "number", String(baseScenario.orders.length))),
        el("div", "kv-item", el("span", "muted", "Locations Loaded"), el("strong", "number", String(baseScenario.locations.length))),
        el("div", "kv-item", el("span", "muted", "Recovery Quotes Loaded"), el("strong", "number", String(baseScenario.quotes.length))),
        el("div", "kv-item", el("span", "muted", "Persisted Dispatches"), el("strong", "number", String(state.dispatches.length))),
        el("div", "kv-item", el("span", "muted", "Audit Events"), el("strong", "number", String(state.activities.length))),
      ),
    ),
  ];
}
