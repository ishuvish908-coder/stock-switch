# Save the Orders

**Predict. Recover. Deliver.**  
*PS-03 — Supply Chain Disruption & Recovery Management Platform*

Save the Orders is an interactive supply chain disruption command center built for retail fulfillment teams facing sudden supplier shutdowns. Using the supplied Indore retail dataset (`data/pickups.json`), it evaluates how a supplier outage threatens time-sensitive customer pickups across shops, generates constraint-verified recovery strategies across internal warehouse stock and backup wholesalers, explains the trade-offs behind each option, and routes human-approved decisions into executable dispatch instructions.

---

## Problem Statement (PS-03 — Disruption Planner)

A retailer promises fixed-time customer pickups at two local shops (**Rau shop** and **Vijay Nagar shop**). When the primary supplier (**Central Cable Supply**) pauses dispatches for **7 days**, scheduled purchase orders (`PO-461`, `PO-462`) are cancelled, putting upcoming customer pickup commitments at risk.

Operations managers need a transparent, fast decision tool that:
1. Pinpoints **exact pickup commitments at risk** and **unit shortages** by shop and deadline.
2. Evaluates feasible recovery actions using **warehouse stock**, **backup supplier quotes**, **route capacities**, **arrival ETAs**, and **recovery budget**.
3. Requires **human-in-the-loop approval** before committing stock or spending budget.
4. Converts approved plans into **executable warehouse and purchasing instructions** while tracking live inventory and audit history.

---

## Core Features

### 11 Integrated Workspaces
1. **Executive Overview** — 10 live KPIs, transparent 4-factor **Supply Chain Health Score**, disruption severity overview, 7-day shortage timeline, actionable alerts, and recent activity feed.
2. **Disruption Monitor** — Record or restore supplier cancellations, customize pause duration (1–14 days) and start date, switch scenario presets, and inspect paused purchase orders and pickup impacts.
3. **Smart Recovery Planner (Main USP)** — Constraint-verified optimization engine generating 5 distinct strategies:
   - **Plan A — Lowest Cost**: Minimises expenditure by fixing the earliest urgent shortage (`₹120`, saves `PU-216`).
   - **Plan B — Maximum Pickups Saved**: Maximises on-time customer pickups fulfilled before deadlines (`3/3` at-risk saved).
   - **Plan C — Balanced Recovery**: Optimises the transparent **Recovery Intelligence Score** balancing fulfillment coverage, deadline urgency, budget headroom, and warehouse efficiency (`₹720`, saves all 3 at-risk orders).
   - **Plan D — Warehouse-First Recovery**: Prioritises lower-cost internal depot inventory (`Indore warehouse`) before external supplier purchases.
   - **Plan E — Alternative Supplier Recovery**: Uses external backup wholesale (`Palasia Electrical Wholesale`) to protect internal depot safety stock (`₹960`, 12 depot units preserved).
   - Includes side-by-side comparison, decision explanation panel, customer reschedule call list, **Approval Confirmation Modal**, **Rejection Reason Modal**, duplicate-approval guard, and CSV export.
4. **Inventory Management** — Live shop & warehouse stock balances, search & filtering, stock adjustments with **negative-inventory prevention**, direct inter-site transfers, low-stock alerts, and stock movement history.
5. **Supplier Intelligence** — Compares primary supplier schedules, internal warehouse routes, and backup wholesalers across unit price, capacity, delivery ETA, and simulated reliability status.
6. **Shop Operations** — Preserved & enhanced Rau and Vijay Nagar queues with filters (shop, date, status, priority), **Cannot Slip (`★ Pin`)** order prioritization, shortage warnings, and incoming transfers.
7. **Warehouse & Dispatch Centre** — Displays approved plan dispatch instructions (`Approved -> In Transit -> Delivered`), preserves the **Manual Dispatch Slip** across `Q-17` and `Q-22`, enforces route/stock/budget ceilings, and records the full dispatch log.
8. **What-If Simulator** — Isolated sandbox sliders for budget, shutdown duration, warehouse stock, backup ETA shift, backup price, demand scale, and route capacity with delta comparisons, local snapshots, and confirmation-gated apply.
9. **Impact Analytics** — 8 impact metrics, 6 responsive SVG interactive charts (pickup recovery comparison, strategy cost vs budget ceiling, inventory distribution, supplier comparison, daily timeline, budget utilization), business impact summary, CSV export, and print-ready reporting.
10. **Activity History** — Filterable and searchable audit trail covering disruptions, plan generation, approvals, rejections, dispatches, stock movements, and resets.
11. **Settings** — Demo Mode controls, scenario preset switcher, budget warning threshold configuration, `localStorage` persistence toggle, system diagnostics, and one-click demonstration reset.

### Preserved Legacy Python Warehouse CLI
The original multi-SKU CSV/Python report in the starter kit (`plan.py`, `projection.py`, `report.py`, `sheets.py`, `stock_report.py`) remains intact and runnable:
```sh
python plan.py
```

---

## Technology Stack

- **Frontend:** Semantic HTML5, modular CSS3 (custom dark-navy & deep-violet command-centre design system), Vanilla JavaScript ES Modules (`type="module"`)
- **Visualizations:** Zero-dependency interactive SVG chart engine (`charts.mjs`) with hover tooltips and print support
- **Persistence:** Browser `localStorage` (`storage.mjs`) with instant demo reset
- **Data:** JSON scenario dataset (`data/pickups.json`) and CSV network files (`data/*.csv`)
- **Runtime:** Python 3.10+ local static HTTP server (`http.server`) and Node.js (optional, for running `tests/verify_logic.mjs`)

---

## Project Structure

```text
├── index.html             # Enterprise SaaS application shell & sidebar navigation
├── desk.css               # Complete responsive design system & print stylesheet
├── desk.mjs               # Application controller, router, state lifecycle, backward exports
├── operations.mjs         # Core projection rules, delivery cancellation, dispatch limits
├── planner.mjs            # Smart Recovery Decision Engine (Plans A-E, scoring, explanations)
├── analytics.mjs          # KPI calculations, 4-factor Health Score, alerts, chart datasets
├── simulator.mjs          # Isolated What-If simulation engine & delta calculator
├── storage.mjs            # LocalStorage persistence, activity log, demo scenario presets
├── charts.mjs             # Zero-dependency interactive SVG charts & donut gauges
├── exports.mjs            # CSV report exporters (Plans, Dispatches, Inventory, Analytics, Audit)
├── ui.mjs                 # Reusable UI primitives, modals, toasts, timeline builder, SVG icons
├── views-command.mjs      # Overview, Disruption Monitor, Smart Recovery Planner, Analytics
├── views-operations.mjs   # Inventory, Suppliers, Shop Operations, Warehouse, Simulator, Audit, Settings
├── data/
│   ├── pickups.json       # Primary PS-03 Indore pickup scenario (preserved intact)
│   └── *.csv, scenario.json # Legacy Python multi-SKU warehouse dataset
├── tests/
│   └── verify_logic.mjs   # Automated Node unit & constraint verification suite
├── screenshots/           # Captured desktop & mobile verification screenshots
├── DEMO.md                # Step-by-step live hackathon demo guide
└── TEST-REPORT.md         # Recorded automated & browser verification results
```

---

## Installation & How to Run

No npm install, bundler, or build step is required.

1. **Prerequisites:** Python 3.10+ (or any static HTTP server) and a modern web browser (Chrome, Edge, Firefox).
2. **Start the local web server** from the project root directory:
   ```sh
   python -m http.server 8000 --bind 127.0.0.1
   ```
   *(If port `8000` is already busy on your machine, use another port such as `8090`.)*
3. **Open in browser:**  
   Visit [http://127.0.0.1:8000/](http://127.0.0.1:8000/)
4. **Run automated logic tests (optional, requires Node 18+):**
   ```sh
   node tests/verify_logic.mjs
   ```

---

## How to Use the Application

1. Start on **Executive Overview** (`0 / 6` pickups at risk under normal schedule).
2. Click **Record supplier cancellation** (or visit **Disruption Monitor**) to trigger the 7-day `Central Cable Supply` pause — **3 pickups** (`PU-216`, `PU-218`, `PU-219`) immediately turn at risk (`22u` total deficit).
3. Inspect shop-level impacts in **Shop Operations** (`Rau shop` and `Vijay Nagar shop`) and optionally pin a critical order (`★ Pin`).
4. Open **Smart Recovery Planner** to compare **Plans A–E**, examine the **Intelligent Decision Explanation**, inspect unresolved order risks, and click **Approve** or **Reject**.
5. Visit **Warehouse & Dispatch** to track generated instructions (`Mark In Transit` -> `Confirm Delivered`) or issue manual dispatches.
6. Use **What-If Simulator** to test reduced budgets or delayed backup supplier ETAs without altering live operations, and inspect **Impact Analytics** or export CSV reports.
7. Click **Reset Demo** in the top bar anytime to return to the original baseline dataset.

---

## Limitations

- **Deterministic Rule-Based Engine (Prototype):** The recovery engine uses exact deterministic subset search and constraint validation rather than a trained machine learning forecasting model. The scoring module (`scoreRecoveryCandidate`) is intentionally separated so ML demand or lead-time predictors can be integrated later.
- **Simulated Data Only:** Supplier quotes, reliability ratings, and purchase orders come from `data/pickups.json` rather than live ERP/vendor APIs.
- **Single-Browser Persistence:** Changes persist locally in `localStorage`; there is no multi-user backend database sync.
- **Single-SKU Pickup Desk Focus:** The interactive web desk models the single-SKU (`USB-C cable · 1 m`) Indore pickup scenario in `data/pickups.json`, while multi-SKU warehouse forecasts reside in `plan.py`.

---

## Future Improvements

- Connect `planner.mjs` scoring hooks to historical demand forecasting (`data/demand.csv`) and probabilistic supplier lead-time ML models.
- Expand the web UI to combine multi-SKU warehouse replenishment (`data/orders.csv`, `data/lane_quotes.csv`) with retail pickup queues.
- Add REST API / WebSocket backend synchronization for multi-planner concurrency and real ERP webhooks.
- Integrate automated SMS/WhatsApp customer notifications for unresolved pickup reschedules.
