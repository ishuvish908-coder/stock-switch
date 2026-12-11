import math
from typing import Dict, List


def compute_inventory_intelligence(products: List[Dict], inventory_rows: List[Dict]) -> Dict:
    """
    Compute ABC-XYZ classification, EOQ, Safety Stock, Reorder Point, Days of Inventory Remaining,
    Turnover, Dead Stock, Excess Inventory, and Carrying Cost across multi-SKU inventory.
    """
    inv_by_prod: Dict[str, List[Dict]] = {}
    for row in inventory_rows:
        inv_by_prod.setdefault(row["product_id"], []).append(row)

    enriched = []
    for p in products:
        rows = inv_by_prod.get(p["id"], [])
        total_qty = sum(r["current_qty"] for r in rows)
        reserved_qty = sum(r["reserved_qty"] for r in rows)
        avail_qty = max(0, total_qty - reserved_qty)
        max_age = max((r.get("age_days", 0) for r in rows), default=0)

        # Estimate daily demand from reorder_point / lead_time or fallback
        lt = max(1.0, float(p.get("lead_time_days", 2.0)))
        daily_demand = max(1.5, round(float(p.get("reorder_point", 12)) / (lt * 2.0), 2))
        annual_demand = daily_demand * 365.0
        unit_cost = max(1.0, float(p.get("purchase_price", 20.0)))
        selling_price = max(unit_cost, float(p.get("selling_price", unit_cost * 1.4)))

        annual_value = annual_demand * unit_cost
        ordering_cost = 150.0  # ₹150 per PO
        holding_rate = 0.20
        holding_cost_per_unit = unit_cost * holding_rate

        eoq = max(1, round(math.sqrt((2.0 * annual_demand * ordering_cost) / max(0.1, holding_cost_per_unit))))
        demand_std = daily_demand * 0.28
        z = 1.65  # 95% service level
        safety_stock = max(int(p.get("safety_stock", 5)), round(z * demand_std * math.sqrt(lt)))
        reorder_point = round(daily_demand * lt + safety_stock)
        days_remaining = round(avail_qty / daily_demand, 1) if daily_demand > 0 else 999.0
        stock_value = round(total_qty * unit_cost, 2)
        carrying_cost_annual = round(stock_value * holding_rate, 2)
        turnover = round((annual_demand / max(1.0, total_qty)), 2)

        # XYZ based on demand variability proxy
        cv = demand_std / max(0.1, daily_demand)
        xyz = "X" if cv < 0.25 else ("Y" if cv < 0.50 else "Z")

        is_dead = max_age > 60 and avail_qty > 0
        is_excess = avail_qty > int(p.get("max_stock", 100))
        is_stockout_risk = avail_qty <= reorder_point

        recommendation = "Healthy"
        suggested_order_qty = 0
        if is_stockout_risk:
            recommendation = f"Reorder {eoq}u (Below ROP {reorder_point}u)"
            suggested_order_qty = eoq
        elif is_excess:
            recommendation = f"Excess Stock ({avail_qty}u > Max {p.get('max_stock', 100)}u)"
        elif is_dead:
            recommendation = f"Dead Stock Alert (Age {max_age}d)"

        enriched.append({
            "product_id": p["id"],
            "sku": p["sku"],
            "name": p["name"],
            "category": p.get("category_name", "General"),
            "current_qty": total_qty,
            "reserved_qty": reserved_qty,
            "available_qty": avail_qty,
            "unit_cost": unit_cost,
            "selling_price": selling_price,
            "margin_pct": round(((selling_price - unit_cost) / selling_price) * 100, 1),
            "stock_value": stock_value,
            "carrying_cost_annual": carrying_cost_annual,
            "daily_demand_est": daily_demand,
            "annual_value": round(annual_value, 2),
            "eoq": eoq,
            "safety_stock": safety_stock,
            "reorder_point": reorder_point,
            "days_remaining": days_remaining,
            "turnover": turnover,
            "xyz_class": xyz,
            "is_dead_stock": is_dead,
            "is_excess": is_excess,
            "is_stockout_risk": is_stockout_risk,
            "recommendation": recommendation,
            "suggested_order_qty": suggested_order_qty,
            "age_days": max_age,
        })

    # Compute ABC classification by descending annual consumption value
    sorted_items = sorted(enriched, key=lambda x: x["annual_value"], reverse=True)
    total_annual_val = sum(x["annual_value"] for x in sorted_items) or 1.0
    cum_val = 0.0
    for item in sorted_items:
        cum_val += item["annual_value"]
        pct = cum_val / total_annual_val
        abc = "A" if pct <= 0.80 else ("B" if pct <= 0.95 else "C")
        item["abc_class"] = abc
        item["abc_xyz"] = f"{abc}-{item['xyz_class']}"

    return {
        "summary": {
            "total_skus": len(enriched),
            "total_inventory_value": round(sum(x["stock_value"] for x in enriched), 2),
            "total_carrying_cost_annual": round(sum(x["carrying_cost_annual"] for x in enriched), 2),
            "stockout_risk_count": sum(1 for x in enriched if x["is_stockout_risk"]),
            "excess_count": sum(1 for x in enriched if x["is_excess"]),
            "dead_stock_count": sum(1 for x in enriched if x["is_dead_stock"]),
            "avg_turnover": round(sum(x["turnover"] for x in enriched) / max(1, len(enriched)), 2),
        },
        "items": enriched,
    }
