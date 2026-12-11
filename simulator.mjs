import { effectiveScenario, shiftLocalIso } from "./operations.mjs";
import { computeKPIs, computeHealthScore } from "./analytics.mjs";
import { generateRecoveryPlans } from "./planner.mjs";

export function defaultSimulationParams(baseScenario, state) {
  const current = effectiveScenario(baseScenario, state);
  const warehouse = current.locations.find(l => l.kind === "warehouse");
  const backupQuote = current.quotes.find(q => q.kind === "backup supplier") || current.quotes[1] || current.quotes[0];
  const whQuote = current.quotes.find(q => q.kind === "warehouse transfer") || current.quotes[0];

  return {
    budget: current.budget,
    shutdownDays: state?.disruption?.days ?? current.days,
    warehouseStock: warehouse ? warehouse.stock : 12,
    supplierEtaShiftHours: 0,
    backupUnitPrice: backupQuote ? backupQuote.costPerUnit : 40,
    demandScalePct: state?.demandScalePct ?? 100,
    routeCapacityScalePct: 100,
    baseBackupPrice: backupQuote ? backupQuote.costPerUnit : 40,
    baseWhCapacity: whQuote ? whQuote.capacity : 12,
    baseBackupCapacity: backupQuote ? backupQuote.capacity : 24,
  };
}

/**
 * Evaluate an isolated What-If scenario without mutating live application state.
 */
export function runWhatIfSimulation(baseScenario, liveState, simParams) {
  const liveEff = effectiveScenario(baseScenario, liveState);
  const liveWarehouse = liveEff.locations.find(l => l.kind === "warehouse");
  const backupQuote = liveEff.quotes.find(q => q.kind === "backup supplier") || liveEff.quotes[1] || liveEff.quotes[0];
  const whQuote = liveEff.quotes.find(q => q.kind === "warehouse transfer") || liveEff.quotes[0];

  // Reference (baseline disruption active so disruption recovery strategies are directly comparable)
  const refDisruption = {
    active: Number(simParams.shutdownDays) > 0 ? true : Boolean(liveState?.disruption?.active ?? liveState?.cancelled),
    supplier: liveEff.supplier,
    start: liveState?.disruption?.start || liveEff.start,
    days: liveEff.days,
  };
  const refKpis = computeKPIs(liveEff, { ...liveState, disruption: refDisruption, dispatches: [] });
  const refPlans = generateRecoveryPlans(liveEff, refDisruption, [], { pinnedOrders: liveState?.pinnedOrders || [] });
  const refRec = refPlans.plans.find(p => p.id === refPlans.recommendedId) || refPlans.plans[2];

  // Simulated scenario overrides
  const capScale = Math.max(10, Number(simParams.routeCapacityScalePct ?? 100)) / 100;
  const quoteOverrides = {};
  if (whQuote) {
    quoteOverrides[whQuote.id] = {
      capacity: Math.max(0, Math.round(whQuote.capacity * capScale)),
    };
  }
  if (backupQuote && backupQuote.id !== whQuote?.id) {
    quoteOverrides[backupQuote.id] = {
      capacity: Math.max(0, Math.round(backupQuote.capacity * capScale)),
      costPerUnit: Math.max(1, Number(simParams.backupUnitPrice ?? backupQuote.costPerUnit)),
      eta: shiftLocalIso(backupQuote.eta, Number(simParams.supplierEtaShiftHours || 0)),
    };
  }

  const stockAdjustments = {};
  if (liveWarehouse) {
    const baseWh = baseScenario.locations.find(l => l.id === liveWarehouse.id)?.stock ?? liveWarehouse.stock;
    stockAdjustments[liveWarehouse.id] = Math.max(0, Number(simParams.warehouseStock)) - baseWh;
  }

  const simDays = Math.max(0, Number(simParams.shutdownDays));
  const simDisruption = {
    active: simDays > 0,
    supplier: liveEff.supplier,
    start: liveState?.disruption?.start || baseScenario.start,
    days: simDays,
  };

  const simScenario = effectiveScenario(baseScenario, {
    budgetOverride: Math.max(0, Number(simParams.budget)),
    demandScalePct: Math.max(25, Number(simParams.demandScalePct ?? 100)),
    stockAdjustments,
    quoteOverrides,
    disruption: simDisruption,
  });

  const simState = {
    disruption: simDisruption,
    dispatches: [],
    pinnedOrders: liveState?.pinnedOrders || [],
  };

  const simKpis = computeKPIs(simScenario, simState);
  const simHealth = computeHealthScore(simScenario, simKpis);
  const simPlans = generateRecoveryPlans(simScenario, simDisruption, [], { pinnedOrders: liveState?.pinnedOrders || [] });
  const simRec = simPlans.plans.find(p => p.id === simPlans.recommendedId) || simPlans.plans[2];

  const refCost = refRec?.feasible ? refRec.totalCost : 0;
  const simCost = simRec?.feasible ? simRec.totalCost : 0;
  const refSaved = refRec?.feasible ? refRec.savedCount : 0;
  const simSaved = simRec?.feasible ? simRec.savedCount : 0;
  const refRisk = refRec?.feasible ? refRec.stillAtRiskCount : refKpis.atRiskPickups;
  const simRisk = simRec?.feasible ? simRec.stillAtRiskCount : simKpis.atRiskPickups;

  const summaryParts = [];
  if (simDays === 0) {
    summaryParts.push("Zero shutdown duration eliminates scheduled supplier cancellations, leaving all pickups covered.");
  } else {
    if (!simRec?.feasible) {
      summaryParts.push(`Under simulated settings, ${simRec?.name || "Balanced Recovery"} becomes infeasible: ${simRec?.reason}`);
    } else if (simSaved !== refSaved || simCost !== refCost || simRec.id !== refRec.id) {
      summaryParts.push(
        `Recommended outcome shifted from ${refSaved} saved at ₹${refCost} to ${simSaved} saved at ₹${simCost} (${simRec.name}, ${simRisk} remaining at risk).`,
      );
    } else {
      summaryParts.push(
        `Recommendation stays resilient at ${simSaved} saved for ₹${simCost} with ₹${simRec.budgetRemaining} remaining budget.`,
      );
    }
    if (Number(simParams.supplierEtaShiftHours || 0) > 0 && backupQuote) {
      summaryParts.push(`Backup supplier ETA shifted to ${quoteOverrides[backupQuote.id].eta.replace("T", " ")} IST.`);
    }
  }

  return {
    params: { ...simParams },
    original: {
      scenario: liveEff,
      kpis: refKpis,
      plansResult: refPlans,
      recommended: refRec,
    },
    simulated: {
      scenario: simScenario,
      disruption: simDisruption,
      kpis: simKpis,
      health: simHealth,
      plansResult: simPlans,
      recommended: simRec,
      backupEta: backupQuote ? (quoteOverrides[backupQuote.id]?.eta || backupQuote.eta) : null,
      stockAdjustments,
      quoteOverrides,
    },
    deltas: {
      costDelta: simCost - refCost,
      savedDelta: simSaved - refSaved,
      riskDelta: simRisk - refRisk,
      shortageDelta: simKpis.shortageUnits - refKpis.shortageUnits,
      recommendationChanged: simRec?.id !== refRec?.id || simCost !== refCost || simSaved !== refSaved || simRec?.feasible !== refRec?.feasible,
      summary: summaryParts.join(" "),
    },
  };
}
