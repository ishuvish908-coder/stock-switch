import {
  deliveryCancelled,
  pickupBoard,
  timelineDays,
  dispatchSpend,
  locationInventorySummary,
} from "./operations.mjs";
import { generateRecoveryPlans } from "./planner.mjs";

export function isDisruptionActive(state) {
  return Boolean(state?.disruption?.active ?? state?.cancelled);
}

export function disruptionConfig(scenario, state) {
  return {
    active: isDisruptionActive(state),
    supplier: state?.disruption?.supplier || scenario.supplier,
    start: state?.disruption?.start || scenario.start,
    days: state?.disruption?.days ?? scenario.days,
  };
}

/**
 * Compute all core operational KPIs from the current scenario, disruption state, and dispatches.
 */
export function computeKPIs(scenario, state) {
  const dispatches = state?.dispatches || [];
  const dConfig = disruptionConfig(scenario, state);
  const board = pickupBoard(scenario, dConfig, dispatches);
  const baselineBoard = pickupBoard(scenario, false, []);
  const disruptedNoRecovery = pickupBoard(scenario, dConfig, []);

  const totalPickups = board.length;
  const atRiskOrders = board.filter(o => o.atRisk);
  const atRiskPickups = atRiskOrders.length;
  const coveredPickups = totalPickups - atRiskPickups;

  const totalDemandUnits = board.reduce((s, o) => s + o.units, 0);
  const shortageUnits = atRiskOrders.reduce((s, o) => s + o.shortage, 0);

  const inventorySummary = locationInventorySummary(scenario, dConfig, dispatches);
  const warehouses = inventorySummary.filter(l => l.kind === "warehouse");
  const shops = inventorySummary.filter(l => l.kind === "shop");

  const warehouseOpening = warehouses.reduce((s, l) => s + l.stock, 0);
  const warehouseStock = warehouses.reduce((s, l) => s + l.available, 0);
  const shopOpening = shops.reduce((s, l) => s + l.stock, 0);
  const totalInventory = inventorySummary.reduce((s, l) => s + l.available, 0);

  const budget = scenario.budget;
  const spent = dispatchSpend(dispatches);
  const remainingBudget = Math.max(0, budget - spent);
  const budgetUtilizationPct = budget > 0 ? Math.min(100, Math.round((spent / budget) * 1000) / 10) : 0;

  const warehouseDispatched = warehouses.reduce((s, l) => s + l.outgoing, 0);
  const warehouseUtilizationPct = warehouseOpening > 0
    ? Math.round((warehouseDispatched / warehouseOpening) * 1000) / 10
    : 0;

  const totalDispatchedUnits = dispatches.reduce((s, d) => s + d.units, 0);
  const supplierDispatchedUnits = dispatches
    .filter(d => !scenario.locations.some(l => l.id === d.source && l.kind === "warehouse"))
    .reduce((s, d) => s + d.units, 0);
  const supplierDependencyPct = totalDispatchedUnits > 0
    ? Math.round((supplierDispatchedUnits / totalDispatchedUnits) * 1000) / 10
    : 0;

  const initiallyAtRiskIds = new Set(disruptedNoRecovery.filter(o => o.atRisk).map(o => o.id));
  const recoveredPickups = board.filter(o => initiallyAtRiskIds.has(o.id) && !o.atRisk).length;
  const recoverySuccessRate = initiallyAtRiskIds.size > 0
    ? Math.round((recoveredPickups / initiallyAtRiskIds.size) * 1000) / 10
    : (atRiskPickups === 0 ? 100 : 0);

  const deliveries = scenario.deliveries.map(d => ({
    ...d,
    cancelled: deliveryCancelled(d, scenario, dConfig),
  }));
  const cancelledDeliveries = deliveries.filter(d => d.cancelled);
  const affectedShopIds = [...new Set([
    ...cancelledDeliveries.map(d => d.location),
    ...atRiskOrders.map(o => o.location),
  ])];

  return {
    disruption: dConfig,
    board,
    baselineBoard,
    disruptedNoRecovery,
    inventorySummary,
    deliveries,
    cancelledDeliveries,
    affectedShopIds,
    totalPickups,
    atRiskPickups,
    coveredPickups,
    recoveredPickups,
    initiallyAtRiskCount: initiallyAtRiskIds.size,
    totalDemandUnits,
    shortageUnits,
    warehouseOpening,
    warehouseStock,
    warehouseDispatched,
    shopOpening,
    totalInventory,
    budget,
    spent,
    remainingBudget,
    budgetUtilizationPct,
    warehouseUtilizationPct,
    totalDispatchedUnits,
    supplierDispatchedUnits,
    supplierDependencyPct,
    recoverySuccessRate,
    firstShortage: atRiskOrders[0] || null,
  };
}

/**
 * Compute transparent 4-factor Supply Chain Health Score (0-100).
 */
export function computeHealthScore(scenario, kpis) {
  const coverage = (kpis.coveredPickups / Math.max(1, kpis.totalPickups)) * 40;
  const shortage = Math.max(0, 1 - kpis.shortageUnits / Math.max(1, kpis.totalDemandUnits)) * 25;

  const totalDeliv = Math.max(1, kpis.deliveries.length);
  const cancelledRatio = kpis.cancelledDeliveries.length / totalDeliv;
  const stability = kpis.disruption.active ? Math.max(0, 20 - cancelledRatio * 20) : 20;

  const whRatio = kpis.shortageUnits > 0
    ? Math.min(1, kpis.warehouseStock / kpis.shortageUnits)
    : (kpis.warehouseOpening > 0 ? Math.min(1, kpis.warehouseStock / kpis.warehouseOpening) : 1);
  const budgetRatio = kpis.budget > 0 ? Math.min(1, kpis.remainingBudget / kpis.budget) : 0;
  const readiness = whRatio * 7.5 + budgetRatio * 7.5;

  const total = Math.round(Math.min(100, Math.max(0, coverage + shortage + stability + readiness)));
  let status = "Critical";
  let tone = "risk";
  if (total >= 85) { status = "Optimal"; tone = "covered"; }
  else if (total >= 65) { status = "Resilient"; tone = "accent"; }
  else if (total >= 45) { status = "Strained"; tone = "warning"; }

  return {
    total,
    status,
    tone,
    components: [
      { label: "Pickup Fulfillment (40 pts)", score: Number(coverage.toFixed(1)), max: 40, detail: `${kpis.coveredPickups}/${kpis.totalPickups} pickups covered` },
      { label: "Unit Coverage Ratio (25 pts)", score: Number(shortage.toFixed(1)), max: 25, detail: `${kpis.shortageUnits} units short of ${kpis.totalDemandUnits} demanded` },
      { label: "Supplier Continuity (20 pts)", score: Number(stability.toFixed(1)), max: 20, detail: `${kpis.cancelledDeliveries.length}/${kpis.deliveries.length} deliveries paused` },
      { label: "Recovery Buffer (15 pts)", score: Number(readiness.toFixed(1)), max: 15, detail: `${kpis.warehouseStock} depot units · ₹${kpis.remainingBudget} budget` },
    ],
  };
}

/**
 * Generate actionable operational alerts based on live shortages, stock, budget, and disruption status.
 */
export function computeAlerts(scenario, state, kpis, plansResult) {
  const alerts = [];
  const nameOf = id => scenario.locations.find(l => l.id === id)?.name ?? id;
  const warnPct = Number(state?.settings?.budgetWarningPct ?? 80);

  if (kpis.disruption.active) {
    alerts.push({
      id: "alert-disruption",
      severity: kpis.atRiskPickups > 0 ? "critical" : "info",
      title: `Supplier Disruption Active · ${kpis.disruption.supplier}`,
      detail: `${kpis.disruption.days}-day dispatch pause from ${kpis.disruption.start}. ${kpis.cancelledDeliveries.length} purchase order(s) cancelled (${kpis.cancelledDeliveries.reduce((s, d) => s + d.units, 0)} units).`,
      page: "disruption",
      actionLabel: "Inspect Disruption",
    });
  }

  if (kpis.firstShortage) {
    const first = kpis.firstShortage;
    alerts.push({
      id: "alert-first-shortage",
      severity: "critical",
      title: `Critical Shortage · ${first.id} at ${nameOf(first.location)}`,
      detail: `Pickup deadline ${first.due.replace("T", " ")} IST requires ${first.units} units, only ${first.available} available (short ${first.shortage} units). ${kpis.atRiskPickups} total pickup(s) at risk.`,
      page: "planner",
      actionLabel: "Open Recovery Planner",
    });
  }

  if (kpis.shortageUnits > 0 && kpis.warehouseStock < kpis.shortageUnits) {
    alerts.push({
      id: "alert-warehouse-insufficient",
      severity: "warning",
      title: "Insufficient Warehouse Stock",
      detail: `Remaining depot stock (${kpis.warehouseStock} units) is ${kpis.shortageUnits - kpis.warehouseStock} units below total pickup shortage (${kpis.shortageUnits} units). External sourcing required for full recovery.`,
      page: "suppliers",
      actionLabel: "Compare Suppliers",
    });
  }

  const feasiblePlans = (plansResult?.plans || []).filter(p => p.feasible && !p.noActionNeeded);
  const recommended = plansResult?.plans?.find(p => p.id === plansResult.recommendedId);
  if (kpis.remainingBudget <= 0 && kpis.atRiskPickups > 0) {
    alerts.push({
      id: "alert-budget-exhausted",
      severity: "critical",
      title: "Recovery Budget Exhausted",
      detail: `₹${kpis.spent} of ₹${kpis.budget} spent. No budget remains for further transfers or supplier purchases.`,
      page: "simulator",
      actionLabel: "Test Budget Increase",
    });
  } else if (kpis.budgetUtilizationPct >= warnPct || (recommended?.feasible && kpis.budget > 0 && ((kpis.spent + recommended.totalCost) / kpis.budget) * 100 >= warnPct)) {
    const projectedPct = recommended?.feasible ? Math.round(((kpis.spent + recommended.totalCost) / kpis.budget) * 100) : kpis.budgetUtilizationPct;
    alerts.push({
      id: "alert-budget-warning",
      severity: "warning",
      title: "Budget Threshold Warning",
      detail: `Current spend is ₹${kpis.spent} (${kpis.budgetUtilizationPct}%). Executing ${recommended?.name || "top plan"} brings budget utilization to ${projectedPct}% of ₹${kpis.budget}.`,
      page: "planner",
      actionLabel: "Review Plan Cost",
    });
  }

  if (kpis.atRiskPickups > 0 && !feasiblePlans.length) {
    alerts.push({
      id: "alert-no-feasible",
      severity: "critical",
      title: "No Feasible Recovery Strategy Found",
      detail: plansResult?.plans?.[0]?.reason || "Current stock, capacity, ETA, or budget constraints prevent rescuing remaining pickups.",
      page: "simulator",
      actionLabel: "Adjust in Simulator",
    });
  }

  if (kpis.disruption.active && kpis.atRiskPickups === 0) {
    alerts.push({
      id: "alert-recovered",
      severity: "success",
      title: "All Disrupted Pickups Protected",
      detail: `100% of customer pickups (${kpis.totalPickups}/${kpis.totalPickups}) are covered on time despite the ${kpis.disruption.supplier} disruption.`,
      page: "warehouse",
      actionLabel: "View Dispatch Log",
    });
  }

  return alerts;
}

/**
 * Compile all datasets required for charts on Executive Overview and Impact Analytics.
 */
export function computeAnalyticsBundle(scenario, state) {
  const kpis = computeKPIs(scenario, state);
  const plansResult = generateRecoveryPlans(scenario, kpis.disruption, state?.dispatches || [], {
    pinnedOrders: state?.pinnedOrders || [],
  });
  const health = computeHealthScore(scenario, kpis);
  const alerts = computeAlerts(scenario, state, kpis, plansResult);

  // Use disruption recovery benchmark for strategy comparison charts even after a plan is approved
  const benchmarkPlans = (kpis.disruption.active && plansResult.atRiskCount === 0 && kpis.initiallyAtRiskCount > 0)
    ? generateRecoveryPlans(scenario, kpis.disruption, [], { pinnedOrders: state?.pinnedOrders || [] })
    : plansResult;

  // 1. Pickup recovery comparison
  const pickupComparison = [
    { label: "Baseline", covered: kpis.baselineBoard.filter(o => !o.atRisk).length, atRisk: kpis.baselineBoard.filter(o => o.atRisk).length },
    ...(kpis.disruption.active
      ? [{ label: "Disrupted", covered: kpis.disruptedNoRecovery.filter(o => !o.atRisk).length, atRisk: kpis.disruptedNoRecovery.filter(o => o.atRisk).length }]
      : []),
    { label: "Current", covered: kpis.coveredPickups, atRisk: kpis.atRiskPickups },
    ...benchmarkPlans.plans.map(p => ({
      label: p.code,
      covered: p.feasible ? p.totalCoveredAfter : kpis.disruptedNoRecovery.filter(o => !o.atRisk).length,
      atRisk: p.feasible ? p.stillAtRiskCount : kpis.initiallyAtRiskCount,
    })),
  ];

  // 2. Recovery cost by strategy
  const strategyCosts = benchmarkPlans.plans.map(p => ({
    label: p.code,
    name: p.name,
    cost: p.feasible ? p.totalCost : 0,
    feasible: p.feasible,
    saved: p.savedCount,
    score: p.score.total,
    isRecommended: p.id === benchmarkPlans.recommendedId,
  }));

  // 3. Inventory distribution across locations
  const inventoryDistribution = kpis.inventorySummary.map(loc => ({
    label: loc.name.replace(" shop", "").replace(" warehouse", " WH"),
    available: loc.available,
    dispatchedOut: loc.outgoing,
    incoming: loc.incomingDispatches + loc.incomingDeliveries,
    committed: loc.committedOrders,
  }));

  // 4. Supplier & route comparison
  const supplierComparison = scenario.quotes.map(q => ({
    id: q.id,
    label: q.source.length > 18 ? q.source.slice(0, 16) + "…" : q.source,
    fullName: q.source,
    kind: q.kind,
    costPerUnit: q.costPerUnit,
    capacity: q.capacity,
    eta: q.eta,
  }));

  // 5. Daily disruption timeline
  const days = timelineDays(scenario, kpis.board);
  const dailyTimeline = days.map(dayIso => {
    const dayOrders = kpis.board.filter(o => o.due.slice(0, 10) === dayIso);
    const coveredUnits = dayOrders.filter(o => !o.atRisk).reduce((s, o) => s + o.units, 0);
    const shortUnits = dayOrders.reduce((s, o) => s + o.shortage, 0);
    const partialUnits = dayOrders.filter(o => o.atRisk).reduce((s, o) => s + o.available, 0);
    return {
      date: dayIso,
      label: dayIso.slice(5),
      demandUnits: dayOrders.reduce((s, o) => s + o.units, 0),
      coveredUnits,
      shortUnits,
      partialUnits,
      orderCount: dayOrders.length,
      atRiskCount: dayOrders.filter(o => o.atRisk).length,
    };
  });

  // 6. Budget utilization
  const recommended = plansResult.plans.find(p => p.id === plansResult.recommendedId);
  const projectedAddedSpend = (recommended?.feasible && !recommended?.noActionNeeded) ? recommended.totalCost : 0;
  const budgetSlices = [
    { label: "Spent", value: kpis.spent, color: "#00D9D0" },
    { label: "Planned", value: Math.min(kpis.remainingBudget, projectedAddedSpend), color: "#FF765E" },
    { label: "Remaining", value: Math.max(0, kpis.remainingBudget - projectedAddedSpend), color: "#082426" },
  ];

  return {
    kpis,
    health,
    alerts,
    plansResult,
    charts: {
      pickupComparison,
      strategyCosts,
      inventoryDistribution,
      supplierComparison,
      dailyTimeline,
      budgetSlices,
    },
  };
}
