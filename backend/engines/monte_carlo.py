from typing import Dict, List, Optional
import numpy as np

from backend.engines.optimizer import simulate_pickup_board


def run_monte_carlo(
    locations: List[Dict],
    orders: List[Dict],
    deliveries: List[Dict],
    quotes: List[Dict],
    budget: float,
    num_scenarios: int = 500,
    seed: int = 42,
    supplier_failure_prob: float = 0.65,
    demand_cv: float = 0.15,
    delay_prob: float = 0.30,
    capacity_drop_prob: float = 0.20,
    price_volatility: float = 0.12,
) -> Dict:
    """
    Reproducible Monte Carlo Disruption Simulation using numpy.random.default_rng(seed).
    Isolated from live operational ledger.
    """
    n_sims = max(100, min(5000, int(num_scenarios)))
    rng = np.random.default_rng(int(seed))

    recovery_costs = []
    late_orders_list = []
    service_levels = []
    stockout_flags = []
    all_saved_flags = []

    total_orders = max(1, len(orders))
    wh_stock = sum(int(l["stock"]) for l in locations if l["kind"] == "warehouse")
    backup_cap = sum(int(q["capacity_units"]) for q in quotes if q["kind"] != "warehouse transfer")
    wh_cost = min((q["cost_per_unit"] for q in quotes if q["kind"] == "warehouse transfer"), default=20.0)
    bk_cost = min((q["cost_per_unit"] for q in quotes if q["kind"] != "warehouse transfer"), default=40.0)

    for _ in range(n_sims):
        sup_failed = bool(rng.random() < supplier_failure_prob)
        route_delayed = bool(rng.random() < delay_prob)
        cap_reduced = bool(rng.random() < capacity_drop_prob)

        # Perturb order demand
        sim_orders = []
        for o in orders:
            scale = max(0.5, rng.normal(1.0, demand_cv))
            sim_orders.append({**o, "units": max(1, int(round(o["units"] * scale)))})

        # Perturb deliveries if delayed
        sim_deliveries = []
        for d in deliveries:
            if route_delayed and rng.random() < 0.5:
                # Shift ETA by +1 day
                eta = d["eta_at"].replace("2027-03-25", "2027-03-26").replace("2027-03-26", "2027-03-27")
                sim_deliveries.append({**d, "eta_at": eta})
            else:
                sim_deliveries.append(d)

        board = simulate_pickup_board(
            locations, sim_orders, sim_deliveries, [],
            disruption_active=sup_failed, disrupted_supplier_id=None
        )
        shortage_u = sum(o["shortage"] for o in board if o["at_risk"])
        at_risk_cnt = sum(1 for o in board if o["at_risk"])

        if shortage_u == 0:
            recovery_costs.append(0.0)
            late_orders_list.append(0)
            service_levels.append(100.0)
            stockout_flags.append(0)
            all_saved_flags.append(1)
            continue

        stockout_flags.append(1)
        eff_wh = int(wh_stock * (0.7 if cap_reduced else 1.0))
        eff_bk = int(backup_cap * (0.65 if cap_reduced else 1.0))
        price_mult = max(0.85, rng.normal(1.0, price_volatility))

        use_wh = min(shortage_u, eff_wh)
        rem_need = shortage_u - use_wh
        use_bk = min(rem_need, eff_bk)
        raw_cost = use_wh * wh_cost + use_bk * bk_cost * price_mult

        # Budget cap check
        if raw_cost > budget:
            affordable_bk = max(0, int((budget - use_wh * wh_cost) / max(1.0, bk_cost * price_mult)))
            use_bk = min(use_bk, affordable_bk)
            raw_cost = use_wh * wh_cost + use_bk * bk_cost * price_mult

        covered_shortage = use_wh + use_bk
        unrecovered_u = max(0, shortage_u - covered_shortage)
        # Approximate late orders from unrecovered units
        late_cnt = 0 if unrecovered_u == 0 else min(at_risk_cnt, max(1, int(np.ceil(unrecovered_u / 6.0))))
        if route_delayed and at_risk_cnt > 0 and rng.random() < 0.25:
            late_cnt = max(late_cnt, 1)

        svc = ((total_orders - late_cnt) / total_orders) * 100.0
        recovery_costs.append(round(raw_cost, 2))
        late_orders_list.append(late_cnt)
        service_levels.append(round(svc, 2))
        all_saved_flags.append(1 if late_cnt == 0 else 0)

    costs_arr = np.array(recovery_costs)
    late_arr = np.array(late_orders_list)
    svc_arr = np.array(service_levels)

    # Histogram buckets for cost distribution
    hist_counts, hist_edges = np.histogram(costs_arr, bins=8)
    cost_histogram = [
        {
            "range": f"₹{int(hist_edges[i])}-₹{int(hist_edges[i+1])}",
            "count": int(hist_counts[i]),
        }
        for i in range(len(hist_counts))
    ]

    return {
        "is_simulated": True,
        "num_scenarios": n_sims,
        "seed": int(seed),
        "assumptions": {
            "supplier_failure_prob": supplier_failure_prob,
            "demand_cv": demand_cv,
            "delay_prob": delay_prob,
            "capacity_drop_prob": capacity_drop_prob,
            "price_volatility": price_volatility,
            "budget": budget,
        },
        "metrics": {
            "stockout_probability_pct": round(float(np.mean(stockout_flags) * 100.0), 1),
            "prob_save_all_commitments_pct": round(float(np.mean(all_saved_flags) * 100.0), 1),
            "expected_recovery_cost": round(float(np.mean(costs_arr)), 2),
            "expected_late_orders": round(float(np.mean(late_arr)), 2),
            "expected_service_level_pct": round(float(np.mean(svc_arr)), 1),
            "best_case_cost": round(float(np.min(costs_arr)), 2),
            "median_cost": round(float(np.median(costs_arr)), 2),
            "worst_case_cost": round(float(np.max(costs_arr)), 2),
            "ci_90_cost": [round(float(np.percentile(costs_arr, 5)), 2), round(float(np.percentile(costs_arr, 95)), 2)],
            "ci_95_cost": [round(float(np.percentile(costs_arr, 2.5)), 2), round(float(np.percentile(costs_arr, 97.5)), 2)],
            "ci_90_service_level": [round(float(np.percentile(svc_arr, 5)), 1), round(float(np.percentile(svc_arr, 95)), 1)],
        },
        "cost_histogram": cost_histogram,
    }
