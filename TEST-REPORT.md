# Save the Orders — Verification & Test Report

**Test Date:** 11 December 2026  
**Branch:** `feat/save-the-orders-platform` (baseline preserved on `backup/original-starter` & `main`)  
**Environments Verified:**  
- **Node.js Logic & Constraint Suite:** `v26.13.1` (`node tests/verify_logic.mjs`)  
- **Headless Google Chrome E2E Suite:** Real browser execution against `http://127.0.0.1:8090/` via Chrome DevTools Protocol (`1440x900` desktop and `390x844` mobile)

---

## Summary of Results

| Suite | Result | Console / Runtime Errors |
|---|---|---|
| `node tests/verify_logic.mjs` | **PASSED** (All unit, planner, constraint, approval, what-if, and CSV assertions) | 0 |
| Headless Chrome E2E Suite (Tests 1–14 + all 11 views) | **PASSED** (All interactive DOM flows, reload persistence, and responsive checks) | 0 |

---

## Detailed Test Coverage (Required Cases 1–14)

| Test ID | Test Case Description | Verified Method & Observed Outcome | Status |
|---|---|---|---|
| **TEST 1** | Open application and verify all 6 baseline pickup commitments (`PU-214` to `PU-219`) | Verified in original starter screenshot (`orig.png`), Node `pickupBoard()`, and redesigned Executive Overview: `6/6` covered, `0` at risk. | **PASS** |
| **TEST 2** | Trigger 7-day supplier cancellation | Clicked `#supplier-toggle` ("Record supplier cancellation") in Chrome; top status changed to `3 Pickups At Risk` and paused `PO-461` (24u) & `PO-462` (12u). | **PASS** |
| **TEST 3** | Verify 3 of 6 pickups become at risk in starting scenario | Verified exact at-risk orders `PU-216`, `PU-218`, `PU-219` (`22u` net deficit across shops). | **PASS** |
| **TEST 4** | Verify shortage calculations for Rau & Vijay Nagar | Checked **Shop Operations** in headless Chrome: Rau shows `PU-216` short `6u` (`2u` available vs `8u` needed) and `PU-218` short `8u` (`2u` vs `10u`); Vijay Nagar shows `PU-219` short `8u` (`0u` vs `8u`). | **PASS** |
| **TEST 5** | Generate all 5 recovery strategies (Plans A–E) | Opened **Smart Recovery Planner**: rendered `PLAN A` (Lowest Cost, ₹120, 1/3), `PLAN B` (Max Pickups, ₹720, 3/3), `PLAN C` (Balanced, ₹720, 3/3, Score 84/100), `PLAN D` (Warehouse-First, ₹720, 3/3), `PLAN E` (Alternative Supplier, ₹960, 3/3). | **PASS** |
| **TEST 6** | Verify constraints (inventory, supplier availability, route capacity, budget) | Verified via Node assertions and planner verification pass: warehouse <= `12u`, backup <= `24u`, route capacities respected, spend <= `₹1,200`. | **PASS** |
| **TEST 7** | Verify late-arriving stock cannot save earlier pickups | Tested in Node (`Q-17` shifted to `2027-03-26T15:00`, `Q-22` to `2027-03-27T18:00`): `PU-216` (12:00 deadline) stayed uncovered, and `PLAN E` returned `feasible: false` explaining late ETA. | **PASS** |
| **TEST 8** | Approve a recovery plan | Rejected Plan E first, then clicked **Approve Recommended Plan** on `PLAN C` and confirmed modal; generated `TX-001`, `TX-002`, `TX-003` (`APR-001`). | **PASS** |
| **TEST 9** | Verify warehouse stock & pickup projections update correctly | Confirmed warehouse available dropped `12u -> 0u`, remaining budget updated `₹1,200 -> ₹480`, and pickups updated to `Disruption Mitigated (6/6)`. | **PASS** |
| **TEST 10** | Reject a recovery plan and verify inventory remains unchanged | Rejected `PLAN E` via modal; verified `3 Pickups At Risk` and `₹1,200 / ₹1,200` budget remained unchanged while audit logged `REJ-001`. | **PASS** |
| **TEST 11** | Change simulation budget and verify recommendation adapts | In **What-If Simulator**, changed budget input (`#sim-budget-num`) to `500`: simulated Balanced recommendation shifted from `₹720 (3/3)` to `₹320 (2/3)` while live budget stayed `₹480 / ₹1,200`. | **PASS** |
| **TEST 12** | Refresh browser and verify persisted state | Executed `Page.reload()` in Chrome: `Disruption Mitigated (6/6)` and `₹480 / ₹1,200` budget remained restored from `localStorage`. | **PASS** |
| **TEST 13** | Reset demonstration scenario and verify return to original state | Clicked `#top-reset-btn` ("Reset Demo") and confirmed reset modal: returned cleanly to `All 6 Pickups Covered` and `₹1,200 / ₹1,200` budget. | **PASS** |
| **TEST 14** | Check application at desktop and mobile widths | Verified `document.documentElement.scrollWidth <= window.innerWidth` at `1440x900` (desktop) and `390x844` (mobile) with screenshots saved. | **PASS** |

---

## Additional Functional Checks Verified

- **Manual Dispatch Workflow (`START-HERE.md` flow):** After reset and triggering cancellation, recorded a manual dispatch of `6u` on `Q-17` to `rau`; verified at-risk pickups dropped from `3` to `2` and budget reduced to `₹1,080 / ₹1,200`.
- **Negative Inventory Protection:** Attempted removing `999` units on **Inventory Management**; blocked with error toast `"Negative inventory blocked: Rau shop only has 10 available unit(s)."`
- **All 11 Sidebar Views Rendered:** Verified non-empty DOM rendering and zero uncaught JS/console errors across `overview`, `disruption`, `planner`, `inventory`, `suppliers`, `shop`, `warehouse`, `simulator`, `analytics` (all 6 SVG charts rendered), `activity`, and `settings`.
- **Legacy Python Warehouse Report (`plan.py`):** Executed `python plan.py` cleanly (`3 of 36 stock lines flagged`, generated `out/report.html`).

---

## Visual Verification Artifacts

Captured screenshots are available in [`screenshots/`](screenshots/):
- `01-executive-overview-disrupted.png`
- `02-smart-recovery-planner.png`
- `03-warehouse-dispatch.png`
- `04-what-if-simulator.png`
- `05-impact-analytics.png`
- `06-mobile-overview.png`
