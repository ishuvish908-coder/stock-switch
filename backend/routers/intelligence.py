import csv
import hashlib
import io
import json
import uuid
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.auth import get_current_user, require_roles
from backend.database import get_db
from backend.engines.agents import answer_business_question, run_multi_agent_pipeline
from backend.engines.disruptions import build_external_disruption_feed
from backend.engines.forecasting import run_demand_forecast
from backend.engines.gemini_service import generate_gemini_insight, get_active_gemini_key, set_runtime_gemini_key
from backend.engines.inventory_intel import compute_inventory_intelligence
from backend.engines.monte_carlo import run_monte_carlo
from backend.engines.optimizer import generate_optimized_plans, simulate_pickup_board
from backend.engines.supplier_risk import evaluate_suppliers_risk
from backend.models import (
    Approval,
    AuditLog,
    Disruption,
    ForecastRun,
    Location,
    Organization,
    RecoveryAction,
    RecoveryPlan,
    SimulationScenario,
    SupplierRiskPrediction,
    User,
)
from backend.routers.helpers import load_org_operational_context

router = APIRouter(prefix="/api", tags=["Intelligence, Optimization & Simulation"])


class MonteCarloRequest(BaseModel):
    num_scenarios: int = 500
    seed: int = 42
    supplier_failure_prob: float = 0.65
    demand_cv: float = 0.15
    delay_prob: float = 0.30
    capacity_drop_prob: float = 0.20
    price_volatility: float = 0.12


class RecoveryDecisionRequest(BaseModel):
    plan_code: str
    reason: Optional[str] = None


class ChatRequest(BaseModel):
    question: str = ""
    file_name: Optional[str] = None
    file_text: Optional[str] = None
    file_b64: Optional[str] = None


class DisruptionCreateRequest(BaseModel):
    title: str
    category: str = "Supplier Shutdown"
    location_name: str = "Indore"
    duration_days: int = 7
    severity: str = "High"
    source_type: str = "manual"
    supplier_id: Optional[str] = None


class WhatIfRequest(BaseModel):
    name: str = "Custom What-If"
    budget: Optional[float] = None
    demand_scale: float = 1.0
    warehouse_stock_delta: int = 0
    backup_eta_shift_hours: int = 0
    backup_price_mult: float = 1.0
    route_capacity_scale: float = 1.0


class ForecastCsvRequest(BaseModel):
    product_code: str = "P01"
    horizon_days: int = 14
    csv_text: str


@router.get("/health")
def health_check():
    return {"status": "healthy", "service": "SupplyGuard AI V3", "timestamp": datetime.utcnow().isoformat()}


def _attach_forecast_insight(res: dict) -> dict:
    best_row = next((m for m in res["models_comparison"] if m["model"] == res["best_model"]), res["models_comparison"][0])
    fallback_txt = (
        f"ML Recommendation ({res['best_model']}): Predicted demand for {res['product_code']} "
        f"({res['warehouse_code']}) over the next {res['horizon_days']} days is {res['total_forecast_units']} units "
        f"(Test MAE {best_row['mae']}, RMSE {best_row['rmse']}). Maintain safety buffer of at least "
        f"{round(res['total_forecast_units'] * 0.18, 1)}u to cover peak-day variance."
    )
    prompt = (
        f"You are a supply chain demand planner. Summarize this real ML forecast in 2-3 concise sentences "
        f"with an actionable stocking recommendation. Do not invent numbers.\n"
        f"Product: {res['product_code']}, Warehouse: {res['warehouse_code']}, Horizon: {res['horizon_days']} days, "
        f"Best Model: {res['best_model']}, Total Predicted Units: {res['total_forecast_units']}, "
        f"Out-of-sample MAE: {best_row['mae']}, RMSE: {best_row['rmse']}."
    )
    res["ai_insight"] = generate_gemini_insight(prompt, fallback_txt)
    return res


@router.get("/forecasting")
def get_forecast(
    product_code: str = "P01",
    warehouse_code: Optional[str] = None,
    horizon_days: int = 14,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    res = run_demand_forecast(product_code=product_code, warehouse_code=warehouse_code, horizon_days=horizon_days)
    _attach_forecast_insight(res)
    db.add(ForecastRun(
        id=f"fc-{uuid.uuid4().hex[:10]}", org_id=user.org_id, product_id=product_code,
        horizon_days=horizon_days, best_model=res["best_model"],
        metrics_json=json.dumps(res["models_comparison"]), forecast_json=json.dumps(res["forecast"]),
        is_synthetic=res["is_synthetic"]
    ))
    db.commit()
    return res


@router.post("/forecasting/upload-csv")
def upload_forecast_csv(body: ForecastCsvRequest, user: User = Depends(get_current_user)):
    res = run_demand_forecast(
        product_code=body.product_code, horizon_days=body.horizon_days, csv_text=body.csv_text
    )
    return _attach_forecast_insight(res)


class GeminiKeyRequest(BaseModel):
    api_key: str


@router.get("/settings/gemini-status")
def gemini_status(user: User = Depends(get_current_user)):
    key = get_active_gemini_key()
    return {"configured": bool(key), "model": "gemini-3.5-flash-lite"}


@router.post("/settings/gemini-key")
def save_gemini_key(body: GeminiKeyRequest, user: User = Depends(get_current_user)):
    set_runtime_gemini_key(body.api_key)
    return {"configured": bool(get_active_gemini_key()), "model": "gemini-3.5-flash-lite"}


@router.get("/suppliers/risk")
def get_supplier_risk(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    res = evaluate_suppliers_risk(ctx["suppliers"], ctx["supplier_performance"])
    for sup in res["suppliers"]:
        db.add(SupplierRiskPrediction(
            id=f"srp-{uuid.uuid4().hex[:10]}", org_id=user.org_id, supplier_id=sup["supplier_id"],
            delay_probability=sup["delay_probability"], risk_score=sup["risk_score"],
            risk_category=sup["risk_category"], method=sup["method"],
            factors_json=json.dumps(sup["risk_factors"])
        ))
    db.commit()
    return res


@router.get("/digital-twin")
def get_digital_twin(
    selected_supplier_id: Optional[str] = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ctx = load_org_operational_context(db, user.org_id)
    target_sup = selected_supplier_id or ctx["disrupted_supplier_id"] or (ctx["suppliers"][0]["id"] if ctx["suppliers"] else None)
    board = simulate_pickup_board(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["dispatches"],
        True if selected_supplier_id else ctx["disruption_active"], target_sup
    )
    at_risk = [o for o in board if o["at_risk"]]
    affected_loc_codes = {o["location_code"] for o in at_risk}
    earliest_deadline = min((o["due_at"] for o in at_risk), default=None)

    nodes = []
    for idx, s in enumerate(ctx["suppliers"]):
        is_dis = (s["id"] == target_sup) and (ctx["disruption_active"] or bool(selected_supplier_id))
        nodes.append({
            "id": f"sup:{s['id']}", "label": s["name"], "type": "supplier",
            "status": "disrupted" if is_dis else s["status"],
            "meta": f"{s['role_type']} · cap {s['capacity_units']}u",
            "x": 80, "y": 90 + idx * 140,
        })
    for idx, l in enumerate(ctx["locations"]):
        is_wh = l["kind"] == "warehouse"
        is_aff = l["code"] in affected_loc_codes
        nodes.append({
            "id": f"loc:{l['code']}", "label": l["name"], "type": l["kind"],
            "status": "at_risk" if is_aff else "healthy",
            "meta": f"Stock: {l['stock']}u",
            "x": 360 if is_wh else 650, "y": 90 + idx * 115,
        })
    for idx, o in enumerate(board):
        nodes.append({
            "id": f"ord:{o['order_code']}", "label": f"{o['order_code']} ({o['units']}u)",
            "type": "order",
            "status": "at_risk" if o["at_risk"] else "covered",
            "meta": f"Due {o['due_at']} · Short {o['shortage']}u",
            "x": 920, "y": 50 + idx * 75,
        })

    edges = []
    for d in ctx["deliveries"]:
        is_paused = (d["supplier_id"] == target_sup) and (ctx["disruption_active"] or bool(selected_supplier_id))
        edges.append({
            "from": f"sup:{d['supplier_id']}", "to": f"loc:{d['location_code']}",
            "label": f"{d['reference_code']} ({d['units']}u)", "status": "disrupted" if is_paused else "active",
        })
    for r in ctx["routes"]:
        src_node = f"loc:{r['source_code']}" if r["kind"] == "warehouse transfer" else f"sup:{ctx['suppliers'][-1]['id']}"
        for dest in r["destinations_csv"].split(","):
            edges.append({
                "from": src_node, "to": f"loc:{dest}",
                "label": f"{r['quote_code']} (₹{r['cost_per_unit']}/u)", "status": "recovery",
            })
    for o in board:
        edges.append({
            "from": f"loc:{o['location_code']}", "to": f"ord:{o['order_code']}",
            "label": f"{o['units']}u", "status": "at_risk" if o["at_risk"] else "covered",
        })

    return {
        "selected_supplier_id": target_sup,
        "disruption_active": ctx["disruption_active"] or bool(selected_supplier_id),
        "affected_orders": [o["order_code"] for o in at_risk],
        "affected_shops": sorted(affected_loc_codes),
        "earliest_impacted_deadline": earliest_deadline,
        "nodes": nodes,
        "edges": edges,
    }


@router.post("/monte-carlo/run")
def execute_monte_carlo(body: MonteCarloRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    res = run_monte_carlo(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["routes"],
        ctx["org"].recovery_budget,
        num_scenarios=body.num_scenarios, seed=body.seed,
        supplier_failure_prob=body.supplier_failure_prob, demand_cv=body.demand_cv,
        delay_prob=body.delay_prob, capacity_drop_prob=body.capacity_drop_prob,
        price_volatility=body.price_volatility,
    )
    db.add(SimulationScenario(
        id=f"mc-{uuid.uuid4().hex[:10]}", org_id=user.org_id, name=f"MC-{body.num_scenarios}-seed{body.seed}",
        sim_type="monte_carlo", params_json=body.model_dump_json(), results_json=json.dumps(res), created_by=user.email
    ))
    db.commit()
    return res


@router.get("/recovery/plans")
def get_recovery_plans(
    budget_override: Optional[float] = None,
    backup_disabled: bool = False,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ctx = load_org_operational_context(db, user.org_id)
    budget = budget_override if budget_override is not None else ctx["org"].recovery_budget
    routes = [r for r in ctx["routes"] if not (backup_disabled and r["kind"] != "warehouse transfer")]
    return generate_optimized_plans(
        ctx["locations"], ctx["orders"], ctx["deliveries"], routes,
        budget, ctx["disruption_active"], ctx["disrupted_supplier_id"], ctx["dispatches"]
    )


@router.post("/recovery/approve")
def approve_recovery_plan(
    body: RecoveryDecisionRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    ctx = load_org_operational_context(db, user.org_id)
    opt = generate_optimized_plans(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["routes"],
        ctx["org"].recovery_budget, ctx["disruption_active"], ctx["disrupted_supplier_id"], ctx["dispatches"]
    )
    plan = next((p for p in opt["plans"] if p["code"] == body.plan_code), None)
    if not plan or not plan["feasible"] or not plan["dispatches"]:
        raise HTTPException(status_code=400, detail=f"Plan {body.plan_code} is not feasible or has no dispatches.")

    fp_raw = json.dumps(plan["dispatches"], sort_keys=True)
    fp = hashlib.sha256(fp_raw.encode("utf-8")).hexdigest()[:24]
    dup = db.query(Approval).filter(
        Approval.org_id == user.org_id, Approval.fingerprint == fp, Approval.decision == "Approved"
    ).first()
    if dup:
        raise HTTPException(status_code=400, detail="Duplicate approval blocked: identical recovery dispatches already approved.")

    plan_id = f"rp-{uuid.uuid4().hex[:8]}"
    db.add(RecoveryPlan(
        id=plan_id, org_id=user.org_id, plan_code=plan["code"], strategy_key=plan["strategy_key"],
        name=plan["name"], feasible=True, total_cost=plan["total_cost"],
        saved_count=plan["saved_count"], score=plan["score"], fingerprint=fp, status="Approved"
    ))
    db.flush()

    loc_by_code = {l.code: l.id for l in db.query(Location).filter(Location.org_id == user.org_id).all()}
    existing_cnt = len(ctx["dispatches"])
    created_tx = []
    for idx, d in enumerate(plan["dispatches"]):
        tx = f"TX-{existing_cnt + idx + 1:03d}"
        db.add(RecoveryAction(
            id=f"act-{uuid.uuid4().hex[:8]}", org_id=user.org_id, plan_id=plan_id,
            tx_code=tx, route_id=d["quote_code"], source_name=d["source"],
            destination_location_id=loc_by_code.get(d["location_code"], d["location_code"]),
            units=d["units"], cost=d["cost"], eta_at=d["eta_at"], status="Approved"
        ))
        created_tx.append(tx)

    db.add(Approval(
        id=f"apr-{uuid.uuid4().hex[:8]}", org_id=user.org_id, entity_type="recovery_plan",
        entity_id=plan_id, fingerprint=fp, decision="Approved",
        reason=body.reason or "Manager approved recovery plan", decided_by=user.email
    ))
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Approval", summary=f"Approved {plan['code']} ({plan['name']}) generating {', '.join(created_tx)}.",
        reference_id=plan_id
    ))
    db.commit()
    return {"status": "Approved", "plan_id": plan_id, "transactions": created_tx}


@router.post("/recovery/reject")
def reject_recovery_plan(
    body: RecoveryDecisionRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    db.add(Approval(
        id=f"rej-{uuid.uuid4().hex[:8]}", org_id=user.org_id, entity_type="recovery_plan",
        entity_id=body.plan_code, decision="Rejected",
        reason=body.reason or "Rejected by manager", decided_by=user.email
    ))
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Rejection", summary=f"Rejected {body.plan_code}: {body.reason or 'Manager decision'}.",
        reference_id=body.plan_code
    ))
    db.commit()
    return {"status": "Rejected", "plan_code": body.plan_code}


@router.get("/agents/run")
def run_agents(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    board = simulate_pickup_board(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["dispatches"],
        ctx["disruption_active"], ctx["disrupted_supplier_id"]
    )
    inv_intel = compute_inventory_intelligence(ctx["products"], ctx["inventory"])
    sup_risk = evaluate_suppliers_risk(ctx["suppliers"], ctx["supplier_performance"])
    fc = run_demand_forecast(product_code="P01", horizon_days=14)
    opt = generate_optimized_plans(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["routes"],
        ctx["org"].recovery_budget, ctx["disruption_active"], ctx["disrupted_supplier_id"], ctx["dispatches"]
    )
    return run_multi_agent_pipeline(
        ctx["org"].name, ctx["org"].currency_symbol, board, inv_intel, sup_risk, fc, opt, ctx["routes"]
    )


@router.post("/agents/chat")
def chat_with_agents(body: ChatRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    board = simulate_pickup_board(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["dispatches"],
        ctx["disruption_active"], ctx["disrupted_supplier_id"]
    )
    inv_intel = compute_inventory_intelligence(ctx["products"], ctx["inventory"])
    sup_risk = evaluate_suppliers_risk(ctx["suppliers"], ctx["supplier_performance"])
    opt = generate_optimized_plans(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["routes"],
        ctx["org"].recovery_budget, ctx["disruption_active"], ctx["disrupted_supplier_id"], ctx["dispatches"]
    )
    return answer_business_question(
        body.question,
        ctx["org"].currency_symbol,
        board,
        inv_intel,
        sup_risk,
        opt,
        dispatches=ctx["dispatches"],
        locations=ctx["locations"],
        routes=ctx["routes"],
        file_name=body.file_name,
        file_text=body.file_text,
        file_b64=body.file_b64,
    )


@router.get("/disruptions")
def list_disruptions(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    return build_external_disruption_feed(ctx["disruptions"], ctx["suppliers"], ctx["routes"])


@router.post("/disruptions")
def create_disruption(
    body: DisruptionCreateRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    did = f"dis-{uuid.uuid4().hex[:8]}"
    db.add(Disruption(
        id=did, org_id=user.org_id, title=body.title, supplier_id=body.supplier_id,
        category=body.category, source_type=body.source_type,
        verification_status="Verified" if body.source_type == "manual" else "Simulated",
        location_name=body.location_name, start_date="2027-03-25",
        duration_days=body.duration_days, severity=body.severity, is_active=True
    ))
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Disruption", summary=f"Recorded disruption: {body.title}.", reference_id=did
    ))
    db.commit()
    return {"id": did, "status": "created"}


@router.post("/disruptions/{disruption_id}/toggle")
def toggle_disruption(
    disruption_id: str,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    d = db.query(Disruption).filter(Disruption.id == disruption_id, Disruption.org_id == user.org_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Disruption not found")
    d.is_active = not d.is_active
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Disruption", summary=f"{'Activated' if d.is_active else 'Resolved'} disruption {d.title}.", reference_id=d.id
    ))
    db.commit()
    return {"id": d.id, "is_active": d.is_active}


@router.put("/disruptions/{disruption_id}")
def update_disruption(
    disruption_id: str,
    body: DisruptionCreateRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    d = db.query(Disruption).filter(Disruption.id == disruption_id, Disruption.org_id == user.org_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Disruption not found")
    d.title = body.title
    d.category = body.category
    d.location_name = body.location_name
    d.duration_days = body.duration_days
    d.severity = body.severity
    d.supplier_id = body.supplier_id
    db.commit()
    return {"id": d.id, "status": "updated"}


@router.delete("/disruptions/{disruption_id}")
def delete_disruption(
    disruption_id: str,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    d = db.query(Disruption).filter(Disruption.id == disruption_id, Disruption.org_id == user.org_id).first()
    if not d:
        raise HTTPException(status_code=404, detail="Disruption not found")
    db.delete(d)
    db.commit()
    return {"id": disruption_id, "status": "deleted"}


@router.post("/what-if/run")
def run_what_if(body: WhatIfRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    base_opt = generate_optimized_plans(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["routes"],
        ctx["org"].recovery_budget, ctx["disruption_active"], ctx["disrupted_supplier_id"], ctx["dispatches"]
    )
    sim_locs = [
        {**l, "stock": max(0, l["stock"] + body.warehouse_stock_delta) if l["kind"] == "warehouse" else l["stock"]}
        for l in ctx["locations"]
    ]
    sim_orders = [{**o, "units": max(1, int(round(o["units"] * body.demand_scale)))} for o in ctx["orders"]]
    sim_routes = [
        {
            **r,
            "capacity_units": max(1, int(round(r["capacity_units"] * body.route_capacity_scale))),
            "cost_per_unit": round(r["cost_per_unit"] * (body.backup_price_mult if r["kind"] != "warehouse transfer" else 1.0), 2),
        }
        for r in ctx["routes"]
    ]
    sim_budget = body.budget if body.budget is not None else ctx["org"].recovery_budget
    sim_opt = generate_optimized_plans(
        sim_locs, sim_orders, ctx["deliveries"], sim_routes,
        sim_budget, True, ctx["disrupted_supplier_id"], ctx["dispatches"]
    )
    return {
        "is_simulated": True,
        "name": body.name,
        "baseline_recommended": base_opt["recommended_code"],
        "simulated_recommended": sim_opt["recommended_code"],
        "baseline": base_opt,
        "simulated": sim_opt,
    }


@router.get("/reports/summary")
def get_reports_summary(period: str = "weekly", user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    inv_intel = compute_inventory_intelligence(ctx["products"], ctx["inventory"])
    board = simulate_pickup_board(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["dispatches"],
        ctx["disruption_active"], ctx["disrupted_supplier_id"]
    )
    at_risk = [o for o in board if o["at_risk"]]
    recovery_cost = sum(d["cost"] for d in ctx["dispatches"])
    ps03_item = next((i for i in inv_intel["items"] if i["sku"] == "SKU-USBC-1M"), None)
    ps03_val = ps03_item["stock_value"] if ps03_item else 0.0
    catalog_val = round(inv_intel["summary"]["total_inventory_value"] - ps03_val, 2)
    return {
        "period": period,
        "generated_at": datetime.utcnow().isoformat(),
        "organization": ctx["org"].name,
        "financials": {
            "inventory_value": inv_intel["summary"]["total_inventory_value"],
            "ps03_primary_sku_value": ps03_val,
            "multi_sku_catalog_value": catalog_val,
            "carrying_cost_annual": inv_intel["summary"]["total_carrying_cost_annual"],
            "recovery_expenditure": round(recovery_cost, 2),
            "revenue_at_risk": round(sum(o["units"] * 95.0 for o in at_risk), 2),
        },
        "service": {
            "total_orders": len(board),
            "covered_orders": len(board) - len(at_risk),
            "at_risk_orders": len(at_risk),
            "on_time_fulfillment_pct": round(((len(board) - len(at_risk)) / max(1, len(board))) * 100.0, 1),
        },
    }


@router.get("/reports/export-csv")
def export_report_csv(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    summary = get_reports_summary("weekly", user, db)
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["Metric", "Value"])
    for k, v in summary["financials"].items():
        w.writerow([k, v])
    for k, v in summary["service"].items():
        w.writerow([k, v])
    return Response(content=out.getvalue(), media_type="text/csv", headers={"Content-Disposition": "attachment; filename=supplyguard_report.csv"})


@router.get("/audit")
def list_audit(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    logs = db.query(AuditLog).filter(AuditLog.org_id == user.org_id).order_by(AuditLog.created_at.desc()).limit(100).all()
    return {
        "logs": [
            {"id": l.id, "actor": l.actor, "category": l.category, "summary": l.summary, "reference_id": l.reference_id, "created_at": l.created_at.isoformat()}
            for l in logs
        ]
    }
