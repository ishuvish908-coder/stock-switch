import { recordDispatch, deliveryCancelled } from "./operations.mjs";
import { validatePlanForApproval } from "./planner.mjs";
import { DEMO_PRESETS, appendActivity, appendMovement } from "./storage.mjs";
import {
  renderBarChart,
  renderStackedBarChart,
  renderGroupedBarChart,
  renderDonutChart,
} from "./charts.mjs";
import { exportRecoveryPlansCsv, exportAnalyticsReportCsv } from "./exports.mjs";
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
  buildShortageTimeline,
  money,
  when,
  shortDate,
  formatIsoTimestamp,
  addDaysIso,
  openModal,
  showToast,
} from "./ui.mjs";

function toggleDisruption(ctx, nextActive, reasonLabel = null) {
  const { scenario, state, refresh } = ctx;
  state.disruption.active = nextActive;
  const label = reasonLabel || (nextActive
    ? `Recorded ${state.disruption.days}-day cancellation for ${state.disruption.supplier}.`
    : `Restored scheduled deliveries for ${state.disruption.supplier}.`);
  appendActivity(state, "Disruption", label, { reference: state.disruption.supplier });
  showToast(label, nextActive ? "warning" : "success");
  refresh();
}

function buildGuidedDemoStepper(ctx) {
  const { state, bundle, navigate } = ctx;
  const kpis = bundle.kpis;
  const step1Done = true;
  const step2Done = kpis.disruption.active;
  const step3Done = kpis.disruption.active && kpis.atRiskPickups > 0;
  const step4Done = state.approvals.length > 0;
  const step5Done = state.dispatches.length > 0;

  return el(
    "section",
    "demo-stepper",
    el(
      "div",
      "",
      el("strong", "", "Operations Workflow: "),
      el("span", "muted", "Track disruption, recovery planning, approval & dispatch"),
    ),
    el(
      "div",
      "controls-row",
      btn(`1. Baseline (${kpis.totalPickups}/${kpis.totalPickups})`, step1Done ? "secondary btn-sm" : "ghost btn-sm", () => navigate("overview")),
      btn("2. Trigger Cancellation", step2Done ? "secondary btn-sm" : "primary btn-sm", () => {
        if (!kpis.disruption.active) toggleDisruption(ctx, true);
        else navigate("disruption");
      }),
      btn(`3. At-Risk (${kpis.atRiskPickups})`, step3Done ? "secondary btn-sm" : "ghost btn-sm", () => navigate("shop")),
      btn("4. Compare Plans", "primary btn-sm", () => navigate("planner")),
      btn(`5. Approve (${state.approvals.length})`, step4Done ? "secondary btn-sm" : "ghost btn-sm", () => navigate("planner")),
      btn(`6. Dispatch (${state.dispatches.length}) & Report`, step5Done ? "secondary btn-sm" : "ghost btn-sm", () => navigate("reports")),
    ),
  );
}

function buildApprovalCountdownBanner(kpis, nameOf, navigate) {
  if (!kpis.firstShortage) return null;
  const dueMs = Date.parse(kpis.firstShortage.due + "+05:30");
  const startMs = Date.parse(kpis.disruption.start + "T08:00:00+05:30");
  const hrsLeft = Number.isFinite(dueMs) && Number.isFinite(startMs)
    ? Math.max(1, Math.round((dueMs - startMs) / 3_600_000))
    : 28;
  return el(
    "div",
    "countdown-banner",
    el(
      "div",
      "",
      badge(`APPROVAL COUNTDOWN · ${hrsLeft}h WINDOW`, "risk"),
      el("strong", { style: "margin-left:10px;", text: `First at-risk pickup: ${kpis.firstShortage.id} at ${nameOf(kpis.firstShortage.location)} (Due ${when(kpis.firstShortage.due)})` }),
    ),
    btn("Open Recovery Planner", "primary btn-sm", () => navigate("planner")),
  );
}

export function overviewView(ctx) {
  const { scenario, state, bundle, shops, nameOf, navigate } = ctx;
  const { kpis, health, alerts, plansResult } = bundle;

  const toggleBtn = btn(
    kpis.disruption.active ? "Restore supplier schedule" : "Record supplier cancellation",
    kpis.disruption.active ? "secondary" : "primary",
    () => toggleDisruption(ctx, !kpis.disruption.active),
  );
  toggleBtn.id = "supplier-toggle";

  const plannerBtn = btn("Open Recovery Planner", "primary", () => navigate("planner"));

  const kpiGrid = el(
    "section",
    "kpi-grid kpi-grid-5",
    kpiCard({ label: "Total Pickups", value: kpis.totalPickups, hint: `${kpis.totalDemandUnits} total units ordered` }),
    kpiCard({
      label: "At-Risk Pickups",
      value: kpis.atRiskPickups,
      tone: kpis.atRiskPickups > 0 ? "risk" : "covered",
      hint: kpis.firstShortage ? `First: ${kpis.firstShortage.id} (${nameOf(kpis.firstShortage.location)})` : "All deadlines covered",
    }),
    kpiCard({
      label: "Covered Pickups",
      value: `${kpis.coveredPickups}/${kpis.totalPickups}`,
      tone: kpis.coveredPickups === kpis.totalPickups ? "covered" : "accent",
      hint: `${kpis.totalPickups ? Math.round((kpis.coveredPickups / kpis.totalPickups) * 100) : 100}% on-time readiness`,
    }),
    kpiCard({ label: "Total Inventory", value: `${kpis.totalInventory}u`, hint: `Shops ${kpis.shopOpening}u · Depot ${kpis.warehouseStock}u` }),
    kpiCard({
      label: "Warehouse Stock",
      value: `${kpis.warehouseStock}u`,
      tone: kpis.warehouseStock < kpis.shortageUnits ? "warning" : "neutral",
      hint: `${kpis.warehouseDispatched}u dispatched from ${kpis.warehouseOpening}u`,
    }),
    kpiCard({
      label: "Shortage Units",
      value: `${kpis.shortageUnits}u`,
      tone: kpis.shortageUnits > 0 ? "risk" : "covered",
      hint: kpis.shortageUnits > 0 ? "Net unmet units across shops" : "Zero unit deficit",
    }),
    kpiCard({ label: "Recovery Budget", value: money(kpis.budget), hint: "Authorized disruption limit" }),
    kpiCard({ label: "Money Spent", value: money(kpis.spent), hint: `${kpis.budgetUtilizationPct}% of budget used` }),
    kpiCard({
      label: "Remaining Budget",
      value: money(kpis.remainingBudget),
      tone: kpis.remainingBudget <= 0 && kpis.atRiskPickups > 0 ? "risk" : "neutral",
      hint: "Available for transfers & backup POs",
    }),
    kpiCard({
      label: "Recovery Success Rate",
      value: `${kpis.recoverySuccessRate}%`,
      tone: kpis.recoverySuccessRate >= 100 ? "covered" : kpis.recoverySuccessRate > 0 ? "accent" : "warning",
      hint: kpis.initiallyAtRiskCount
        ? `${kpis.recoveredPickups}/${kpis.initiallyAtRiskCount} disrupted pickups recovered`
        : "No active disruption deficit",
    }),
  );

  // A. Supply Chain Health Score
  const healthDonut = renderDonutChart({
    slices: [
      { label: "Health Score", value: health.total, color: health.total >= 70 ? "#00D9D0" : health.total >= 45 ? "#F5B84B" : "#FF765E" },
      { label: "Risk Gap", value: Math.max(0, 100 - health.total), color: "#e6e9f2" },
    ],
    centerValue: String(health.total),
    centerLabel: health.status,
    formatValue: v => `${v} pts`,
  });

  const breakdownList = el(
    "div",
    "health-breakdown",
    ...health.components.map(c =>
      el(
        "div",
        "health-row",
        el("div", "health-row-top", el("span", "", c.label), el("strong", "number", `${c.score} / ${c.max}`)),
        el("div", "progress-track", el("div", "progress-fill", "")),
        el("small", "muted", c.detail),
      ),
    ),
  );
  health.components.forEach((c, idx) => {
    const fill = breakdownList.children[idx].querySelector(".progress-fill");
    fill.style.width = `${Math.round((c.score / c.max) * 100)}%`;
  });

  const healthPanel = panel(
    "Supply Chain Health Score",
    badge(health.status, health.tone),
    el("div", "health-layout", healthDonut, breakdownList),
  );

  // B. Disruption Overview
  const severity = !kpis.disruption.active
    ? { label: "Normal Operations", tone: "covered" }
    : kpis.atRiskPickups >= 3
      ? { label: "High Severity", tone: "risk" }
      : kpis.atRiskPickups > 0
        ? { label: "Moderate Severity", tone: "warning" }
        : { label: "Mitigated", tone: "covered" };

  const disruptionOverviewPanel = panel(
    "Disruption Overview",
    badge(severity.label, severity.tone),
    el(
      "div",
      "kv-grid",
      el("div", "kv-item", el("span", "muted", "Status"), el("strong", "", kpis.disruption.active ? "Active Pause" : "Scheduled Normal")),
      el("div", "kv-item", el("span", "muted", "Affected Supplier"), el("strong", "", kpis.disruption.supplier)),
      el("div", "kv-item", el("span", "muted", "Duration"), el("strong", "number", `${kpis.disruption.days} days (${shortDate(kpis.disruption.start)} – ${shortDate(addDaysIso(kpis.disruption.start, kpis.disruption.days))})`)),
      el("div", "kv-item", el("span", "muted", "Affected Shops"), el("strong", "", kpis.affectedShopIds.length ? kpis.affectedShopIds.map(nameOf).join(", ") : "None")),
      el("div", "kv-item", el("span", "muted", "Paused POs"), el("strong", "", kpis.cancelledDeliveries.length ? kpis.cancelledDeliveries.map(d => `${d.id} (${d.units}u)`).join(", ") : "None paused")),
      el("div", "kv-item", el("span", "muted", "Top Plan"), el("strong", "", plansResult.plans.find(p => p.id === plansResult.recommendedId)?.name || "—")),
    ),
    el("div", "panel-footer-actions", toggleBtn, btn("Open Disruption Monitor", "ghost", () => navigate("disruption"))),
  );

  // E. Alerts Panel
  const alertsPanel = panel(
    "Operational Alerts",
    badge(`${alerts.length} active`, alerts.some(a => a.severity === "critical") ? "risk" : "neutral"),
    alerts.length
      ? el(
        "div",
        "alert-list",
        ...alerts.map(a =>
          el(
            "div",
            `alert-item alert-${a.severity}`,
            el("div", "alert-body", el("strong", "", a.title), el("p", "", a.detail)),
            a.page ? btn(a.actionLabel, "ghost", () => navigate(a.page)) : null,
          ),
        ),
      )
      : emptyState("No critical alerts", "All pickups, inventory levels, and budget reserves are operating within target thresholds."),
  );

  // D. Recent Activity
  const recentItems = state.activities.slice(0, 6);
  const activityPanel = panel(
    "Recent Activity",
    btn("View Full Log", "ghost", () => navigate("activity")),
    recentItems.length
      ? el(
        "ul",
        "timeline-feed",
        ...recentItems.map(item =>
          el(
            "li",
            "feed-item",
            el("div", "feed-meta", badge(item.category, item.category === "Approval" ? "covered" : item.category === "Rejection" || item.category === "Disruption" ? "warning" : "neutral"), el("time", "muted", formatIsoTimestamp(item.timestamp))),
            el("p", "", item.description),
          ),
        ),
      )
      : emptyState("No activity recorded", "Actions taken across workspaces appear here."),
  );

  // E. Live Operations Feed (Current Supply, Dispatches & Purchases)
  const liveOpsRows = [
    ...kpis.deliveries.map(d =>
      el("tr", "",
        el("td", "code", d.id),
        el("td", "", "Supplier Delivery"),
        el("td", "", `${d.supplier} → ${nameOf(d.location)}`),
        el("td", "number", `${d.units}u`),
        el("td", "", d.cancelled ? badge("Paused (Disruption)", "risk") : badge("Scheduled", "covered")),
      ),
    ),
    ...state.dispatches.map(tx =>
      el("tr", "",
        el("td", "code", tx.id),
        el("td", "", tx.kind === "warehouse transfer" ? "Warehouse Dispatch" : "Backup Purchase"),
        el("td", "", `${nameOf(tx.source)} → ${nameOf(tx.location)}`),
        el("td", "number", `${tx.units}u (${money(tx.cost)})`),
        el("td", "", badge(tx.status || "Approved", "covered")),
      ),
    ),
  ];
  const liveOpsPanel = panel(
    "Live Operations Feed (Current Supply, Dispatches & Purchases)",
    btn("Manage Suppliers & Orders", "secondary btn-sm", () => navigate("manage-data")),
    dataTable(["Ref ID", "Operation Type", "Company / Route", "Quantity / Value", "Status"], liveOpsRows, "Live operations feed"),
  );

  return [
    pageHeader(
      "Executive Overview",
      `${scenario.name} · ${scenario.product} · Real-time supply chain command summary`,
      toggleBtn,
      plannerBtn,
    ),
    buildGuidedDemoStepper(ctx),
    buildApprovalCountdownBanner(kpis, nameOf, navigate),
    kpiGrid,
    liveOpsPanel,
    el("div", "grid-2", healthPanel, disruptionOverviewPanel),
    buildShortageTimeline(scenario, shops, kpis.board, { title: "Shortage Timeline (7-Day Horizon)", pinnedOrders: state.pinnedOrders }),
    el("div", "grid-2", alertsPanel, activityPanel),
  ];
}

export function disruptionView(ctx) {
  const { scenario, baseScenario, state, bundle, shops, nameOf, refresh, navigate } = ctx;
  const { kpis } = bundle;

  const isActive = kpis.disruption.active;
  const durationInput = numberInput("disruption-days", { min: 1, max: 14, value: kpis.disruption.days });
  const startSelect = selectControl("disruption-start", [
    { id: baseScenario.start, name: `${shortDate(baseScenario.start)} (Scenario Day 1)` },
    { id: addDaysIso(baseScenario.start, 1), name: `${shortDate(addDaysIso(baseScenario.start, 1))} (Day 2)` },
  ], kpis.disruption.start);

  const presetSelect = selectControl(
    "scenario-preset",
    DEMO_PRESETS.map(p => ({ id: p.id, name: p.name })),
    state.presetId || "default",
  );

  const applyPresetBtn = btn("Load Scenario Preset", "secondary", () => {
    const preset = DEMO_PRESETS.find(p => p.id === presetSelect.value);
    if (!preset) return;
    const patch = preset.apply(baseScenario);
    Object.assign(state, patch);
    state.dispatches = [];
    state.approvals = [];
    state.approvedFingerprints = [];
    appendActivity(state, "Scenario", `Loaded scenario preset "${preset.name}".`, { reference: preset.id });
    showToast(`Loaded "${preset.name}".`, "info");
    refresh();
  });

  const applyDurationBtn = btn("Apply Disruption Window", "primary", () => {
    const days = Math.max(1, Math.min(14, Math.round(durationInput.valueAsNumber || 7)));
    state.disruption.days = days;
    state.disruption.start = startSelect.value;
    state.disruption.active = true;
    appendActivity(state, "Disruption", `Simulated ${days}-day supplier shutdown starting ${state.disruption.start}.`, {
      reference: state.disruption.supplier,
    });
    showToast(`Simulated ${days}-day shutdown for ${state.disruption.supplier}.`, "warning");
    refresh();
  });

  const toggleBtn = btn(
    isActive ? "Restore Supplier Status" : "Record Supplier Cancellation",
    isActive ? "secondary" : "danger",
    () => toggleDisruption(ctx, !isActive),
  );

  const recoveryEndDate = addDaysIso(kpis.disruption.start, kpis.disruption.days);
  const reliabilityLabel = isActive ? "Disrupted — Dispatch Hold" : "Active — On Schedule (Simulated)";
  const severityLabel = !isActive
    ? "None (Baseline)"
    : kpis.atRiskPickups >= 3
      ? "Critical (50%+ orders threatened)"
      : kpis.atRiskPickups > 0
        ? "Moderate (Partial shortage)"
        : "Contained (Covered by recovery)";

  const summaryPanel = panel(
    "Supplier Disruption Controls",
    badge(isActive ? "SHUTDOWN ACTIVE" : "NORMAL SCHEDULE", isActive ? "risk" : "covered"),
    el(
      "div",
      "kv-grid",
      el("div", "kv-item", el("span", "muted", "Primary Supplier"), el("strong", "", kpis.disruption.supplier)),
      el("div", "kv-item", el("span", "muted", "Reliability Indicator"), el("strong", "", reliabilityLabel)),
      el("div", "kv-item", el("span", "muted", "Disruption Start"), el("strong", "number", shortDate(kpis.disruption.start))),
      el("div", "kv-item", el("span", "muted", "Expected Recovery"), el("strong", "number", shortDate(recoveryEndDate))),
      el("div", "kv-item", el("span", "muted", "Duration"), el("strong", "number", `${kpis.disruption.days} days`)),
      el("div", "kv-item", el("span", "muted", "Shortage Severity"), el("strong", "", severityLabel)),
    ),
    el(
      "div",
      "controls-row",
      field("Pause Start", startSelect),
      field("Shutdown Duration (days)", durationInput),
      el("div", "controls-buttons", applyDurationBtn, toggleBtn),
    ),
    el(
      "div",
      "preset-box",
      field("Scenario Selector (Sample Scenarios)", presetSelect, DEMO_PRESETS.find(p => p.id === presetSelect.value)?.description),
      applyPresetBtn,
    ),
  );

  // Affected POs
  const poRows = kpis.deliveries.map(d =>
    el(
      "tr",
      "",
      el("td", "code", d.id),
      el("td", "", d.supplier),
      el("td", "", nameOf(d.location)),
      el("td", "number", `${d.units}u`),
      el("td", "", when(d.dispatch)),
      el("td", "", when(d.eta)),
      el("td", "", d.cancelled ? badge("Cancelled (In Pause)", "risk") : badge(d.status, "covered")),
    ),
  );
  const poPanel = panel(
    "Affected Purchase Orders",
    `${kpis.cancelledDeliveries.length} of ${kpis.deliveries.length} scheduled orders paused`,
    dataTable(["PO ID", "Supplier", "Receiving Shop", "Units", "Scheduled Dispatch", "Expected ETA", "Status"], poRows, "Affected purchase orders"),
  );

  // Affected Pickup Commitments
  const pickupRows = kpis.board.map(o =>
    el(
      "tr",
      "",
      el("td", "code", o.id),
      el("td", "", nameOf(o.location)),
      el("td", "", when(o.due)),
      el("td", "number", `${o.units}u`),
      el("td", "number", `${o.available}u`),
      el("td", "", pickupStatusBadge(o)),
    ),
  );
  const pickupPanel = panel(
    "Disruption Consequences on Pickup Commitments",
    btn("Generate Recovery Strategies", "primary", () => navigate("planner")),
    dataTable(["Order", "Shop", "Pickup Deadline", "Required", "Projected Stock", "Impact"], pickupRows, "Disruption impact on pickups"),
  );

  // Small Analysis Graphs for Disruption Monitor
  const poImpactChart = renderBarChart({
    data: kpis.deliveries.map(d => ({
      label: `${d.id} (${nameOf(d.location).split(" ")[0]})`,
      units: d.units,
      cancelled: d.cancelled,
    })),
    valueKey: "units",
    labelKey: "label",
    colorFn: row => (row.cancelled ? "#FF765E" : "#00D9D0"),
  });

  const shopShortageChart = renderBarChart({
    data: shops.map(s => ({
      label: s.name.split(" ")[0],
      shortage: kpis.board.filter(o => o.location === s.id && o.atRisk).reduce((sum, o) => sum + o.shortage, 0),
    })),
    valueKey: "shortage",
    labelKey: "label",
    colorFn: row => (row.shortage > 0 ? "#FF765E" : "#00D9D0"),
  });

  const miniChartsPanel = el(
    "div",
    "grid-2",
    panel("Purchase Order Volume & Pause Status", "Units per scheduled supplier PO", poImpactChart),
    panel("Shop-Level Unit Shortage Analysis", "Net unit deficit by retail shop", shopShortageChart),
  );

  return [
    pageHeader(
      "Disruption Monitor",
      "Simulate supplier shutdowns, inspect cancelled purchase orders, and trace downstream shop shortages.",
      toggleBtn,
      btn("Edit Suppliers / Orders (CRUD)", "secondary", () => navigate("manage-data")),
      btn("Go to Recovery Planner", "primary", () => navigate("planner")),
    ),
    summaryPanel,
    miniChartsPanel,
    buildShortageTimeline(scenario, shops, kpis.board, { title: "Disruption Impact Timeline", pinnedOrders: state.pinnedOrders }),
    el("div", "grid-2", poPanel, pickupPanel),
  ];
}

function executePlanApproval(ctx, plan, approvalFingerprint) {
  const { scenario, state, nameOf, refresh } = ctx;
  const recheck = validatePlanForApproval(scenario, ctx.bundle.kpis.disruption, state.dispatches, plan, state.approvedFingerprints);
  if (!recheck.valid) {
    showToast(recheck.error, "error");
    return false;
  }

  const approvalId = "APR-" + String(state.approvals.length + 1).padStart(3, "0");
  const createdIds = [];

  for (const instruction of plan.dispatches) {
    const quote = scenario.quotes.find(q => q.id === instruction.quote);
    const dispatchRecord = recordDispatch(
      scenario,
      state.dispatches,
      quote,
      instruction.location,
      instruction.units,
      {
        mode: "approved-plan",
        status: "Approved — Ready to Dispatch",
        planId: approvalId,
        planName: `${plan.code}: ${plan.name}`,
      },
    );
    state.dispatches.push(dispatchRecord);
    createdIds.push(dispatchRecord.id);

    const isWarehouse = scenario.locations.some(l => l.id === dispatchRecord.source && l.kind === "warehouse");
    appendMovement(
      state,
      isWarehouse ? "Warehouse Transfer (Approved)" : "Backup Supplier PO (Approved)",
      `${nameOf(dispatchRecord.source)} -> ${nameOf(dispatchRecord.location)}`,
      dispatchRecord.units,
      `${dispatchRecord.id} via ${approvalId} (${plan.name}) · ₹${dispatchRecord.cost}`,
    );
  }

  state.approvals.unshift({
    id: approvalId,
    timestamp: new Date().toISOString(),
    planId: plan.id,
    planCode: plan.code,
    planName: plan.name,
    totalCost: plan.totalCost,
    totalUnits: plan.totalUnits,
    savedOrders: plan.savedOrders.map(o => o.id),
    dispatchIds: createdIds,
    fingerprint: approvalFingerprint,
  });
  state.approvedFingerprints.push(approvalFingerprint);

  appendActivity(
    state,
    "Approval",
    `Approved ${plan.code} (${plan.name}): generated ${createdIds.join(", ")} saving ${plan.savedCount} pickup(s).`,
    { reference: approvalId, quantity: plan.totalUnits, cost: plan.totalCost },
  );

  showToast(`${plan.name} approved! ${createdIds.length} dispatch instruction(s) recorded.`, "success");
  refresh();
  return true;
}

function openApprovalModal(ctx, plan) {
  const { scenario, state, nameOf, bundle } = ctx;
  const check = validatePlanForApproval(scenario, bundle.kpis.disruption, state.dispatches, plan, state.approvedFingerprints);
  if (!check.valid) {
    showToast(check.error, "error");
    return;
  }

  const lines = plan.dispatches.map(d =>
    el(
      "li",
      "modal-list-item",
      el("strong", "", `${d.quote} (${d.kind})`),
      el("span", "", `${nameOf(d.source)} -> ${nameOf(d.location)} · ${d.units} units · ETA ${when(d.eta)} · ${money(d.cost)}`),
    ),
  );

  const body = el(
    "div",
    "modal-stack",
    el("p", "", `Approving ${plan.code} — ${plan.name} will commit inventory, update supplier purchase quantities, deduct ${money(plan.totalCost)} from remaining budget, and generate executable dispatch instructions.`),
    el("div", "summary-strip",
      el("span", "", `Pickups Saved: ${plan.savedCount}/${bundle.plansResult.atRiskCount}`),
      el("span", "", `Warehouse: ${plan.warehouseUnits}u`),
      el("span", "", `Backup Supplier: ${plan.supplierUnits}u`),
      el("span", "", `Budget After: ${money(plan.budgetRemaining)}`),
    ),
    el("h3", "modal-subheading", "Executable Dispatch Instructions"),
    el("ul", "modal-list", ...lines),
  );

  openModal({
    title: `Confirm Plan Approval · ${plan.code}`,
    body,
    actions: [
      close => btn("Cancel", "ghost", close),
      close => btn("Confirm & Execute Plan", "primary", () => {
        if (executePlanApproval(ctx, plan, check.fingerprint)) close();
      }),
    ],
  });
}

function openRejectModal(ctx, plan) {
  const { state, refresh } = ctx;
  const reasonSelect = selectControl("reject-reason-preset", [
    { id: "Budget preservation required", name: "Budget preservation required" },
    { id: "Prefer alternative supplier mix", name: "Prefer alternative supplier mix" },
    { id: "Awaiting customer confirmation on reschedule", name: "Awaiting customer confirmation on reschedule" },
    { id: "Warehouse stock reserved for walk-in buffer", name: "Warehouse stock reserved for walk-in buffer" },
  ], "Budget preservation required");
  const customInput = el("textarea", "input-control");
  customInput.rows = 3;
  customInput.placeholder = "Optional additional planner notes...";

  const body = el(
    "div",
    "modal-stack",
    el("p", "", `Rejecting ${plan.code} (${plan.name}) keeps inventory, dispatches, and budget completely unchanged.`),
    field("Primary Rejection Reason", reasonSelect),
    field("Planner Notes (optional)", customInput),
  );

  openModal({
    title: `Reject Strategy · ${plan.code}`,
    body,
    actions: [
      close => btn("Cancel", "ghost", close),
      close => btn("Record Rejection", "danger", () => {
        const reason = customInput.value.trim()
          ? `${reasonSelect.value} — ${customInput.value.trim()}`
          : reasonSelect.value;
        state.rejections.unshift({
          id: "REJ-" + String(state.rejections.length + 1).padStart(3, "0"),
          timestamp: new Date().toISOString(),
          planId: plan.id,
          planCode: plan.code,
          planName: plan.name,
          reason,
        });
        appendActivity(state, "Rejection", `Rejected ${plan.code} (${plan.name}): ${reason}`, {
          reference: plan.code,
          cost: 0,
        });
        // Auto-select next feasible alternative so planner can immediately inspect another option
        const nextPlan = ctx.bundle.plansResult.plans.find(p => p.feasible && p.id !== plan.id);
        if (nextPlan) state.selectedPlanId = nextPlan.id;
        showToast(`${plan.name} rejected. No stock or budget modified.`, "info");
        close();
        refresh();
      }),
    ],
  });
}

function openPlanDetailModal(ctx, plan) {
  const { nameOf } = ctx;
  const dispatchRows = plan.dispatches.map(d =>
    el(
      "tr",
      "",
      el("td", "code", d.quote),
      el("td", "", d.kind),
      el("td", "", nameOf(d.source)),
      el("td", "", nameOf(d.location)),
      el("td", "number", `${d.units}u`),
      el("td", "", when(d.eta)),
      el("td", "number", money(d.cost)),
    ),
  );

  const body = el(
    "div",
    "modal-stack",
    el("p", "", plan.explanation.whySelected),
    el("div", "kv-grid",
      el("div", "kv-item", el("span", "muted", "Intelligence Score"), el("strong", "number", `${plan.score.total} / 100`)),
      el("div", "kv-item", el("span", "muted", "Coverage"), el("strong", "number", `${plan.score.coverage} / 45`)),
      el("div", "kv-item", el("span", "muted", "Urgency"), el("strong", "number", `${plan.score.urgency} / 20`)),
      el("div", "kv-item", el("span", "muted", "Budget Efficiency"), el("strong", "number", `${plan.score.budget} / 20`)),
    ),
    plan.dispatches.length
      ? dataTable(["Route", "Type", "Source", "Destination", "Units", "ETA", "Cost"], dispatchRows, "Full plan dispatch details")
      : el("p", "muted", plan.reason),
    el("div", "explanation-box",
      el("p", "", el("strong", "", "Protected Orders: "), plan.explanation.ordersProtected),
      el("p", "", el("strong", "", "Unresolved Risks: "), plan.explanation.unresolvedRisks),
      el("p", "", el("strong", "", "Trade-Offs: "), plan.explanation.tradeOffs),
    ),
  );

  openModal({
    title: `${plan.code} — ${plan.name} (Full Plan)`,
    body,
    size: "lg",
    actions: [
      close => btn("Close", "ghost", close),
      ...(plan.feasible && plan.dispatches.length
        ? [close => btn("Approve This Plan", "primary", () => {
          close();
          openApprovalModal(ctx, plan);
        })]
        : []),
    ],
  });
}

export function plannerView(ctx) {
  const { scenario, state, bundle, nameOf, navigate } = ctx;
  const { kpis, plansResult } = bundle;
  const { plans, recommendedId, hasActiveShortage } = plansResult;

  if (!plans.some(p => p.id === state.selectedPlanId)) {
    state.selectedPlanId = recommendedId;
  }
  const activePlan = plans.find(p => p.id === state.selectedPlanId) || plans[2];
  const recommendedPlan = plans.find(p => p.id === recommendedId) || plans[2];

  const exportBtn = btn("Export Recovery Plans (CSV)", "secondary", () => {
    exportRecoveryPlansCsv(plansResult, scenario, nameOf);
    showToast("Exported recovery plans CSV.", "success");
  });

  if (!hasActiveShortage) {
    const hero = panel(
      "No Active Pickup Shortages",
      badge("6 / 6 Covered", "covered"),
      el(
        "div",
        "planner-empty-hero",
        el("p", "", kpis.disruption.active
          ? "All customer pickup commitments are now protected by existing stock and approved dispatches."
          : "Primary supplier dispatches are currently active on schedule. Trigger the 7-day supplier cancellation to generate and compare recovery strategies."),
        el(
          "div",
          "panel-footer-actions",
          !kpis.disruption.active
            ? btn("Simulate 7-Day Supplier Cancellation", "primary", () => toggleDisruption(ctx, true))
            : btn("View Dispatch Centre", "primary", () => navigate("warehouse")),
          btn("Open What-If Simulator", "secondary", () => navigate("simulator")),
        ),
      ),
    );
    return [
      pageHeader("Smart Recovery Planner", "Constraint-verified recovery optimization across warehouse stock, backup suppliers, routes, deadlines, and budget.", exportBtn),
      hero,
    ];
  }

  // Hero recommendation card
  const heroCard = el(
    "section",
    "card recommendation-hero",
    el(
      "div",
      "hero-main",
      el("div", "hero-badges", badge("RECOMMENDED STRATEGY", "accent"), badge(`${recommendedPlan.code}`, "neutral"), badge(`Score ${recommendedPlan.score.total}/100`, "covered")),
      el("h2", "", `${recommendedPlan.name}`),
      el("p", "hero-rationale", recommendedPlan.explanation.whySelected),
      el(
        "div",
        "hero-metrics",
        el("div", "", el("span", "muted", "Recovery Cost"), el("strong", "number", recommendedPlan.feasible ? money(recommendedPlan.totalCost) : "Infeasible")),
        el("div", "", el("span", "muted", "Pickups Saved"), el("strong", "number", `${recommendedPlan.savedCount} / ${plansResult.atRiskCount}`)),
        el("div", "", el("span", "muted", "Warehouse / Backup"), el("strong", "number", `${recommendedPlan.warehouseUnits}u / ${recommendedPlan.supplierUnits}u`)),
        el("div", "", el("span", "muted", "Budget Remaining"), el("strong", "number", money(recommendedPlan.budgetRemaining))),
      ),
      el(
        "div",
        "hero-actions",
        btn("Approve Recommended Plan", "primary", () => openApprovalModal(ctx, recommendedPlan)),
        btn("Inspect Full Plan", "secondary", () => openPlanDetailModal(ctx, recommendedPlan)),
      ),
    ),
  );

  // 5 Strategy Cards (Plans A-E)
  const strategyCards = el(
    "div",
    "strategy-grid",
    ...plans.map(plan => {
      const isSelected = plan.id === activePlan.id;
      const isRec = plan.id === recommendedId;
      const card = el(
        "article",
        `card strategy-card${isSelected ? " is-selected" : ""}${!plan.feasible ? " is-infeasible" : ""}`,
        el(
          "div",
          "strategy-head",
          el("div", "", el("span", "strategy-code", plan.code), el("h3", "", plan.name)),
          el("div", "strategy-badges", isRec ? badge("Recommended", "accent") : null, plan.feasible ? badge(`Score ${plan.score.total}`, "covered") : badge("Infeasible", "risk")),
        ),
        el("p", "muted strategy-sub", plan.subtitle),
        el(
          "div",
          "strategy-stats",
          el("div", "", el("span", "muted", "Cost"), el("strong", "number", plan.feasible ? money(plan.totalCost) : "—")),
          el("div", "", el("span", "muted", "Saved"), el("strong", "number", `${plan.savedCount}/${plansResult.atRiskCount}`)),
          el("div", "", el("span", "muted", "Still At Risk"), el("strong", "number", String(plan.stillAtRiskCount))),
          el("div", "", el("span", "muted", "Units (WH/Sup)"), el("strong", "number", `${plan.warehouseUnits}/${plan.supplierUnits}`)),
          el("div", "", el("span", "muted", "ETA"), el("strong", "number", plan.etaRange)),
          el("div", "", el("span", "muted", "Budget Left"), el("strong", "number", money(plan.budgetRemaining))),
        ),
        plan.warehouseOnlyNote ? el("p", "strategy-note", plan.warehouseOnlyNote) : null,
        !plan.feasible ? el("p", "strategy-error", plan.reason) : null,
        el(
          "div",
          "strategy-actions",
          btn(isSelected ? "Inspecting Rationale" : "Select & Explain", isSelected ? "secondary" : "ghost", () => {
            state.selectedPlanId = plan.id;
            ctx.refresh();
          }),
          btn("View Full Plan", "ghost", () => openPlanDetailModal(ctx, plan)),
          plan.feasible ? btn("Approve", "primary", () => openApprovalModal(ctx, plan)) : null,
          btn("Reject", "ghost", () => openRejectModal(ctx, plan)),
        ),
      );
      return card;
    }),
  );

  // Intelligent Decision Explanation Panel for selected plan
  const explainPanel = panel(
    `Intelligent Decision Explanation · ${activePlan.code} (${activePlan.name})`,
    el("div", "panel-inline-actions",
      activePlan.feasible ? btn("Approve Selected Plan", "primary", () => openApprovalModal(ctx, activePlan)) : null,
      btn("Reject Selected Plan", "danger", () => openRejectModal(ctx, activePlan)),
    ),
    el(
      "div",
      "explanation-grid",
      el("div", "explain-item", el("h4", "", "Why Selected"), el("p", "", activePlan.explanation.whySelected)),
      el("div", "explain-item", el("h4", "", "Orders Protected"), el("p", "", activePlan.explanation.ordersProtected)),
      el("div", "explain-item", el("h4", "", "Sourcing & Route Rationale"), el("p", "", activePlan.explanation.sourcingRationale)),
      el("div", "explain-item", el("h4", "", "Financial Breakdown"), el("p", "", activePlan.explanation.financialImpact)),
      el("div", "explain-item", el("h4", "", "Trade-Off Analysis"), el("p", "", activePlan.explanation.tradeOffs)),
      el("div", "explain-item", el("h4", "", "Unresolved Risks & Follow-Up"), el("p", "", activePlan.explanation.unresolvedRisks)),
    ),
    el("div", "score-breakdown-strip",
      el("strong", "", `Intelligence Score Breakdown (${activePlan.score.total}/100): `),
      el("span", "number", `Coverage ${activePlan.score.coverage}/45 · Urgency ${activePlan.score.urgency}/20 · Budget ${activePlan.score.budget}/20 · Efficiency ${activePlan.score.efficiency}/15`),
    ),
    el("p", "engine-transparency", activePlan.explanation.engineNote),
  );

  // Side-by-side comparison matrix + Rescue Price per Order + Plan Reliability Test
  const compareRows = plans.map(p => {
    const rescuePerOrder = p.feasible && p.savedCount > 0 ? money(Math.round(p.totalCost / p.savedCount)) : "—";
    const reliabilityTag = !p.feasible
      ? badge("Infeasible", "risk")
      : p.warehouseUnits >= p.supplierUnits
        ? badge("High (Internal Stock)", "covered")
        : badge("Moderate (Backup ETA)", "warning");
    return el(
      "tr",
      p.id === activePlan.id ? "row-highlight" : "",
      el("td", "", el("strong", "", p.code), " ", p.name),
      el("td", "", p.feasible ? badge("Feasible", "covered") : badge("Infeasible", "risk")),
      el("td", "number", p.feasible ? money(p.totalCost) : "—"),
      el("td", "number", rescuePerOrder),
      el("td", "number", `${p.savedCount} / ${plansResult.atRiskCount}`),
      el("td", "", reliabilityTag),
      el("td", "number", `${p.warehouseUnits}u / ${p.supplierUnits}u`),
      el("td", "number", money(p.budgetRemaining)),
      el("td", "", p.etaRange),
      el("td", "number", `${p.score.total}/100`),
    );
  });
  const comparePanel = panel(
    "Side-by-Side Strategy Comparison, Rescue Price & Reliability Test",
    `${plans.filter(p => p.feasible).length} of ${plans.length} feasible`,
    dataTable(
      ["Strategy", "Status", "Total Cost", "Rescue ₹/Order", "Saved", "Reliability Test", "WH / Sup", "Budget Left", "ETA", "Score"],
      compareRows,
      "Recovery strategy comparison",
    ),
  );

  // Before vs After Comparison + Extra Budget Benefit + Dual Disruption Test + Supplier PO Draft
  const beforeAfterPanel = panel(
    `Before vs After Comparison · ${activePlan.code}`,
    badge(activePlan.feasible ? "Constraint Verified" : "Infeasible", activePlan.feasible ? "covered" : "risk"),
    dataTable(
      ["Metric", "Before Recovery (Disrupted)", `After ${activePlan.code}`],
      [
        el("tr", "", el("td", "", "Covered Pickups"), el("td", "number", `${kpis.coveredPickups} / ${kpis.totalPickups}`), el("td", "number", `${Math.min(kpis.totalPickups, kpis.coveredPickups + (activePlan.feasible ? activePlan.savedCount : 0))} / ${kpis.totalPickups}`)),
        el("tr", "", el("td", "", "At-Risk Pickups"), el("td", "number", String(kpis.atRiskPickups)), el("td", "number", String(activePlan.feasible ? activePlan.stillAtRiskCount : kpis.atRiskPickups))),
        el("tr", "", el("td", "", "Shortage Units"), el("td", "number", `${kpis.shortageUnits}u`), el("td", "number", `${activePlan.feasible ? activePlan.remainingAtRisk.reduce((s, o) => s + o.shortage, 0) : kpis.shortageUnits}u`)),
        el("tr", "", el("td", "", "Remaining Budget"), el("td", "number", money(kpis.remainingBudget)), el("td", "number", money(activePlan.feasible ? activePlan.budgetRemaining : kpis.remainingBudget))),
      ],
      "Before vs After recovery comparison",
    ),
    el(
      "div",
      "controls-row",
      el("span", "muted", activePlan.stillAtRiskCount > 0
        ? `Extra Budget Benefit: Increasing budget by +₹400 unlocks full 3/3 coverage via Palasia backup supply.`
        : `Extra Budget Benefit: All ${plansResult.atRiskCount}/${plansResult.atRiskCount} at-risk pickups are already covered within current budget.`),
      btn("Run Backup Supplier Failure Test (Dual Disruption)", "secondary btn-sm", () => {
        const whOnly = plans.find(p => p.id === "plan-d") || plans[0];
        showToast(
          `Dual Disruption Test (Central + Palasia Offline): Only ${whOnly.warehouseUnits}u internal warehouse stock remains available; max ${Math.min(1, plansResult.atRiskCount)} urgent pickup(s) can be saved without backup.`,
          "warning",
        );
      }),
      btn("Draft Supplier Purchase Message", "secondary btn-sm", () => {
        const units = Math.max(12, activePlan.supplierUnits || 12);
        openModal({
          title: "Supplier Purchase Message Draft (Palasia Electrical Wholesale)",
          body: el("div", "modal-stack",
            el("p", "muted", "Ready-to-send WhatsApp / Email restock order:"),
            el("pre", "kv-item mono", `URGENT PO REQUEST · Stock Switch (${scenario.name})\nProduct: ${scenario.product}\nQuantity: ${units} units (Quote Q-22 @ ₹40/u = ${money(units * 40)})\nRequired ETA: Before 26 Mar 10:00 IST\nDeliver to: Rau & Vijay Nagar Shops, Indore`),
          ),
          actions: [close => btn("Close", "primary", close)],
        });
      }),
    ),
  );

  // Customer Call List for orders still unresolved under active plan
  const callListPanel = activePlan.remainingAtRisk.length
    ? panel(
      "Customer Reschedule Call List (Unresolved Orders)",
      `${activePlan.remainingAtRisk.length} customer order(s) need proactive contact under ${activePlan.code}`,
      dataTable(
        ["Order", "Shop", "Deadline", "Required", "Available", "Shortage", "Recommended Action"],
        activePlan.remainingAtRisk.map(o =>
          el(
            "tr",
            "",
            el("td", "code", o.id),
            el("td", "", nameOf(o.location)),
            el("td", "", when(o.due)),
            el("td", "number", `${o.units}u`),
            el("td", "number", `${o.available}u`),
            el("td", "number", `${o.shortage}u`),
            el("td", "", "Why not saved: budget/route cap or ETA > deadline. Notify customer to reschedule."),
          ),
        ),
        "Customer reschedule call list",
      ),
    )
    : null;

  // Approval & Rejection History
  const historyRows = [
    ...state.approvals.map(a =>
      el("tr", "", el("td", "code", a.id), el("td", "", badge("Approved", "covered")), el("td", "", `${a.planCode} · ${a.planName}`), el("td", "number", money(a.totalCost)), el("td", "", `${a.dispatchIds.join(", ")} (saved ${a.savedOrders.join(", ")})`), el("td", "", formatIsoTimestamp(a.timestamp))),
    ),
    ...state.rejections.map(r =>
      el("tr", "", el("td", "code", r.id), el("td", "", badge("Rejected", "risk")), el("td", "", `${r.planCode} · ${r.planName}`), el("td", "number", "₹0"), el("td", "", r.reason), el("td", "", formatIsoTimestamp(r.timestamp))),
    ),
  ];
  const historyPanel = panel(
    "Human Approval & Rejection Audit",
    `${state.approvals.length} approved · ${state.rejections.length} rejected`,
    historyRows.length
      ? dataTable(["Decision ID", "Decision", "Strategy", "Spend", "Outcome / Reason", "Timestamp"], historyRows, "Approval history")
      : emptyState("No planner decisions recorded yet", "Select a strategy above and choose Approve or Reject to record an audited decision."),
  );

  return [
    pageHeader(
      "Smart Recovery Planner",
      "Multi-strategy decision engine with constraint guarantees, transparent explanations, and human-in-the-loop approval.",
      exportBtn,
    ),
    buildApprovalCountdownBanner(kpis, nameOf, navigate),
    heroCard,
    strategyCards,
    explainPanel,
    beforeAfterPanel,
    comparePanel,
    callListPanel,
    historyPanel,
  ];
}

export function analyticsView(ctx) {
  const { scenario, bundle, nameOf } = ctx;
  const { kpis, plansResult, charts } = bundle;
  const recommended = plansResult.plans.find(p => p.id === plansResult.recommendedId);

  const exportBtn = btn("Export Impact Analytics (CSV)", "secondary", () => {
    exportAnalyticsReportCsv(bundle);
    showToast("Exported impact analytics CSV.", "success");
  });
  const printBtn = btn("Print Executive Report", "primary", () => window.print());

  const kpiBar = el(
    "section",
    "kpi-grid kpi-grid-4",
    kpiCard({ label: "Total Pickups", value: kpis.totalPickups, hint: `${kpis.totalDemandUnits} total ordered units` }),
    kpiCard({ label: "Pickups Recovered", value: kpis.recoveredPickups, tone: "covered", hint: `Of ${kpis.initiallyAtRiskCount} disrupted pickups` }),
    kpiCard({ label: "Remaining At Risk", value: kpis.atRiskPickups, tone: kpis.atRiskPickups > 0 ? "risk" : "covered", hint: `${kpis.shortageUnits}u current deficit` }),
    kpiCard({ label: "Recovery Spend", value: money(kpis.spent), hint: `${kpis.budgetUtilizationPct}% budget utilized` }),
    kpiCard({ label: "Budget Utilization", value: `${kpis.budgetUtilizationPct}%`, hint: `${money(kpis.remainingBudget)} remaining` }),
    kpiCard({ label: "Warehouse Utilization", value: `${kpis.warehouseUtilizationPct}%`, hint: `${kpis.warehouseDispatched}/${kpis.warehouseOpening}u dispatched` }),
    kpiCard({ label: "Supplier Dependency", value: `${kpis.supplierDependencyPct}%`, hint: `${kpis.supplierDispatchedUnits}u via backup supplier` }),
    kpiCard({ label: "Recovery Success Rate", value: `${kpis.recoverySuccessRate}%`, tone: kpis.recoverySuccessRate >= 100 ? "covered" : "accent", hint: "Fulfillment protection score" }),
  );

  const chart1 = panel(
    "1. Pickup Recovery Comparison",
    "Baseline vs current state vs recovery strategies",
    renderStackedBarChart({
      data: charts.pickupComparison,
      series: [
        { key: "covered", label: "Covered Pickups", color: "#00D9D0" },
        { key: "atRisk", label: "At-Risk Pickups", color: "#dc2626" },
      ],
    }),
  );

  const chart2 = panel(
    "2. Recovery Cost by Strategy",
    `Compared against ${money(kpis.budget)} budget ceiling`,
    renderBarChart({
      data: charts.strategyCosts,
      valueKey: "cost",
      labelKey: "label",
      valuePrefix: "₹",
      thresholdValue: kpis.budget,
      thresholdLabel: `Budget ${money(kpis.budget)}`,
      colorFn: row => (!row.feasible ? "#A6B4BF" : row.isRecommended ? "#00D9D0" : "#FF765E"),
    }),
  );

  const chart3 = panel(
    "3. Inventory Distribution",
    "Available, dispatched, and committed units across locations",
    renderGroupedBarChart({
      data: charts.inventoryDistribution,
      series: [
        { key: "available", label: "Available Now", color: "#00D9D0" },
        { key: "incoming", label: "Incoming Stock", color: "#FF765E" },
        { key: "committed", label: "Committed Demand", color: "#d97706" },
      ],
    }),
  );

  const chart4 = panel(
    "4. Supplier & Route Comparison",
    "Unit cost (₹) vs capacity (units) across active recovery quotes",
    renderGroupedBarChart({
      data: charts.supplierComparison,
      series: [
        { key: "costPerUnit", label: "Cost / Unit (₹)", color: "#FF765E" },
        { key: "capacity", label: "Route Capacity (u)", color: "#0ea5e9" },
      ],
    }),
  );

  const chart5 = panel(
    "5. Daily Disruption Timeline",
    "Daily customer units covered vs at-risk across horizon",
    renderStackedBarChart({
      data: charts.dailyTimeline,
      series: [
        { key: "coveredUnits", label: "Covered Units", color: "#00D9D0" },
        { key: "partialUnits", label: "Shortfall Stock Held", color: "#f59e0b" },
        { key: "shortUnits", label: "Net Shortage Units", color: "#dc2626" },
      ],
    }),
  );

  const chart6 = panel(
    "6. Budget Utilization",
    "Actual spend vs recommended plan vs remaining headroom",
    renderDonutChart({
      slices: charts.budgetSlices,
      centerValue: `${kpis.budgetUtilizationPct}%`,
      centerLabel: "Spent",
      formatValue: v => money(v),
    }),
  );

  const summaryPanel = panel(
    "Business Impact Summary",
    `${scenario.name} · Derived directly from live state`,
    el(
      "div",
      "impact-summary-text",
      el("p", "", `Across ${kpis.totalPickups} scheduled customer pickups (${kpis.totalDemandUnits} total units) at ${shopsList(scenario, nameOf)}, ${kpis.coveredPickups} pickups are currently covered and ${kpis.atRiskPickups} remain at risk (${kpis.shortageUnits} units short).`),
      el("p", "", recommended?.feasible && !recommended.noActionNeeded
        ? `Executing the top-ranked ${recommended.name} strategy requires ${money(recommended.totalCost)} (${recommended.warehouseUnits} warehouse units + ${recommended.supplierUnits} backup supplier units), raising coverage to ${recommended.totalCoveredAfter}/${recommended.totalOrders} pickups while preserving ${money(recommended.budgetRemaining)} in budget reserves.`
        : kpis.atRiskPickups === 0
          ? "Zero outstanding pickup risk remains; total recovery spend is " + money(kpis.spent) + " out of " + money(kpis.budget) + "."
          : "Current resource constraints block full recovery; adjust parameters in the What-If Simulator to test mitigation options."),
    ),
  );

  return [
    pageHeader("Impact Analytics", "Live operational metrics, strategy cost-benefit visualizations, and executive reporting.", exportBtn, printBtn),
    kpiBar,
    el("div", "grid-2", chart1, chart2),
    el("div", "grid-2", chart3, chart4),
    el("div", "grid-2", chart5, chart6),
    summaryPanel,
  ];
}

function shopsList(scenario, nameOf) {
  return scenario.locations.filter(l => l.kind === "shop").map(l => nameOf(l.id)).join(" & ");
}
