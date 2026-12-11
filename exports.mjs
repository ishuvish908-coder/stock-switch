function escapeCsv(value) {
  const str = String(value ?? "");
  if (/[",\n\r]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

export function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsv).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsv).join(","));
  }
  return lines.join("\r\n");
}

export function downloadCsv(filename, headers, rows) {
  const csv = toCsv(headers, rows);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportRecoveryPlansCsv(plansResult, scenario, nameOf) {
  const headers = [
    "Strategy Code",
    "Strategy Name",
    "Feasible",
    "Intelligence Score",
    "Pickups Saved",
    "Still At Risk",
    "Total Units",
    "Warehouse Units",
    "Supplier Units",
    "Recovery Cost (INR)",
    "Budget Remaining (INR)",
    "ETA Range",
    "Dispatch Instructions",
    "Rationale",
  ];
  const rows = plansResult.plans.map(plan => [
    plan.code,
    plan.name,
    plan.feasible ? "Yes" : "No",
    plan.score.total,
    plan.savedCount,
    plan.stillAtRiskCount,
    plan.totalUnits,
    plan.warehouseUnits,
    plan.supplierUnits,
    plan.totalCost,
    plan.budgetRemaining,
    plan.etaRange,
    plan.dispatches.map(d => `${d.quote}: ${nameOf(d.source)} -> ${nameOf(d.location)} (${d.units}u @ ₹${d.cost})`).join(" | ") || "None",
    plan.explanation?.whySelected || plan.reason,
  ]);
  downloadCsv(`save-the-orders-recovery-plans-${scenario.start}.csv`, headers, rows);
}

export function exportDispatchReportCsv(dispatches, nameOf) {
  const headers = [
    "Transfer ID",
    "Route Quote",
    "Source",
    "Kind",
    "Destination Shop",
    "Units",
    "Cost Per Unit (INR)",
    "Total Cost (INR)",
    "ETA",
    "Status",
    "Mode",
    "Plan ID",
    "Created At",
  ];
  const rows = dispatches.map(d => [
    d.id,
    d.quote,
    nameOf(d.source),
    d.kind || "transfer",
    nameOf(d.location),
    d.units,
    d.costPerUnit ?? Math.round(d.cost / Math.max(1, d.units)),
    d.cost,
    d.eta,
    d.status || "Dispatched",
    d.mode || "manual",
    d.planId || "—",
    d.createdAt || "—",
  ]);
  downloadCsv("save-the-orders-dispatch-report.csv", headers, rows);
}

export function exportInventoryReportCsv(kpis) {
  const headers = [
    "Location ID",
    "Location Name",
    "Kind",
    "Base Opening",
    "Manual Adjustment",
    "Effective Opening",
    "Dispatched Out",
    "Incoming Transfers",
    "Active Supplier Deliveries",
    "Available Now",
    "Committed Pickups",
    "Projected Net Balance",
  ];
  const rows = kpis.inventorySummary.map(loc => [
    loc.id,
    loc.name,
    loc.kind,
    loc.baseStock ?? loc.stock,
    loc.adjustment ?? 0,
    loc.stock,
    loc.outgoing,
    loc.incomingDispatches,
    loc.incomingDeliveries,
    loc.available,
    loc.committedOrders,
    loc.projectedNet,
  ]);
  downloadCsv("save-the-orders-inventory-report.csv", headers, rows);
}

export function exportAnalyticsReportCsv(bundle) {
  const { kpis, health, plansResult } = bundle;
  const headers = ["Metric", "Value", "Notes"];
  const rows = [
    ["Health Score", `${health.total}/100 (${health.status})`, "4-factor transparent operational index"],
    ["Total Pickups", kpis.totalPickups, "Scheduled customer pickup orders"],
    ["Covered Pickups", kpis.coveredPickups, "Fulfillable on or before deadline"],
    ["At-Risk Pickups", kpis.atRiskPickups, "Short at deadline under current state"],
    ["Total Shortage Units", kpis.shortageUnits, `Out of ${kpis.totalDemandUnits} units demanded`],
    ["Recovery Success Rate", `${kpis.recoverySuccessRate}%`, `${kpis.recoveredPickups}/${kpis.initiallyAtRiskCount} disrupted pickups recovered`],
    ["Recovery Budget (INR)", kpis.budget, "Configured operational ceiling"],
    ["Budget Spent (INR)", kpis.spent, `${kpis.budgetUtilizationPct}% utilized`],
    ["Remaining Budget (INR)", kpis.remainingBudget, "Available for additional actions"],
    ["Warehouse Utilization", `${kpis.warehouseUtilizationPct}%`, `${kpis.warehouseDispatched}/${kpis.warehouseOpening} units dispatched`],
    ["Supplier Dependency", `${kpis.supplierDependencyPct}%`, `${kpis.supplierDispatchedUnits}/${kpis.totalDispatchedUnits} dispatched units from external supplier`],
    ...plansResult.plans.map(p => [
      `Strategy ${p.code} (${p.name})`,
      p.feasible ? `₹${p.totalCost} | Saves ${p.savedCount}/${plansResult.atRiskCount} | Score ${p.score.total}` : "Infeasible",
      p.reason,
    ]),
  ];
  downloadCsv("save-the-orders-impact-analytics.csv", headers, rows);
}

export function exportActivityHistoryCsv(activities) {
  const headers = ["Event ID", "Timestamp", "Category", "Description", "Reference", "Quantity", "Cost (INR)"];
  const rows = activities.map(a => [
    a.id,
    a.timestamp,
    a.category,
    a.description,
    a.reference,
    a.quantity ?? "",
    a.cost ?? "",
  ]);
  downloadCsv("save-the-orders-activity-history.csv", headers, rows);
}
