from typing import Dict, List, Optional
from ortools.linear_solver import pywraplp


def simulate_pickup_board(
    locations: List[Dict],
    orders: List[Dict],
    deliveries: List[Dict],
    dispatches: List[Dict],
    disruption_active: bool = False,
    disrupted_supplier_id: Optional[str] = None,
) -> List[Dict]:
    """
    Chronological inventory projection matching the exact PS-03 pickupBoard() semantics.
    Late-arriving deliveries/dispatches (eta > order.due) NEVER count toward earlier orders.
    """
    stock = {loc["code"]: int(loc["stock"]) for loc in locations}
    active_deliveries = [
        d for d in deliveries
        if not (disruption_active and d.get("status") == "scheduled" and (not disrupted_supplier_id or d.get("supplier_id") == disrupted_supplier_id))
    ]
    arrivals = sorted(
        [
            {"location": d["location_code"], "units": int(d["units"]), "eta": d["eta_at"]}
            for d in active_deliveries
        ] + [
            {"location": d["location_code"], "units": int(d["units"]), "eta": d["eta_at"]}
            for d in dispatches
        ],
        key=lambda x: x["eta"],
    )
    sorted_orders = sorted(orders, key=lambda o: (o["due_at"], o["order_code"]))

    board = []
    idx = 0
    for order in sorted_orders:
        while idx < len(arrivals) and arrivals[idx]["eta"] <= order["due_at"]:
            arr = arrivals[idx]
            idx += 1
            stock[arr["location"]] = stock.get(arr["location"], 0) + arr["units"]
        loc_code = order["location_code"]
        avail = stock.get(loc_code, 0)
        at_risk = avail < order["units"]
        if not at_risk:
            stock[loc_code] = avail - order["units"]
        board.append({
            **order,
            "at_risk": at_risk,
            "available": avail,
            "shortage": max(0, order["units"] - avail) if at_risk else 0,
            "remaining_after": avail if at_risk else avail - order["units"],
        })
    return board


def _solve_milp_strategy(
    mode: str,
    locations: List[Dict],
    orders: List[Dict],
    deliveries: List[Dict],
    quotes: List[Dict],
    budget: float,
    disruption_active: bool,
    disrupted_supplier_id: Optional[str],
    existing_dispatches: List[Dict],
) -> Dict:
    """
    Solve recovery allocation using Google OR-Tools CBC MILP solver.
    Decision variables:
      - save_order[o]: binary (1 if order o is fulfilled on time)
      - flow[q, l]: integer units dispatched on quote q to shop location l
    Hard constraints:
      - Budget ceiling (sum of flow * cost <= budget)
      - Warehouse stock limit (sum of outgoing flow from warehouse <= available warehouse stock)
      - Route capacity limit (sum of flow on quote q <= remaining quote capacity)
      - Chronological arrival ETA <= order deadline for each shop
      - Pinned / VIP priority weighting
    """
    board = simulate_pickup_board(
        locations, orders, deliveries, existing_dispatches, disruption_active, disrupted_supplier_id
    )
    at_risk = [o for o in board if o["at_risk"]]
    if not at_risk:
        return {
            "strategy_key": mode,
            "feasible": True,
            "solver": "OR-Tools CBC",
            "total_cost": 0.0,
            "saved_count": 0,
            "at_risk_total": 0,
            "warehouse_units": 0,
            "supplier_units": 0,
            "dispatches": [],
            "saved_orders": [],
            "unrecovered_orders": [],
            "infeasibility_reason": None,
        }

    solver = pywraplp.Solver.CreateSolver("CBC")
    if not solver:
        raise RuntimeError("OR-Tools CBC solver unavailable")

    shop_codes = sorted({o["location_code"] for o in board})
    loc_stock = {loc["code"]: int(loc["stock"]) for loc in locations}

    # Remaining capacities on quotes
    quote_caps = {}
    wh_avail = {}
    for loc in locations:
        if loc["kind"] == "warehouse":
            used_wh = sum(d["units"] for d in existing_dispatches if d.get("source") == loc["code"])
            wh_avail[loc["code"]] = max(0, loc["stock"] - used_wh)

    for q in quotes:
        used_q = sum(d["units"] for d in existing_dispatches if d.get("quote_code") == q["quote_code"])
        cap = max(0, int(q["capacity_units"]) - used_q)
        if q["kind"] == "warehouse transfer" and q.get("source_code") in wh_avail:
            cap = min(cap, wh_avail[q["source_code"]])
        quote_caps[q["quote_code"]] = cap

    # Variables
    flow = {}
    for q in quotes:
        dests = q["destinations_csv"].split(",")
        for lcode in shop_codes:
            if lcode in dests and quote_caps[q["quote_code"]] > 0:
                flow[(q["quote_code"], lcode)] = solver.IntVar(0, quote_caps[q["quote_code"]], f"f_{q['quote_code']}_{lcode}")

    save_var = {o["order_code"]: solver.BoolVar(f"save_{o['order_code']}") for o in sorted(board, key=lambda x: x["due_at"])}

    # Hard constraint 1: Budget ceiling
    spent_so_far = sum(d.get("cost", 0.0) for d in existing_dispatches)
    rem_budget = max(0.0, budget - spent_so_far)
    cost_expr = solver.Sum(
        flow[(q["quote_code"], lcode)] * q["cost_per_unit"]
        for q in quotes for lcode in shop_codes if (q["quote_code"], lcode) in flow
    )
    solver.Add(cost_expr <= rem_budget + 1e-6)

    # Hard constraint 2: Route capacity
    for q in quotes:
        q_vars = [flow[(q["quote_code"], lcode)] for lcode in shop_codes if (q["quote_code"], lcode) in flow]
        if q_vars:
            solver.Add(solver.Sum(q_vars) <= quote_caps[q["quote_code"]])

    # Hard constraint 3: Warehouse stock ceiling
    for wh_code, avail_u in wh_avail.items():
        wh_vars = [
            flow[(q["quote_code"], lcode)]
            for q in quotes if q["kind"] == "warehouse transfer" and q.get("source_code") == wh_code
            for lcode in shop_codes if (q["quote_code"], lcode) in flow
        ]
        if wh_vars:
            solver.Add(solver.Sum(wh_vars) <= avail_u)

    # Mode-specific hard constraints
    if mode == "supplier-only":
        for q in quotes:
            if q["kind"] == "warehouse transfer":
                for lcode in shop_codes:
                    if (q["quote_code"], lcode) in flow:
                        solver.Add(flow[(q["quote_code"], lcode)] == 0)

    # Hard constraint 4: Cumulative chronological fulfillment per shop
    # For each order at shop lcode with deadline T:
    # initial_shop_stock + active_deliveries(<=T) + existing_dispatches(<=T) + new_flow(eta<=T) >= sum(save[o] * units for orders at lcode <= T)
    active_deliveries = [
        d for d in deliveries
        if not (disruption_active and d.get("status") == "scheduled" and (not disrupted_supplier_id or d.get("supplier_id") == disrupted_supplier_id))
    ]
    for lcode in shop_codes:
        shop_orders = sorted([o for o in board if o["location_code"] == lcode], key=lambda x: (x["due_at"], x["order_code"]))
        base_open = loc_stock.get(lcode, 0)
        for idx_o, ord_item in enumerate(shop_orders):
            T = ord_item["due_at"]
            deliv_by_T = sum(d["units"] for d in active_deliveries if d["location_code"] == lcode and d["eta_at"] <= T)
            disp_by_T = sum(d["units"] for d in existing_dispatches if d["location_code"] == lcode and d["eta_at"] <= T)
            new_flow_by_T = solver.Sum(
                flow[(q["quote_code"], lcode)]
                for q in quotes
                if (q["quote_code"], lcode) in flow and q["eta_at"] <= T
            )
            demand_by_T = solver.Sum(
                save_var[shop_orders[k]["order_code"]] * shop_orders[k]["units"]
                for k in range(idx_o + 1)
            )
            solver.Add(base_open + deliv_by_T + disp_by_T + new_flow_by_T >= demand_by_T)

        # Baseline covered orders must stay covered unless impossible
        for ord_item in shop_orders:
            if not ord_item["at_risk"]:
                solver.Add(save_var[ord_item["order_code"]] == 1)

    # At least 1 at-risk order must be saved for a feasible recovery plan
    at_risk_sum = solver.Sum(save_var[o["order_code"]] for o in at_risk)
    solver.Add(at_risk_sum >= 1)

    # Objective function per strategy
    wh_flow_sum = solver.Sum(
        flow[(q["quote_code"], lcode)]
        for q in quotes if q["kind"] == "warehouse transfer"
        for lcode in shop_codes if (q["quote_code"], lcode) in flow
    )
    sup_flow_sum = solver.Sum(
        flow[(q["quote_code"], lcode)]
        for q in quotes if q["kind"] != "warehouse transfer"
        for lcode in shop_codes if (q["quote_code"], lcode) in flow
    )
    pinned_bonus = solver.Sum(
        save_var[o["order_code"]] * (500.0 if o.get("pinned") or o.get("priority") == "VIP" else 0.0)
        for o in at_risk
    )

    if mode == "lowest-cost":
        solver.Minimize(cost_expr * 100.0 - at_risk_sum * 10.0)
    elif mode == "max-pickups":
        solver.Maximize(at_risk_sum * 10000.0 + pinned_bonus - cost_expr * 0.1)
    elif mode == "fastest-recovery":
        # Prefer earliest ETA quotes + max saved
        eta_penalty = solver.Sum(
            flow[(q["quote_code"], lcode)] * (1.0 if q["kind"] == "warehouse transfer" else 2.5)
            for q in quotes for lcode in shop_codes if (q["quote_code"], lcode) in flow
        )
        solver.Maximize(at_risk_sum * 10000.0 - eta_penalty * 50.0 - cost_expr * 0.1)
    elif mode == "warehouse-first":
        solver.Maximize(at_risk_sum * 10000.0 + wh_flow_sum * 100.0 - cost_expr * 0.1)
    elif mode == "supplier-only":
        solver.Maximize(at_risk_sum * 10000.0 + sup_flow_sum * 50.0 - cost_expr * 0.1)
    elif mode == "min-impact":
        solver.Maximize(at_risk_sum * 10000.0 + pinned_bonus - cost_expr * 0.5)
    else:  # balanced
        solver.Maximize(at_risk_sum * 10000.0 + pinned_bonus - cost_expr * 2.0 + wh_flow_sum * 5.0)

    status = solver.Solve()
    if status not in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE):
        reason = "No feasible allocation satisfies budget, capacity, and deadline ETA constraints."
        if rem_budget <= 0:
            reason = "Remaining recovery budget is ₹0."
        elif all(q["eta_at"] > max(o["due_at"] for o in at_risk) for q in quotes):
            reason = "All recovery route ETAs arrive after customer pickup deadlines."
        return {
            "strategy_key": mode,
            "feasible": False,
            "solver": "OR-Tools CBC",
            "total_cost": 0.0,
            "saved_count": 0,
            "at_risk_total": len(at_risk),
            "warehouse_units": 0,
            "supplier_units": 0,
            "dispatches": [],
            "saved_orders": [],
            "unrecovered_orders": [o["order_code"] for o in at_risk],
            "infeasibility_reason": reason,
        }

    chosen_dispatches = []
    wh_units = 0
    sup_units = 0
    total_cost = 0.0
    for q in quotes:
        for lcode in shop_codes:
            var = flow.get((q["quote_code"], lcode))
            if var is not None:
                val = int(round(var.solution_value()))
                if val > 0:
                    c = round(val * q["cost_per_unit"], 2)
                    total_cost += c
                    if q["kind"] == "warehouse transfer":
                        wh_units += val
                    else:
                        sup_units += val
                    chosen_dispatches.append({
                        "quote_code": q["quote_code"],
                        "kind": q["kind"],
                        "source": q["source_name"],
                        "location_code": lcode,
                        "units": val,
                        "cost": c,
                        "eta_at": q["eta_at"],
                    })

    saved_orders = [o["order_code"] for o in at_risk if round(save_var[o["order_code"]].solution_value()) == 1]
    unrecovered = [o["order_code"] for o in at_risk if o["order_code"] not in saved_orders]

    return {
        "strategy_key": mode,
        "feasible": True,
        "solver": "OR-Tools CBC",
        "total_cost": round(total_cost, 2),
        "saved_count": len(saved_orders),
        "at_risk_total": len(at_risk),
        "warehouse_units": wh_units,
        "supplier_units": sup_units,
        "dispatches": chosen_dispatches,
        "saved_orders": saved_orders,
        "unrecovered_orders": unrecovered,
        "infeasibility_reason": None,
    }


STRATEGY_METADATA = [
    ("lowest-cost", "PLAN A", "Lowest Cost"),
    ("max-pickups", "PLAN B", "Maximum Orders Saved"),
    ("balanced", "PLAN C", "Balanced Recovery"),
    ("warehouse-first", "PLAN D", "Warehouse-First Recovery"),
    ("supplier-only", "PLAN E", "Alternative Supplier Recovery"),
    ("fastest-recovery", "PLAN F", "Fastest Recovery"),
    ("min-impact", "PLAN G", "Minimum Disruption Impact"),
]


def generate_optimized_plans(
    locations: List[Dict],
    orders: List[Dict],
    deliveries: List[Dict],
    quotes: List[Dict],
    budget: float,
    disruption_active: bool = True,
    disrupted_supplier_id: Optional[str] = None,
    existing_dispatches: Optional[List[Dict]] = None,
) -> Dict:
    existing_dispatches = existing_dispatches or []
    plans = []
    for mode, code, name in STRATEGY_METADATA:
        res = _solve_milp_strategy(
            mode, locations, orders, deliveries, quotes, budget,
            disruption_active, disrupted_supplier_id, existing_dispatches
        )
        # Intelligence score (0-100)
        if res["feasible"] and res["at_risk_total"] > 0:
            cov_ratio = res["saved_count"] / res["at_risk_total"]
            budget_eff = max(0.0, 1.0 - (res["total_cost"] / max(1.0, budget)))
            score = round(cov_ratio * 65.0 + budget_eff * 25.0 + (10.0 if res["warehouse_units"] > 0 else 4.0), 1)
        elif not res["at_risk_total"]:
            score = 100.0
        else:
            score = 0.0
        plans.append({
            "code": code,
            "name": name,
            "score": score,
            **res,
        })

    feasible_plans = [p for p in plans if p["feasible"]]
    recommended = max(feasible_plans, key=lambda p: (p["score"], p["saved_count"], -p["total_cost"])) if feasible_plans else plans[0]

    # Pareto frontier (cost vs saved_count)
    pareto = sorted(
        [{"code": p["code"], "name": p["name"], "cost": p["total_cost"], "saved_count": p["saved_count"], "score": p["score"]}
         for p in feasible_plans],
        key=lambda x: (x["cost"], -x["saved_count"]),
    )

    return {
        "solver": "Google OR-Tools CBC MILP",
        "budget": budget,
        "recommended_code": recommended["code"],
        "plans": plans,
        "pareto_frontier": pareto,
    }
