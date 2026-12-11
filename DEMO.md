# Save the Orders — Live Hackathon Demo Guide

**Recommended Presentation Flow (~4 Minutes · 3-Member Beginner Team)**

Use this script to demonstrate **Save the Orders** confidently to judges, covering the entire PS-03 workflow from disruption detection to human-approved warehouse execution.

---

## Preparation Before Going On Stage

1. Start the local server in the repository directory:
   ```sh
   python -m http.server 8000 --bind 127.0.0.1
   ```
2. Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/) in Chrome or Edge.
3. Click **Reset Demo** in the top-right header (if prior test state exists) so the screen starts clean at **All 6 Pickups Covered** and **₹1,200 / ₹1,200** budget.

---

## Speaker 1 — Problem & Disruption Detection (~60 seconds)

1. **Show Executive Overview:**
   - Point out all **6 customer pickups** (`PU-214` to `PU-219`) across **Rau shop** and **Vijay Nagar shop** are currently covered (`Health Score: 92–100`, `0 At-Risk`).
2. **Trigger the Disruption:**
   - Click **Record supplier cancellation** (top-right of Executive Overview or inside **Disruption Monitor**).
   - Highlight the instant impact:
     - `PO-461` (24u to Rau) and `PO-462` (12u to Vijay Nagar) are paused during the 7-day shutdown of **Central Cable Supply**.
     - **3 of 6 pickups** turn at risk (`PU-216`, `PU-218`, `PU-219`), totaling **22 shortage units**, and Health Score drops to **44 (Critical)**.
3. **Show Shop Operations:**
   - Click **Shop Operations** in the sidebar.
   - Show Rau shop's first shortage at **26 Mar 12:00 (`PU-216`, short 6u)** and switch to Vijay Nagar shop to show **`PU-219` (short 8u)**.
   - Optionally click **☆ Pin** on an order to show how planners protect VIP / "Cannot Slip" commitments.

---

## Speaker 2 — Smart Recovery Planner & Human Approval (~90 seconds)

1. **Open Smart Recovery Planner:**
   - Point to the **Recommended Strategy Hero (`PLAN C — Balanced Recovery`, Score 84/100)**.
2. **Walk Through the 5 Strategies & Trade-Offs:**
   - **Plan A (Lowest Cost — ₹120):** Saves only `PU-216` (`1/3`) using 6 internal warehouse units; preserves 90% of budget (`₹1,080` left) but leaves `PU-218` and `PU-219` at risk.
   - **Plan B (Maximum Pickups Saved — ₹720):** Rescues all `3/3` pickups (`6/6` covered) using 12 warehouse + 12 backup units.
   - **Plan C (Balanced Recovery — ₹720):** Achieves peak Intelligence Score (`84/100`), saving all 3 pickups while keeping ₹480 budget cushion.
   - **Plan D (Warehouse-First — ₹720):** Exhausts all 12 Indore warehouse units (`₹240`) before ordering 12 backup units (`₹480`).
   - **Plan E (Alternative Supplier — ₹960):** Sources all 24 units from Palasia Electrical Wholesale, keeping all 12 warehouse units untouched in reserve.
3. **Demonstrate Human-in-the-Loop Governance:**
   - Click **Reject** on **Plan E**, select a reason (e.g., *"Budget preservation required"*), and confirm — point out that **inventory and budget stay untouched** (`₹1,200` still remaining) and the rejection is audited.
   - Click **Approve Recommended Plan** on **Plan C**, review the executable dispatch lines in the confirmation modal (`TX-001` 12u `depot -> rau`, `TX-002` 4u `Palasia -> rau`, `TX-003` 8u `Palasia -> vijay`), and click **Confirm & Execute Plan**.
   - Show that the top badge immediately switches to **Disruption Mitigated (6/6)** and remaining budget updates to **₹480 / ₹1,200**.

---

## Speaker 3 — Dispatch Execution, What-If Simulation & Analytics (~90 seconds)

1. **Warehouse & Dispatch Centre:**
   - Open **Warehouse & Dispatch**, verify `Indore warehouse` shows `12u dispatched / 0u available`, and click **Mark In Transit** on `TX-001` to show operational fulfillment handoff.
2. **What-If Simulator (Handling Tight Budgets & Late Vans):**
   - Open **What-If Simulator**.
   - Lower **Recovery Budget** slider to **₹500**: point out the amber alert showing **Balanced Recovery** automatically adapts from `₹720 (3/3 saved)` to **`₹320 (2/3 saved)`** without touching the live system!
   - Shift **Backup Supplier ETA** by **+6 hours** (`26 Mar 16:00`): explain how our engine strictly blocks late-arriving stock from counting toward Rau's `12:00` deadline (`PU-216`).
3. **Impact Analytics & Export:**
   - Open **Impact Analytics** to show the 6 interactive SVG charts and click **Export Impact Analytics (CSV)** or **Print Executive Report**.
   - Mention **Activity History** records every cancellation, rejection, approval, and dispatch automatically across browser reloads.
4. **Wrap Up:** Click **Reset Demo** to show how easily the team can restart for Q&A scenarios.
