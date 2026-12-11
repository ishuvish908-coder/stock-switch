import assert from "node:assert/strict";
import fs from "node:fs";
import {
  pickupBoard,
  dispatchLimit,
  recordDispatch,
  effectiveScenario,
  dispatchedUnits,
  dispatchSpend,
} from "../operations.mjs";
import { generateRecoveryPlans, validatePlanForApproval } from "../planner.mjs";
import { computeAnalyticsBundle } from "../analytics.mjs";
import { defaultSimulationParams, runWhatIfSimulation } from "../simulator.mjs";
import { createInitialState } from "../storage.mjs";
import { toCsv } from "../exports.mjs";

const baseScenario = JSON.parse(fs.readFileSync(new URL("../data/pickups.json", import.meta.url), "utf8"));

// Initial state merged via effectiveScenario must preserve ₹1,200 budget and 7 days
const initMerged = effectiveScenario(baseScenario, createInitialState(baseScenario));
assert.equal(initMerged.budget, 1200, "Initial budget must remain ₹1,200 when budgetOverride is null");
assert.equal(initMerged.days, 7, "Initial disruption days must remain 7");

// TEST 1: Baseline six pickup commitments all covered
const baseline = pickupBoard(baseScenario, false, []);
assert.equal(baseline.length, 6, "Expected 6 pickup orders");
assert.equal(baseline.filter(o => o.atRisk).length, 0, "Baseline should have 0 at-risk pickups");

// TEST 2 & 3: 7-day cancellation puts 3 of 6 pickups at risk
const disrupted = pickupBoard(baseScenario, true, []);
const riskIds = disrupted.filter(o => o.atRisk).map(o => o.id);
assert.deepEqual(riskIds, ["PU-216", "PU-218", "PU-219"]);

// TEST 4: Exact shortage numbers for Rau and Vijay Nagar
const byId = Object.fromEntries(disrupted.map(o => [o.id, o]));
assert.equal(byId["PU-214"].atRisk, false);
assert.equal(byId["PU-216"].available, 2);
assert.equal(byId["PU-216"].shortage, 6);
assert.equal(byId["PU-218"].available, 2);
assert.equal(byId["PU-218"].shortage, 8);
assert.equal(byId["PU-215"].atRisk, false);
assert.equal(byId["PU-217"].atRisk, false);
assert.equal(byId["PU-219"].available, 0);
assert.equal(byId["PU-219"].shortage, 8);

// TEST 5 & 6: All 5 strategies respect warehouse stock, route capacity, supplier availability, budget
const plansRes = generateRecoveryPlans(baseScenario, true, []);
assert.equal(plansRes.plans.length, 5, "Expected 5 strategies (Plans A-E)");
for (const plan of plansRes.plans) {
  assert.equal(plan.feasible, true, `${plan.code} should be feasible at ₹1,200 budget`);
  assert.ok(plan.totalCost <= baseScenario.budget, `${plan.code} exceeded budget`);
  assert.ok(plan.warehouseUnits <= 12, `${plan.code} exceeded warehouse stock`);
  assert.ok(plan.supplierUnits <= 24, `${plan.code} exceeded backup supplier capacity`);
  for (const q of baseScenario.quotes) {
    const used = plan.dispatches.filter(d => d.quote === q.id).reduce((s, d) => s + d.units, 0);
    assert.ok(used <= q.capacity, `${plan.code} exceeded quote ${q.id} capacity`);
  }
}
assert.equal(plansRes.plans[0].totalCost, 120, "Plan A (Lowest Cost) should spend ₹120");
assert.equal(plansRes.plans[0].savedCount, 1);
assert.equal(plansRes.plans[1].savedCount, 3, "Plan B (Max Pickups) should save all 3 at-risk orders");
assert.equal(plansRes.plans[2].savedCount, 3, "Plan C (Balanced) should save all 3 at-risk orders");
assert.equal(plansRes.plans[4].warehouseUnits, 0, "Plan E (Alternative Supplier) preserves all 12 warehouse units");
assert.equal(plansRes.plans[4].totalCost, 960);

// TEST 7: Late-arriving stock cannot save earlier pickups
const lateScenario = effectiveScenario(baseScenario, {
  quoteOverrides: {
    "Q-17": { eta: "2027-03-26T15:00" }, // misses PU-216 (12:00)
    "Q-22": { eta: "2027-03-27T18:00" }, // misses ALL pickups
  },
});
const latePlans = generateRecoveryPlans(lateScenario, true, []);
for (const p of latePlans.plans) {
  assert.equal(p.savedOrders.some(o => o.id === "PU-216"), false, "Late stock must NOT save PU-216");
}
assert.equal(latePlans.plans[4].feasible, false, "Backup-only plan must be infeasible when ETA misses all deadlines");

// TEST 8 & 9: Approving Plan A updates stock, budget, and pickup board + blocks duplicate approval
const state = createInitialState(baseScenario);
state.disruption.active = true;
const planA = plansRes.plans[0];
const val1 = validatePlanForApproval(baseScenario, true, state.dispatches, planA, state.approvedFingerprints);
assert.equal(val1.valid, true);
for (const d of planA.dispatches) {
  const quote = baseScenario.quotes.find(q => q.id === d.quote);
  state.dispatches.push(recordDispatch(baseScenario, state.dispatches, quote, d.location, d.units));
}
state.approvedFingerprints.push(val1.fingerprint);
const postApproveBoard = pickupBoard(baseScenario, true, state.dispatches);
assert.equal(postApproveBoard.filter(o => o.atRisk).length, 2, "Approving Plan A reduces at-risk pickups from 3 to 2");
assert.equal(12 - dispatchedUnits(state.dispatches, "source", "depot"), 6, "Warehouse stock reduced to 6");
assert.equal(baseScenario.budget - dispatchSpend(state.dispatches), 1080, "Remaining budget updated to ₹1,080");

const dupCheck = validatePlanForApproval(baseScenario, true, state.dispatches, planA, state.approvedFingerprints);
assert.equal(dupCheck.valid, false, "Duplicate approval of identical plan must be blocked");

// TEST 11: What-If simulator budget sensitivity without mutating live state
const liveState = createInitialState(baseScenario);
liveState.disruption.active = true;
const simParams = defaultSimulationParams(baseScenario, liveState);
simParams.budget = 500;
const simOut = runWhatIfSimulation(baseScenario, liveState, simParams);
assert.equal(simOut.simulated.recommended.totalCost, 320, "With ₹500 budget, Balanced should adapt to ₹320 saving 2 pickups");
assert.equal(simOut.simulated.recommended.savedCount, 2);
assert.equal(simOut.deltas.recommendationChanged, true);
assert.equal(liveState.budgetOverride, null, "What-If must NOT mutate live state");

// Manual dispatch guard & analytics integrity
assert.equal(dispatchLimit(baseScenario, [], baseScenario.quotes[0]), 12);
assert.equal(dispatchLimit(baseScenario, [], baseScenario.quotes[1]), 24);
assert.throws(() => recordDispatch(baseScenario, [], baseScenario.quotes[0], "rau", 13), /whole quantity/);
const bundle = computeAnalyticsBundle(baseScenario, liveState);
assert.ok(bundle.health.total >= 0 && bundle.health.total <= 100);
assert.equal(bundle.charts.strategyCosts.length, 5);
const csvText = toCsv(["A", "B"], [["Hello, world", 42]]);
assert.ok(csvText.includes('"Hello, world",42'));

console.log("ALL UNIT & ENGINE ASSERTIONS PASSED!");
