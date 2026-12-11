import {
  pickupBoard,
  dispatchedUnits,
  dispatchSpend,
} from "./operations.mjs";

const STRATEGY_DEFS = [
  {
    id: "plan-a",
    code: "PLAN A",
    key: "lowest-cost",
    name: "Lowest Cost",
    subtitle: "Minimise recovery expenditure while fixing urgent shortages",
    badge: "Cost Minimizer",
  },
  {
    id: "plan-b",
    code: "PLAN B",
    key: "max-pickups",
    name: "Maximum Pickups Saved",
    subtitle: "Prioritise the highest number of on-time customer pickups",
    badge: "Fulfillment First",
  },
  {
    id: "plan-c",
    code: "PLAN C",
    key: "balanced",
    name: "Balanced Recovery",
    subtitle: "Optimize pickups saved, deadline urgency, and budget efficiency",
    badge: "Recommended",
  },
  {
    id: "plan-d",
    code: "PLAN D",
    key: "warehouse-first",
    name: "Warehouse-First Recovery",
    subtitle: "Exhaust internal warehouse stock before external supplier spend",
    badge: "Internal Stock First",
  },
  {
    id: "plan-e",
    code: "PLAN E",
    key: "supplier-first",
    name: "Alternative Supplier Recovery",
    subtitle: "Prioritise backup suppliers and preserve depot buffer stock",
    badge: "External Backup",
  },
];

function isWarehouseQuote(scenario, quote) {
  return quote.kind === "warehouse transfer" || scenario.locations.some(loc => loc.id === quote.source);
}

function sortQuotesForMode(scenario, quotes, mode) {
  return [...quotes].sort((a, b) => {
    const aIsWh = isWarehouseQuote(scenario, a) ? 0 : 1;
    const bIsWh = isWarehouseQuote(scenario, b) ? 0 : 1;

    if (mode === "warehouse-first" && aIsWh !== bIsWh) return aIsWh - bIsWh;
    if ((mode === "supplier-first" || mode === "supplier-only") && aIsWh !== bIsWh) return bIsWh - aIsWh;

    if (mode === "max-pickups") {
      return a.eta.localeCompare(b.eta) || a.costPerUnit - b.costPerUnit || aIsWh - bIsWh;
    }
    return a.costPerUnit - b.costPerUnit || a.eta.localeCompare(b.eta) || aIsWh - bIsWh;
  });
}

/**
 * Generate candidate subsets of currently at-risk orders.
 * Uses exhaustive enumeration up to 10 at-risk orders, and deterministic heuristic pools beyond 10.
 */
function buildTargetSubsets(atRiskOrders, pinnedSet) {
  const n = atRiskOrders.length;
  if (n === 0) return [];
  const subsets = [];

  if (n <= 10) {
    const total = 1 << n;
    for (let mask = 1; mask < total; mask++) {
      const group = [];
      for (let i = 0; i < n; i++) {
        if (mask & (1 << i)) group.push(atRiskOrders[i]);
      }
      subsets.push(group);
    }
    return subsets;
  }

  // Deterministic large-scenario fallback (> 10 at-risk orders)
  const byDeadline = [...atRiskOrders];
  const byShortage = [...atRiskOrders].sort((a, b) => a.shortage - b.shortage || a.due.localeCompare(b.due));
  const byPinned = [...atRiskOrders].sort((a, b) => {
    const ap = pinnedSet.has(a.id) ? 0 : 1;
    const bp = pinnedSet.has(b.id) ? 0 : 1;
    return ap - bp || a.due.localeCompare(b.due);
  });

  const seen = new Set();
  const addPool = list => {
    for (let len = 1; len <= list.length; len++) {
      const slice = list.slice(0, len);
      const key = slice.map(o => o.id).sort().join(",");
      if (!seen.has(key)) {
        seen.add(key);
        subsets.push(slice);
      }
    }
  };
  addPool(byDeadline);
  addPool(byShortage);
  addPool(byPinned);
  for (const order of atRiskOrders) {
    if (!seen.has(order.id)) {
      seen.add(order.id);
      subsets.push([order]);
    }
  }
  return subsets;
}

/**
 * Allocate dispatches on top of existingDispatches to cover every order in `targetSubset`.
 * Re-validates via `pickupBoard` so stock arrival timing and FIFO shop consumption are exact.
 */
function allocateSubset(scenario, cancelled, existingDispatches, targetSubset, mode) {
  const sortedTargets = [...targetSubset].sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
  const remBudgetInit = Math.max(0, scenario.budget - dispatchSpend(existingDispatches));
  const remStock = new Map();
  for (const loc of scenario.locations) {
    if (loc.kind === "warehouse") {
      remStock.set(loc.id, Math.max(0, loc.stock - dispatchedUnits(existingDispatches, "source", loc.id)));
    }
  }
  const remCap = new Map();
  for (const quote of scenario.quotes) {
    remCap.set(quote.id, Math.max(0, quote.capacity - dispatchedUnits(existingDispatches, "quote", quote.id)));
  }

  let remBudget = remBudgetInit;
  const allocatedByKey = new Map(); // `${quote.id}::${location}` -> allocation object
  const sortedQuotes = sortQuotesForMode(scenario, scenario.quotes, mode)
    .filter(q => mode !== "supplier-only" || !isWarehouseQuote(scenario, q));

  const buildProposedList = () => [...allocatedByKey.values()].map(item => ({
    quote: item.quoteId,
    kind: item.kind,
    source: item.source,
    location: item.location,
    units: item.units,
    eta: item.eta,
    costPerUnit: item.costPerUnit,
    cost: item.units * item.costPerUnit,
  }));

  for (const target of sortedTargets) {
    // Up to 3 passes per order in case an earlier un-targeted order consumes earlier-arriving stock
    for (let pass = 0; pass < 3; pass++) {
      const testBoard = pickupBoard(scenario, cancelled, [...existingDispatches, ...buildProposedList()]);
      const current = testBoard.find(o => o.id === target.id);
      if (!current || !current.atRisk) break;

      let deficit = current.units - current.available;
      if (deficit <= 0) break;

      const eligible = sortedQuotes.filter(q => q.destinations.includes(target.location) && q.eta <= target.due);
      let movedAny = false;

      for (const q of eligible) {
        if (deficit <= 0) break;
        const stockCap = remStock.has(q.source) ? remStock.get(q.source) : Infinity;
        const routeCap = remCap.get(q.id) ?? 0;
        const budgetCap = q.costPerUnit > 0 ? Math.floor(remBudget / q.costPerUnit) : Infinity;
        const maxSend = Math.max(0, Math.min(deficit, stockCap, routeCap, budgetCap));
        if (maxSend <= 0) continue;

        const key = `${q.id}::${target.location}`;
        const prev = allocatedByKey.get(key);
        if (prev) {
          prev.units += maxSend;
        } else {
          allocatedByKey.set(key, {
            quoteId: q.id,
            kind: q.kind,
            source: q.source,
            location: target.location,
            units: maxSend,
            eta: q.eta,
            costPerUnit: q.costPerUnit,
          });
        }
        if (remStock.has(q.source)) remStock.set(q.source, remStock.get(q.source) - maxSend);
        remCap.set(q.id, routeCap - maxSend);
        remBudget -= maxSend * q.costPerUnit;
        deficit -= maxSend;
        movedAny = true;
      }

      if (!movedAny) return null;
    }

    const verifyTarget = pickupBoard(scenario, cancelled, [...existingDispatches, ...buildProposedList()])
      .find(o => o.id === target.id);
    if (!verifyTarget || verifyTarget.atRisk) return null;
  }

  const proposedDispatches = buildProposedList();
  if (!proposedDispatches.length) return null;

  // Final authoritative verification against pickupBoard and all resource ceilings
  const finalBoard = pickupBoard(scenario, cancelled, [...existingDispatches, ...proposedDispatches]);
  const baseBoard = pickupBoard(scenario, cancelled, existingDispatches);
  const baseRiskIds = new Set(baseBoard.filter(o => o.atRisk).map(o => o.id));
  const savedOrders = finalBoard.filter(o => baseRiskIds.has(o.id) && !o.atRisk);
  if (!savedOrders.length) return null;

  const totalCost = proposedDispatches.reduce((s, d) => s + d.cost, 0);
  if (totalCost > remBudgetInit) return null;

  const warehouseUnits = proposedDispatches
    .filter(d => scenario.locations.some(l => l.id === d.source && l.kind === "warehouse"))
    .reduce((s, d) => s + d.units, 0);
  const supplierUnits = proposedDispatches
    .filter(d => !scenario.locations.some(l => l.id === d.source && l.kind === "warehouse"))
    .reduce((s, d) => s + d.units, 0);

  return {
    dispatches: proposedDispatches,
    finalBoard,
    savedOrders,
    remainingAtRisk: finalBoard.filter(o => o.atRisk),
    totalUnits: warehouseUnits + supplierUnits,
    warehouseUnits,
    supplierUnits,
    totalCost,
    budgetRemaining: remBudgetInit - totalCost,
  };
}

/**
 * Calculate transparent Recovery Intelligence Score (0-100) for a candidate recovery outcome.
 */
export function scoreRecoveryCandidate(scenario, baseBoard, candidate, remBudget, pinnedSet) {
  const baseAtRisk = baseBoard.filter(o => o.atRisk);
  if (!baseAtRisk.length) {
    return { total: 100, coverage: 45, urgency: 20, budget: 20, efficiency: 15 };
  }
  if (!candidate || !candidate.savedOrders.length) {
    return { total: 0, coverage: 0, urgency: 0, budget: 0, efficiency: 0 };
  }

  const savedIds = new Set(candidate.savedOrders.map(o => o.id));
  const coverage = (candidate.savedOrders.length / baseAtRisk.length) * 45;

  // Earlier deadlines and pinned "cannot slip" orders carry higher urgency weights
  let totalWeight = 0;
  let savedWeight = 0;
  baseAtRisk.forEach((order, index) => {
    const recencyWeight = baseAtRisk.length - index;
    const pinMultiplier = pinnedSet.has(order.id) ? 2 : 1;
    const weight = recencyWeight * pinMultiplier;
    totalWeight += weight;
    if (savedIds.has(order.id)) savedWeight += weight;
  });
  const urgency = totalWeight > 0 ? (savedWeight / totalWeight) * 20 : 20;

  const budgetRatio = remBudget > 0 ? Math.max(0, candidate.budgetRemaining / remBudget) : (candidate.totalCost === 0 ? 1 : 0);
  const budget = budgetRatio * 20;

  const baseShortUnits = baseAtRisk.reduce((s, o) => s + o.shortage, 0);
  const resolvedShortUnits = Math.max(
    0,
    baseShortUnits - candidate.remainingAtRisk.reduce((s, o) => s + o.shortage, 0),
  );
  const shortageRatio = baseShortUnits > 0 ? resolvedShortUnits / baseShortUnits : 1;
  const warehouseShare = candidate.totalUnits > 0 ? candidate.warehouseUnits / candidate.totalUnits : 0;
  const efficiency = warehouseShare * 7.5 + shortageRatio * 7.5;

  const total = Math.round(Math.min(100, Math.max(0, coverage + urgency + budget + efficiency)));
  return {
    total,
    coverage: Number(coverage.toFixed(1)),
    urgency: Number(urgency.toFixed(1)),
    budget: Number(budget.toFixed(1)),
    efficiency: Number(efficiency.toFixed(1)),
  };
}

function diagnoseInfeasibility(scenario, baseBoard, existingDispatches, mode) {
  const atRisk = baseBoard.filter(o => o.atRisk);
  if (!atRisk.length) return "All scheduled pickups are already covered; no recovery dispatch is needed.";

  const remBudget = Math.max(0, scenario.budget - dispatchSpend(existingDispatches));
  const quotes = mode === "supplier-only"
    ? scenario.quotes.filter(q => !isWarehouseQuote(scenario, q))
    : scenario.quotes;

  if (!quotes.length) return "No matching recovery quotes are configured for this strategy.";

  const earliestDue = atRisk[0].due;
  const latestDue = atRisk.at(-1).due;
  const timelyQuotes = quotes.filter(q => q.eta <= latestDue);
  if (!timelyQuotes.length) {
    return `Every eligible route arrives after the latest at-risk pickup deadline (${latestDue.replace("T", " ")}). Late-arriving stock cannot save earlier pickups.`;
  }

  let anyCapacity = false;
  let minNeededCost = Infinity;
  for (const order of atRisk) {
    for (const q of quotes) {
      if (!q.destinations.includes(order.location) || q.eta > order.due) continue;
      const whStock = scenario.locations.find(l => l.id === q.source)?.stock ?? Infinity;
      const availStock = Number.isFinite(whStock)
        ? Math.max(0, whStock - dispatchedUnits(existingDispatches, "source", q.source))
        : Infinity;
      const availCap = Math.max(0, q.capacity - dispatchedUnits(existingDispatches, "quote", q.id));
      const usable = Math.min(availStock, availCap);
      if (usable >= order.shortage) {
        anyCapacity = true;
        minNeededCost = Math.min(minNeededCost, order.shortage * q.costPerUnit);
      }
    }
  }

  if (!anyCapacity) {
    return "Remaining warehouse stock and route capacity cannot meet any single pickup shortage before its deadline.";
  }
  if (Number.isFinite(minNeededCost) && remBudget < minNeededCost) {
    return `Remaining recovery budget (₹${remBudget}) is below the minimum ₹${minNeededCost} required to cover even the cheapest timely pickup.`;
  }
  if (timelyQuotes.every(q => q.eta > earliestDue)) {
    return `Available quotes arrive after the earliest deadline (${earliestDue.replace("T", " ")}), and remaining budget/capacity cannot cover later pickups.`;
  }
  return "No allocation satisfied all deadline, stock, route capacity, and budget constraints simultaneously.";
}

function formatName(scenario, id) {
  return scenario.locations.find(l => l.id === id)?.name ?? id;
}

function buildExplanation(def, candidate, scenario, baseBoard, allPlans, pinnedSet) {
  const baseAtRisk = baseBoard.filter(o => o.atRisk);
  if (!baseAtRisk.length) {
    return {
      whySelected: "All customer pickup commitments are covered with current inventory and scheduled deliveries.",
      ordersProtected: "All 6 scheduled pickups remain covered without recovery spend.",
      sourcingRationale: "No transfers or backup purchases required.",
      financialImpact: "₹0 additional spend required.",
      tradeOffs: "No recovery trade-offs needed while disruption is inactive or already resolved.",
      unresolvedRisks: "None.",
      engineNote: "Deterministic deadline-constrained optimization engine (rule-based; structured for future ML demand/ETA forecasting integration).",
    };
  }

  if (!candidate) {
    return {
      whySelected: `${def.name} cannot generate a feasible recovery dispatch under current constraints.`,
      ordersProtected: "0 at-risk pickups protected.",
      sourcingRationale: candidate?.reason || "Constraints (budget, capacity, stock, or ETA deadlines) block all feasible allocations.",
      financialImpact: "₹0 spent (plan blocked by constraint).",
      tradeOffs: "Review other strategies or adjust budget/ETA parameters in the What-If Simulator.",
      unresolvedRisks: `${baseAtRisk.length} pickup(s) remain at risk: ${baseAtRisk.map(o => o.id).join(", ")}.`,
      engineNote: "Deterministic deadline-constrained optimization engine (rule-based; structured for future ML demand/ETA forecasting integration).",
    };
  }

  const protectedList = candidate.savedOrders
    .map(o => `${o.id} (${formatName(scenario, o.location)}, due ${o.due.slice(5).replace("T", " ")}${pinnedSet.has(o.id) ? ", pinned" : ""})`)
    .join("; ");

  const unresolvedList = candidate.remainingAtRisk.length
    ? candidate.remainingAtRisk
      .map(o => `${o.id} at ${formatName(scenario, o.location)} (short ${o.shortage} units by ${o.due.slice(5).replace("T", " ")})`)
      .join("; ")
    : "None — 100% of scheduled customer pickups are covered on time.";

  const routeDescriptions = candidate.dispatches.map(d =>
    `${d.units} units from ${formatName(scenario, d.source)} -> ${formatName(scenario, d.location)} (${d.quote}, ETA ${d.eta.slice(5).replace("T", " ")}, ₹${d.cost})`,
  );

  let whySelected = "";
  if (def.key === "balanced") {
    whySelected = `Balanced Recovery is recommended because it achieves the highest Recovery Intelligence Score (${candidate.score.total}/100), saving ${candidate.savedOrders.length} of ${baseAtRisk.length} at-risk pickups for ₹${candidate.totalCost} while using ${candidate.warehouseUnits} lower-cost warehouse units efficiently.`;
  } else if (def.key === "lowest-cost") {
    whySelected = `Lowest Cost minimizes immediate cash spend to ₹${candidate.totalCost} by resolving the most cost-efficient urgent shortage (${candidate.savedOrders.map(o => o.id).join(", ")}) while preserving ₹${candidate.budgetRemaining} of the recovery budget.`;
  } else if (def.key === "max-pickups") {
    whySelected = `Maximum Pickups Saved prioritizes on-time customer fulfillment, rescuing ${candidate.savedOrders.length} of ${baseAtRisk.length} at-risk orders (${candidate.finalBoard.filter(o => !o.atRisk).length}/${candidate.finalBoard.length} total covered) before deadlines.`;
  } else if (def.key === "warehouse-first") {
    whySelected = `Warehouse-First Recovery commits ${candidate.warehouseUnits} internal depot units before sourcing ${candidate.supplierUnits} external units, minimizing reliance on higher-priced backup vendors.`;
  } else {
    whySelected = `Alternative Supplier Recovery prioritizes backup vendor sourcing (${candidate.supplierUnits} supplier units) so ${candidate.warehouseUnits === 0 ? "all internal warehouse safety stock stays untouched" : "warehouse stock is conserved as much as possible"}.`;
  }

  const cheapest = allPlans.filter(p => p.feasible).sort((a, b) => a.totalCost - b.totalCost)[0];
  const maxSaved = allPlans.filter(p => p.feasible).sort((a, b) => b.savedCount - a.savedCount || a.totalCost - b.totalCost)[0];
  const tradeParts = [];
  if (cheapest && candidate.totalCost > cheapest.totalCost) {
    tradeParts.push(`Costs ₹${candidate.totalCost - cheapest.totalCost} more than ${cheapest.name} (₹${cheapest.totalCost}) in exchange for saving ${candidate.savedOrders.length - cheapest.savedCount} additional pickup(s) or preserving depot stock.`);
  }
  if (maxSaved && candidate.savedOrders.length < maxSaved.savedCount) {
    tradeParts.push(`Saves ₹${maxSaved.totalCost - candidate.totalCost} vs ${maxSaved.name}, but leaves ${candidate.remainingAtRisk.length} pickup(s) uncovered.`);
  }
  if (!tradeParts.length) {
    tradeParts.push(`Matches peak fulfillment (${candidate.savedOrders.length}/${baseAtRisk.length} at-risk saved) with ₹${candidate.budgetRemaining} remaining budget cushion.`);
  }

  return {
    whySelected,
    ordersProtected: protectedList || "None",
    sourcingRationale: routeDescriptions.join(" | "),
    financialImpact: `Spend ₹${candidate.totalCost} (${candidate.totalUnits} units @ avg ₹${(candidate.totalCost / Math.max(1, candidate.totalUnits)).toFixed(1)}/u); remaining budget ₹${candidate.budgetRemaining}.`,
    tradeOffs: tradeParts.join(" "),
    unresolvedRisks: unresolvedList,
    engineNote: "Deterministic rule-based optimization engine checking exact stock, quote capacity, budget, and arrival-before-deadline constraints; modular scoring allows dropping in ML demand/lead-time predictors later.",
  };
}

/**
 * Generate and rank all 5 recovery strategies (Plans A-E) for the current effective scenario and state.
 */
export function generateRecoveryPlans(scenario, cancelled, existingDispatches = [], options = {}) {
  const pinnedSet = new Set(options.pinnedOrders || []);
  const baseBoard = pickupBoard(scenario, cancelled, existingDispatches);
  const atRiskOrders = baseBoard.filter(o => o.atRisk);
  const remBudget = Math.max(0, scenario.budget - dispatchSpend(existingDispatches));

  if (!atRiskOrders.length) {
    const emptyPlans = STRATEGY_DEFS.map(def => ({
      ...def,
      feasible: true,
      noActionNeeded: true,
      dispatches: [],
      finalBoard: baseBoard,
      savedOrders: [],
      remainingAtRisk: [],
      savedCount: 0,
      stillAtRiskCount: 0,
      totalCoveredAfter: baseBoard.length,
      totalOrders: baseBoard.length,
      totalUnits: 0,
      warehouseUnits: 0,
      supplierUnits: 0,
      totalCost: 0,
      budgetRemaining: remBudget,
      etaRange: "—",
      score: { total: 100, coverage: 45, urgency: 20, budget: 20, efficiency: 15 },
      reason: "All customer pickups are already covered.",
      explanation: buildExplanation(def, null, scenario, baseBoard, [], pinnedSet),
    }));
    return {
      atRiskCount: 0,
      baseBoard,
      plans: emptyPlans,
      recommendedId: "plan-c",
      remBudget,
      hasActiveShortage: false,
    };
  }

  const subsets = buildTargetSubsets(atRiskOrders, pinnedSet);
  const modes = ["lowest-cost", "warehouse-first", "supplier-only", "supplier-first", "max-pickups"];
  const evaluatedPool = [];
  const dedupPool = new Set();

  for (const mode of modes) {
    for (const subset of subsets) {
      const candidate = allocateSubset(scenario, cancelled, existingDispatches, subset, mode);
      if (!candidate) continue;
      const signature = candidate.dispatches
        .map(d => `${d.quote}:${d.location}:${d.units}`)
        .sort()
        .join("|") + "::" + mode;
      if (dedupPool.has(signature)) continue;
      dedupPool.add(signature);
      candidate.modeUsed = mode;
      candidate.pinnedSavedCount = candidate.savedOrders.filter(o => pinnedSet.has(o.id)).length;
      candidate.score = scoreRecoveryCandidate(scenario, baseBoard, candidate, remBudget, pinnedSet);
      evaluatedPool.push(candidate);
    }
  }

  // Also compute pure warehouse-only capability for Plan D context
  const warehouseOnlyPool = evaluatedPool.filter(c => c.supplierUnits === 0);
  const bestWarehouseOnly = [...warehouseOnlyPool].sort(
    (a, b) => b.savedOrders.length - a.savedOrders.length || a.totalCost - b.totalCost,
  )[0] || null;

  const pickBest = (def) => {
    if (!evaluatedPool.length) return null;
    if (def.key === "lowest-cost") {
      return [...evaluatedPool].sort(
        (a, b) =>
          a.totalCost - b.totalCost ||
          b.savedOrders.length - a.savedOrders.length ||
          b.pinnedSavedCount - a.pinnedSavedCount ||
          b.score.urgency - a.score.urgency,
      )[0];
    }
    if (def.key === "max-pickups") {
      return [...evaluatedPool].sort(
        (a, b) =>
          b.savedOrders.length - a.savedOrders.length ||
          b.pinnedSavedCount - a.pinnedSavedCount ||
          a.totalCost - b.totalCost ||
          b.score.urgency - a.score.urgency,
      )[0];
    }
    if (def.key === "balanced") {
      return [...evaluatedPool].sort(
        (a, b) =>
          b.score.total - a.score.total ||
          b.savedOrders.length - a.savedOrders.length ||
          b.pinnedSavedCount - a.pinnedSavedCount ||
          a.totalCost - b.totalCost,
      )[0];
    }
    if (def.key === "warehouse-first") {
      const whCandidates = evaluatedPool.filter(c => c.modeUsed === "warehouse-first" || c.warehouseUnits > 0);
      const source = whCandidates.length ? whCandidates : evaluatedPool;
      return [...source].sort(
        (a, b) =>
          b.savedOrders.length - a.savedOrders.length ||
          b.warehouseUnits - a.warehouseUnits ||
          a.totalCost - b.totalCost,
      )[0];
    }
    // supplier-first (Plan E)
    const pureBackup = evaluatedPool.filter(c => c.modeUsed === "supplier-only" && c.supplierUnits > 0);
    const supFirst = evaluatedPool.filter(c => c.modeUsed === "supplier-first" && c.supplierUnits > 0);
    const maxPureSaved = pureBackup.reduce((m, c) => Math.max(m, c.savedOrders.length), 0);
    const maxSupFirstSaved = supFirst.reduce((m, c) => Math.max(m, c.savedOrders.length), 0);
    if (pureBackup.length && maxPureSaved >= maxSupFirstSaved) {
      return [...pureBackup].sort(
        (a, b) =>
          b.savedOrders.length - a.savedOrders.length ||
          a.totalCost - b.totalCost,
      )[0];
    }
    if (supFirst.length) {
      return [...supFirst].sort(
        (a, b) =>
          b.savedOrders.length - a.savedOrders.length ||
          b.supplierUnits - a.supplierUnits ||
          a.totalCost - b.totalCost,
      )[0];
    }
    return null;
  };

  const rawPlans = STRATEGY_DEFS.map(def => {
    const candidate = pickBest(def);
    if (!candidate) {
      const reason = diagnoseInfeasibility(
        scenario,
        baseBoard,
        existingDispatches,
        def.key === "supplier-first" ? "supplier-only" : def.key,
      );
      return {
        ...def,
        feasible: false,
        dispatches: [],
        finalBoard: baseBoard,
        savedOrders: [],
        remainingAtRisk: atRiskOrders,
        savedCount: 0,
        stillAtRiskCount: atRiskOrders.length,
        totalCoveredAfter: baseBoard.length - atRiskOrders.length,
        totalOrders: baseBoard.length,
        totalUnits: 0,
        warehouseUnits: 0,
        supplierUnits: 0,
        totalCost: 0,
        budgetRemaining: remBudget,
        etaRange: "Infeasible",
        score: { total: 0, coverage: 0, urgency: 0, budget: 0, efficiency: 0 },
        reason,
        candidate: null,
      };
    }

    const etas = [...new Set(candidate.dispatches.map(d => d.eta))].sort();
    const etaRange = etas.length === 1
      ? etas[0].slice(5).replace("T", " ")
      : `${etas[0].slice(5).replace("T", " ")} – ${etas.at(-1).slice(5).replace("T", " ")}`;

    return {
      ...def,
      feasible: true,
      dispatches: candidate.dispatches,
      finalBoard: candidate.finalBoard,
      savedOrders: candidate.savedOrders,
      remainingAtRisk: candidate.remainingAtRisk,
      savedCount: candidate.savedOrders.length,
      stillAtRiskCount: candidate.remainingAtRisk.length,
      totalCoveredAfter: candidate.finalBoard.filter(o => !o.atRisk).length,
      totalOrders: candidate.finalBoard.length,
      totalUnits: candidate.totalUnits,
      warehouseUnits: candidate.warehouseUnits,
      supplierUnits: candidate.supplierUnits,
      totalCost: candidate.totalCost,
      budgetRemaining: candidate.budgetRemaining,
      etaRange,
      score: candidate.score,
      warehouseOnlyNote: def.key === "warehouse-first" && bestWarehouseOnly
        ? `Internal warehouse stock alone saves ${bestWarehouseOnly.savedOrders.length} pickup(s) (${bestWarehouseOnly.warehouseUnits} units, ₹${bestWarehouseOnly.totalCost}).`
        : null,
      reason: `Saves ${candidate.savedOrders.length}/${atRiskOrders.length} at-risk pickups for ₹${candidate.totalCost}.`,
      candidate,
    };
  });

  const plans = rawPlans.map(plan => ({
    ...plan,
    explanation: buildExplanation(plan, plan.candidate, scenario, baseBoard, rawPlans, pinnedSet),
  }));

  const feasiblePlans = plans.filter(p => p.feasible);
  const recommended = feasiblePlans.find(p => p.id === "plan-c")
    || [...feasiblePlans].sort((a, b) => b.score.total - a.score.total)[0]
    || plans[2];

  return {
    atRiskCount: atRiskOrders.length,
    baseBoard,
    plans,
    recommendedId: recommended.id,
    remBudget,
    hasActiveShortage: true,
  };
}

/**
 * Re-validate an already-selected plan immediately before human approval execution.
 * Prevents stale approvals, budget overruns, double-allocations, and duplicate executions.
 */
export function validatePlanForApproval(scenario, cancelled, existingDispatches, plan, approvedPlanIds = []) {
  if (!plan || !plan.feasible) {
    return { valid: false, error: "This strategy is not feasible under current constraints." };
  }
  if (!plan.dispatches.length) {
    return { valid: false, error: "No recovery dispatches are required for this plan." };
  }

  // Check duplicate identical plan approval while no new shortage exists
  const planFingerprint = plan.dispatches.map(d => `${d.quote}:${d.location}:${d.units}`).sort().join("|");
  if (approvedPlanIds.includes(planFingerprint)) {
    return { valid: false, error: "An identical recovery plan has already been approved and dispatched." };
  }

  const remBudget = Math.max(0, scenario.budget - dispatchSpend(existingDispatches));
  const totalCost = plan.dispatches.reduce((s, d) => s + d.cost, 0);
  if (totalCost > remBudget) {
    return { valid: false, error: `Insufficient budget: requires ₹${totalCost}, only ₹${remBudget} remaining.` };
  }

  // Check per-warehouse stock & per-quote capacity cumulatively
  const whUsed = new Map();
  const quoteUsed = new Map();
  for (const d of plan.dispatches) {
    whUsed.set(d.source, (whUsed.get(d.source) || 0) + d.units);
    quoteUsed.set(d.quote, (quoteUsed.get(d.quote) || 0) + d.units);
  }
  for (const [source, needed] of whUsed.entries()) {
    const loc = scenario.locations.find(l => l.id === source && l.kind === "warehouse");
    if (loc) {
      const avail = Math.max(0, loc.stock - dispatchedUnits(existingDispatches, "source", source));
      if (needed > avail) {
        return { valid: false, error: `Insufficient stock at ${loc.name}: needs ${needed}, only ${avail} available.` };
      }
    }
  }
  for (const [quoteId, needed] of quoteUsed.entries()) {
    const quote = scenario.quotes.find(q => q.id === quoteId);
    if (!quote) return { valid: false, error: `Quote ${quoteId} is no longer available.` };
    const availCap = Math.max(0, quote.capacity - dispatchedUnits(existingDispatches, "quote", quoteId));
    if (needed > availCap) {
      return { valid: false, error: `Route ${quoteId} capacity exceeded: needs ${needed}, only ${availCap} remaining.` };
    }
  }

  const currentBoard = pickupBoard(scenario, cancelled, existingDispatches);
  if (!currentBoard.some(o => o.atRisk)) {
    return { valid: false, error: "All customer pickups are already covered; duplicate dispatch prevented." };
  }

  return { valid: true, fingerprint: planFingerprint };
}
