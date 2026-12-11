const dayMs = 86_400_000;

/**
 * Determine whether a scheduled supplier delivery is cancelled under the current disruption state.
 * Accepts either a boolean (`cancelled`) for backward compatibility or a disruption config object.
 */
export function deliveryCancelled(delivery, scenario, cancelled) {
  const isActive = typeof cancelled === "object" && cancelled !== null ? Boolean(cancelled.active) : Boolean(cancelled);
  if (!isActive || delivery.status !== "scheduled") return false;

  const targetSupplier = (typeof cancelled === "object" && cancelled?.supplier) || scenario.supplier;
  const startDate = (typeof cancelled === "object" && cancelled?.start) || scenario.start;
  const durationDays = Number(
    (typeof cancelled === "object" && cancelled?.days !== undefined) ? cancelled.days : scenario.days,
  );

  if (delivery.supplier !== targetSupplier || !Number.isFinite(durationDays) || durationDays <= 0) {
    return false;
  }

  const start = Date.parse(startDate + "T00:00Z");
  const dispatch = Date.parse(delivery.dispatch.slice(0, 10) + "T00:00Z");
  const daysSinceStart = (dispatch - start) / dayMs;
  return daysSinceStart >= 0 && daysSinceStart < durationDays;
}

/**
 * Simulate chronological stock availability at every shop across deliveries, dispatches, and pickup deadlines.
 * A pickup that cannot be fulfilled completely by its deadline leaves stock intact for subsequent pickups.
 */
export function pickupBoard(scenario, cancelled, dispatches = []) {
  const stock = new Map(scenario.locations.map(location => [location.id, location.stock]));
  const deliveries = scenario.deliveries.filter(delivery => !deliveryCancelled(delivery, scenario, cancelled));
  const arrivals = [...deliveries, ...dispatches].sort((a, b) => a.eta.localeCompare(b.eta));
  const orders = [...scenario.orders].sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
  let receipt = 0;

  return orders.map(order => {
    while (receipt < arrivals.length && arrivals[receipt].eta <= order.due) {
      const delivery = arrivals[receipt++];
      stock.set(delivery.location, (stock.get(delivery.location) ?? 0) + delivery.units);
    }
    const available = stock.get(order.location) ?? 0;
    const atRisk = available < order.units;
    if (!atRisk) stock.set(order.location, available - order.units);
    return {
      ...order,
      atRisk,
      available,
      shortage: atRisk ? Math.max(0, order.units - available) : 0,
      remainingAfter: atRisk ? available : available - order.units,
    };
  });
}

/**
 * Build sorted list of ISO date strings covering the disruption horizon and all scheduled pickup dates.
 */
export function timelineDays(scenario, board) {
  const days = new Set(board.map(order => order.due.slice(0, 10)));
  const start = Date.parse(scenario.start + "T00:00Z");
  const totalDays = Math.max(1, Number(scenario.days) || 7);
  for (let offset = 0; offset < totalDays; offset++) {
    days.add(new Date(start + offset * dayMs).toISOString().slice(0, 10));
  }
  return [...days].sort();
}

export function dispatchedUnits(dispatches, field, id) {
  return dispatches
    .filter(dispatch => dispatch[field] === id)
    .reduce((total, dispatch) => total + dispatch.units, 0);
}

export function dispatchSpend(dispatches) {
  return dispatches.reduce((total, dispatch) => total + dispatch.cost, 0);
}

/**
 * Compute maximum additional units dispatchable on a given quote considering warehouse stock (if warehouse),
 * route capacity, and remaining recovery budget.
 */
export function dispatchLimit(scenario, dispatches, quote) {
  const warehouse = scenario.locations.find(location => location.id === quote.source);
  const stock = warehouse
    ? Math.max(0, warehouse.stock - dispatchedUnits(dispatches, "source", quote.source))
    : Infinity;
  const capacity = Math.max(0, quote.capacity - dispatchedUnits(dispatches, "quote", quote.id));
  const budget = Math.max(0, scenario.budget - dispatchSpend(dispatches));
  const affordable = quote.costPerUnit > 0 ? Math.floor(budget / quote.costPerUnit) : Infinity;
  return Math.max(0, Math.min(stock, capacity, affordable));
}

function nextTransferId(dispatches) {
  let maxNum = 0;
  for (const item of dispatches) {
    const match = /^TX-(\d+)$/.exec(String(item.id || ""));
    if (match) maxNum = Math.max(maxNum, Number(match[1]));
  }
  return "TX-" + String(Math.max(maxNum + 1, dispatches.length + 1)).padStart(3, "0");
}

/**
 * Validate and create a dispatch record without mutating the supplied array.
 */
export function recordDispatch(scenario, dispatches, quote, location, units, metadata = {}) {
  if (!quote || !quote.destinations.includes(location)) {
    throw new Error("Select a destination on this route.");
  }
  const limit = dispatchLimit(scenario, dispatches, quote);
  if (!Number.isSafeInteger(units) || units < 1 || units > limit) {
    throw new Error(
      limit
        ? "Enter a whole quantity from 1 to " + limit + "."
        : "No units can be dispatched on this route.",
    );
  }
  return {
    id: nextTransferId(dispatches),
    quote: quote.id,
    kind: quote.kind,
    source: quote.source,
    location,
    units,
    eta: quote.eta,
    costPerUnit: quote.costPerUnit,
    cost: units * quote.costPerUnit,
    status: metadata.status ?? "Dispatched",
    mode: metadata.mode ?? "manual",
    planId: metadata.planId ?? null,
    planName: metadata.planName ?? null,
    createdAt: metadata.createdAt ?? new Date().toISOString(),
  };
}

/**
 * Produce an immutable effective scenario merging live operational overrides (disruption window,
 * budget, stock adjustments, quote overrides, order demand overrides) onto the baseline JSON scenario.
 */
export function effectiveScenario(baseScenario, state = {}) {
  const adjustments = state.stockAdjustments || {};
  const quoteOverrides = state.quoteOverrides || {};
  const disruption = state.disruption || {};

  const start = disruption.start || baseScenario.start;
  const hasDays = disruption.days !== null && disruption.days !== undefined && disruption.days !== "";
  const days = hasDays && Number.isFinite(Number(disruption.days)) && Number(disruption.days) >= 0
    ? Number(disruption.days)
    : baseScenario.days;
  const supplier = disruption.supplier || baseScenario.supplier;
  const hasBudget = state.budgetOverride !== null && state.budgetOverride !== undefined && state.budgetOverride !== "";
  const budget = hasBudget && Number.isFinite(Number(state.budgetOverride)) && Number(state.budgetOverride) >= 0
    ? Number(state.budgetOverride)
    : baseScenario.budget;

  const locations = baseScenario.locations.map(loc => {
    const delta = Number(adjustments[loc.id] || 0);
    return {
      ...loc,
      baseStock: loc.stock,
      adjustment: delta,
      stock: Math.max(0, loc.stock + delta),
    };
  });

  const quotes = baseScenario.quotes.map(quote => {
    const patch = quoteOverrides[quote.id] || {};
    return {
      ...quote,
      capacity: patch.capacity !== undefined ? Math.max(0, Number(patch.capacity)) : quote.capacity,
      costPerUnit: patch.costPerUnit !== undefined ? Math.max(0, Number(patch.costPerUnit)) : quote.costPerUnit,
      eta: patch.eta || quote.eta,
    };
  });

  const orderScale = Number(state.demandScalePct ?? 100) / 100;
  const orders = baseScenario.orders.map(order => ({
    ...order,
    units: orderScale === 1 ? order.units : Math.max(1, Math.round(order.units * orderScale)),
  }));

  return {
    ...baseScenario,
    start,
    days,
    supplier,
    budget,
    locations,
    quotes,
    orders,
  };
}

/**
 * Compute per-location live inventory balances accounting for opening stock, adjustments, and dispatches.
 */
export function locationInventorySummary(scenario, cancelled, dispatches = []) {
  const activeDeliveries = scenario.deliveries.filter(d => !deliveryCancelled(d, scenario, cancelled));
  return scenario.locations.map(loc => {
    const outgoing = dispatchedUnits(dispatches, "source", loc.id);
    const incomingDispatches = dispatchedUnits(dispatches, "location", loc.id);
    const incomingDeliveries = activeDeliveries
      .filter(d => d.location === loc.id)
      .reduce((sum, d) => sum + d.units, 0);
    const committedOrders = scenario.orders
      .filter(o => o.location === loc.id)
      .reduce((sum, o) => sum + o.units, 0);
    const available = Math.max(0, loc.stock - outgoing);
    return {
      ...loc,
      outgoing,
      incomingDispatches,
      incomingDeliveries,
      committedOrders,
      available,
      projectedNet: available + incomingDispatches + incomingDeliveries - committedOrders,
    };
  });
}

/**
 * Shift an ISO local datetime string (`YYYY-MM-DDTHH:MM`) by `deltaHours` hours while keeping IST formatting.
 */
export function shiftLocalIso(isoValue, deltaHours) {
  if (!deltaHours) return isoValue;
  const ms = Date.parse((isoValue.includes("T") ? isoValue : isoValue + "T00:00") + "+05:30");
  if (!Number.isFinite(ms)) return isoValue;
  const shifted = new Date(ms + deltaHours * 3_600_000);
  const ist = new Date(shifted.getTime() + 19_800_000);
  return ist.toISOString().slice(0, 16);
}
