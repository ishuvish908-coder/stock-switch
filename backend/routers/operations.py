import csv
import io
import uuid
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.auth import get_current_user, require_roles
from backend.database import get_db
from backend.engines.inventory_intel import compute_inventory_intelligence
from backend.engines.optimizer import simulate_pickup_board
from backend.engines.supplier_risk import evaluate_suppliers_risk
from backend.models import (
    AuditLog,
    CustomerNotification,
    CustomerOrder,
    Inventory,
    InventoryMovement,
    Location,
    Product,
    PurchaseOrder,
    PurchaseRequisition,
    Supplier,
    User,
)
from backend.routers.helpers import load_org_operational_context

router = APIRouter(prefix="/api", tags=["Operations & Catalog"])


class ProductCreate(BaseModel):
    sku: str
    name: str
    category_name: str = "General"
    description: str = ""
    uom: str = "unit"
    purchase_price: float = 20.0
    selling_price: float = 40.0
    supplier_id: Optional[str] = None
    lead_time_days: float = 2.0
    min_stock: int = 5
    max_stock: int = 100
    safety_stock: int = 8
    reorder_point: int = 15
    storage_location: str = "Indore warehouse"
    opening_qty: int = 0


class InventoryAdjustRequest(BaseModel):
    product_id: str
    location_id: str
    delta_qty: int
    movement_type: str = "adjustment"
    reason: str = "Manual adjustment"


class InventoryTransferRequest(BaseModel):
    product_id: str
    from_location_id: str
    to_location_id: str
    units: int
    reason: str = "Inter-location transfer"


class RequisitionCreate(BaseModel):
    product_id: str
    location_id: str
    requested_qty: int
    reason: str = "Replenishment below ROP"


class POCreate(BaseModel):
    supplier_id: str
    product_id: str
    destination_location_id: str
    ordered_qty: int
    unit_cost: float
    eta_at: str = "2027-03-27T10:00"


class POReceiveRequest(BaseModel):
    received_qty: int


class NotificationDraftRequest(BaseModel):
    order_id: str
    channel: str = "whatsapp"
    lang: str = "en"


@router.get("/dashboard")
def get_dashboard(
    product_id: Optional[str] = None,
    location_code: Optional[str] = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ctx = load_org_operational_context(db, user.org_id)
    org = ctx["org"]
    orders = ctx["orders"]
    if product_id:
        orders = [o for o in orders if o["product_id"] == product_id]
    if location_code:
        orders = [o for o in orders if o["location_code"] == location_code]

    board = simulate_pickup_board(
        ctx["locations"], orders, ctx["deliveries"], ctx["dispatches"],
        ctx["disruption_active"], ctx["disrupted_supplier_id"]
    )
    inv_intel = compute_inventory_intelligence(ctx["products"], ctx["inventory"])
    sup_risk = evaluate_suppliers_risk(ctx["suppliers"], ctx["supplier_performance"])

    at_risk_orders = [o for o in board if o["at_risk"]]
    covered_orders = len(board) - len(at_risk_orders)
    spent = sum(d["cost"] for d in ctx["dispatches"])
    rem_budget = max(0.0, org.recovery_budget - spent)

    prod_price = {p["id"]: p["selling_price"] for p in ctx["products"]}
    rev_at_risk = sum(o["units"] * prod_price.get(o["product_id"], 95.0) for o in at_risk_orders)
    disrupted_no_rec = simulate_pickup_board(
        ctx["locations"], orders, ctx["deliveries"], [],
        ctx["disruption_active"], ctx["disrupted_supplier_id"]
    )
    init_risk_rev = sum(o["units"] * prod_price.get(o["product_id"], 95.0) for o in disrupted_no_rec if o["at_risk"])
    avoidable_losses = max(0.0, init_risk_rev - rev_at_risk)

    avg_rel = round(sum(s["reliability_score"] for s in sup_risk["suppliers"]) / max(1, len(sup_risk["suppliers"])), 1)
    avg_lt = round(sum(s["lead_time_days"] for s in ctx["suppliers"]) / max(1, len(ctx["suppliers"])), 2)
    on_time_rate = round((covered_orders / max(1, len(board))) * 100.0, 1)

    logs = db.query(AuditLog).filter(AuditLog.org_id == user.org_id).order_by(AuditLog.created_at.desc()).limit(12).all()

    return {
        "organization": {
            "id": org.id, "name": org.name, "industry": org.industry,
            "scenario_key": org.scenario_key, "is_synthetic": org.is_synthetic,
            "currency_symbol": org.currency_symbol,
        },
        "kpis": {
            "total_inventory_value": inv_intel["summary"]["total_inventory_value"],
            "total_skus": inv_intel["summary"]["total_skus"],
            "active_suppliers": sum(1 for s in ctx["suppliers"] if s["status"] == "active"),
            "open_purchase_orders": sum(1 for po in ctx["purchase_orders"] if po.status not in ("Completed", "Cancelled", "Rejected")),
            "orders_at_risk": len(at_risk_orders),
            "predicted_stockouts": inv_intel["summary"]["stockout_risk_count"],
            "supplier_reliability_index": avg_rel,
            "avg_supplier_lead_time_days": avg_lt,
            "inventory_turnover": inv_intel["summary"]["avg_turnover"],
            "stockout_frequency_pct": round((len(at_risk_orders) / max(1, len(board))) * 100.0, 1),
            "recovery_expenditure": round(spent, 2),
            "on_time_fulfillment_rate": on_time_rate,
            "available_recovery_budget": round(rem_budget, 2),
            "total_recovery_budget": org.recovery_budget,
            "estimated_revenue_at_risk": round(rev_at_risk, 2),
            "estimated_avoidable_losses": round(avoidable_losses, 2),
        },
        "board": board,
        "disruption_active": ctx["disruption_active"],
        "alerts": [
            {"title": d["title"], "severity": d["severity"], "category": d["category"], "is_active": d["is_active"]}
            for d in ctx["disruptions"]
        ],
        "recent_activities": [
            {"id": l.id, "actor": l.actor, "category": l.category, "summary": l.summary, "created_at": l.created_at.isoformat()}
            for l in logs
        ],
    }


@router.get("/products")
def list_products(q: Optional[str] = None, category: Optional[str] = None, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    intel = compute_inventory_intelligence(ctx["products"], ctx["inventory"])
    items = intel["items"]
    if q:
        ql = q.lower()
        items = [i for i in items if ql in i["sku"].lower() or ql in i["name"].lower()]
    if category:
        items = [i for i in items if i["category"].lower() == category.lower()]
    return {"products": items, "summary": intel["summary"]}


@router.post("/products")
def create_product(
    body: ProductCreate,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    existing = db.query(Product).filter(Product.org_id == user.org_id, Product.sku == body.sku).first()
    if existing:
        raise HTTPException(status_code=400, detail=f"SKU '{body.sku}' already exists in this organization.")
    pid = f"{user.org_id}-{body.sku}-{uuid.uuid4().hex[:6]}"
    prod = Product(
        id=pid, org_id=user.org_id, sku=body.sku, name=body.name, category_name=body.category_name,
        description=body.description, uom=body.uom, purchase_price=body.purchase_price,
        selling_price=body.selling_price, supplier_id=body.supplier_id, lead_time_days=body.lead_time_days,
        min_stock=body.min_stock, max_stock=body.max_stock, safety_stock=body.safety_stock,
        reorder_point=body.reorder_point, storage_location=body.storage_location,
    )
    db.add(prod)
    wh = db.query(Location).filter(Location.org_id == user.org_id, Location.kind == "warehouse").first()
    if wh and body.opening_qty >= 0:
        db.add(Inventory(
            id=f"inv-{uuid.uuid4().hex[:10]}", org_id=user.org_id, product_id=pid,
            location_id=wh.id, current_qty=body.opening_qty, reserved_qty=0, age_days=1,
        ))
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Catalog", summary=f"Created product {body.sku} ({body.name}).", reference_id=pid,
    ))
    db.commit()
    return {"id": pid, "sku": body.sku, "status": "created"}


@router.delete("/products/{product_id}")
def delete_product(
    product_id: str,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    prod = db.query(Product).filter(Product.id == product_id, Product.org_id == user.org_id).first()
    if not prod:
        raise HTTPException(status_code=404, detail="Product not found")
    open_orders = db.query(CustomerOrder).filter(
        CustomerOrder.org_id == user.org_id, CustomerOrder.product_id == product_id, CustomerOrder.status == "Open"
    ).count()
    if open_orders > 0:
        raise HTTPException(status_code=400, detail="Safeguard blocked delete: product has open customer orders.")
    prod.is_active = False
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Catalog", summary=f"Deactivated product {prod.sku}.", reference_id=prod.id,
    ))
    db.commit()
    return {"status": "deactivated", "id": product_id}


class CsvImportRequest(BaseModel):
    csv_text: str


@router.post("/products/import-csv")
def import_products_csv(
    body: CsvImportRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    reader = csv.DictReader(io.StringIO(body.csv_text))
    imported = 0
    for row in reader:
        sku = (row.get("sku") or row.get("id") or "").strip()
        name = (row.get("name") or "").strip()
        if not sku or not name:
            continue
        if db.query(Product).filter(Product.org_id == user.org_id, Product.sku == sku).first():
            continue
        pid = f"{user.org_id}-{sku}-{uuid.uuid4().hex[:6]}"
        db.add(Product(
            id=pid, org_id=user.org_id, sku=sku, name=name,
            category_name=row.get("category", "Imported"), uom=row.get("uom", row.get("pack", "unit")),
            purchase_price=float(row.get("purchase_price", 25.0) or 25.0),
            selling_price=float(row.get("selling_price", 50.0) or 50.0),
        ))
        imported += 1
    db.commit()
    return {"imported_count": imported}


@router.get("/products/export-csv")
def export_products_csv(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["sku", "name", "category", "uom", "purchase_price", "selling_price", "safety_stock", "reorder_point"])
    for p in ctx["products"]:
        writer.writerow([p["sku"], p["name"], p["category_name"], p["uom"], p["purchase_price"], p["selling_price"], p["safety_stock"], p["reorder_point"]])
    return Response(content=out.getvalue(), media_type="text/csv", headers={"Content-Disposition": "attachment; filename=products_catalog.csv"})


@router.get("/inventory")
def get_inventory(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    intel = compute_inventory_intelligence(ctx["products"], ctx["inventory"])
    movements = db.query(InventoryMovement).filter(InventoryMovement.org_id == user.org_id).order_by(InventoryMovement.created_at.desc()).limit(30).all()
    return {
        "locations": ctx["locations"],
        "inventory": ctx["inventory"],
        "intelligence": intel,
        "movements": [
            {
                "id": m.id, "product_id": m.product_id, "location_id": m.location_id,
                "movement_type": m.movement_type, "delta_qty": m.delta_qty,
                "balance_after": m.balance_after, "reason": m.reason, "actor": m.actor,
                "created_at": m.created_at.isoformat(),
            }
            for m in movements
        ],
    }


@router.post("/inventory/adjust")
def adjust_inventory(
    body: InventoryAdjustRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Warehouse Staff", "Shop Staff")),
    db: Session = Depends(get_db),
):
    inv = db.query(Inventory).filter(
        Inventory.org_id == user.org_id,
        Inventory.product_id == body.product_id,
        Inventory.location_id == body.location_id,
    ).first()
    if not inv:
        if body.delta_qty < 0:
            raise HTTPException(status_code=400, detail="Negative inventory blocked: no stock record at location.")
        inv = Inventory(
            id=f"inv-{uuid.uuid4().hex[:10]}", org_id=user.org_id,
            product_id=body.product_id, location_id=body.location_id,
            current_qty=body.delta_qty, reserved_qty=0, age_days=0,
        )
        db.add(inv)
    else:
        new_qty = inv.current_qty + body.delta_qty
        if new_qty < 0 or (new_qty - inv.reserved_qty) < 0:
            raise HTTPException(
                status_code=400,
                detail=f"Negative inventory blocked: available stock is {inv.current_qty - inv.reserved_qty}u.",
            )
        inv.current_qty = new_qty
        inv.updated_at = datetime.utcnow()

    db.add(InventoryMovement(
        id=f"mov-{uuid.uuid4().hex[:10]}", org_id=user.org_id,
        product_id=body.product_id, location_id=body.location_id,
        movement_type=body.movement_type, delta_qty=body.delta_qty,
        balance_after=inv.current_qty, reason=body.reason, actor=user.email,
    ))
    db.commit()
    return {"status": "adjusted", "current_qty": inv.current_qty}


@router.post("/inventory/transfer")
def transfer_inventory(
    body: InventoryTransferRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Warehouse Staff")),
    db: Session = Depends(get_db),
):
    if body.units <= 0:
        raise HTTPException(status_code=400, detail="Transfer units must be positive.")
    src = db.query(Inventory).filter(
        Inventory.org_id == user.org_id, Inventory.product_id == body.product_id, Inventory.location_id == body.from_location_id
    ).first()
    if not src or (src.current_qty - src.reserved_qty) < body.units:
        avail = (src.current_qty - src.reserved_qty) if src else 0
        raise HTTPException(status_code=400, detail=f"Negative inventory blocked: source only has {avail}u available.")

    dst = db.query(Inventory).filter(
        Inventory.org_id == user.org_id, Inventory.product_id == body.product_id, Inventory.location_id == body.to_location_id
    ).first()
    if not dst:
        dst = Inventory(
            id=f"inv-{uuid.uuid4().hex[:10]}", org_id=user.org_id,
            product_id=body.product_id, location_id=body.to_location_id, current_qty=0, reserved_qty=0, age_days=0
        )
        db.add(dst)

    src.current_qty -= body.units
    dst.current_qty += body.units
    ref = f"TRF-{uuid.uuid4().hex[:6].upper()}"
    db.add(InventoryMovement(
        id=f"mov-{uuid.uuid4().hex[:10]}", org_id=user.org_id, product_id=body.product_id,
        location_id=body.from_location_id, movement_type="transfer", delta_qty=-body.units,
        balance_after=src.current_qty, reference_id=ref, reason=body.reason, actor=user.email
    ))
    db.add(InventoryMovement(
        id=f"mov-{uuid.uuid4().hex[:10]}", org_id=user.org_id, product_id=body.product_id,
        location_id=body.to_location_id, movement_type="transfer", delta_qty=body.units,
        balance_after=dst.current_qty, reference_id=ref, reason=body.reason, actor=user.email
    ))
    db.commit()
    return {"status": "transferred", "reference": ref}


@router.get("/procurement")
def get_procurement(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    intel = compute_inventory_intelligence(ctx["products"], ctx["inventory"])
    reqs = db.query(PurchaseRequisition).filter(PurchaseRequisition.org_id == user.org_id).order_by(PurchaseRequisition.created_at.desc()).all()
    pos = db.query(PurchaseOrder).filter(PurchaseOrder.org_id == user.org_id).order_by(PurchaseOrder.created_at.desc()).all()
    return {
        "reorder_recommendations": [i for i in intel["items"] if i["suggested_order_qty"] > 0],
        "requisitions": [
            {"id": r.id, "product_id": r.product_id, "location_id": r.location_id, "requested_qty": r.requested_qty, "reason": r.reason, "status": r.status}
            for r in reqs
        ],
        "purchase_orders": [
            {
                "id": p.id, "po_number": p.po_number, "supplier_id": p.supplier_id, "product_id": p.product_id,
                "destination_location_id": p.destination_location_id, "ordered_qty": p.ordered_qty,
                "received_qty": p.received_qty, "unit_cost": p.unit_cost, "total_cost": p.total_cost,
                "eta_at": p.eta_at, "status": p.status,
            }
            for p in pos
        ],
    }


@router.post("/procurement/requisitions")
def create_requisition(
    body: RequisitionCreate,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    rid = f"PR-{uuid.uuid4().hex[:6].upper()}"
    db.add(PurchaseRequisition(
        id=rid, org_id=user.org_id, product_id=body.product_id, location_id=body.location_id,
        requested_qty=body.requested_qty, reason=body.reason, status="Proposed", created_by=user.email
    ))
    db.commit()
    return {"id": rid, "status": "Proposed"}


@router.post("/procurement/purchase-orders")
def create_purchase_order(
    body: POCreate,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    sup = db.query(Supplier).filter(Supplier.id == body.supplier_id, Supplier.org_id == user.org_id).first()
    if not sup:
        raise HTTPException(status_code=404, detail="Supplier not found")
    if body.ordered_qty < sup.moq:
        raise HTTPException(status_code=400, detail=f"Ordered quantity {body.ordered_qty} is below supplier MOQ ({sup.moq}).")
    if body.ordered_qty > sup.capacity_units:
        raise HTTPException(status_code=400, detail=f"Ordered quantity {body.ordered_qty} exceeds supplier capacity ({sup.capacity_units}).")

    po_num = f"PO-{uuid.uuid4().hex[:5].upper()}"
    pid = f"po-{uuid.uuid4().hex[:8]}"
    db.add(PurchaseOrder(
        id=pid, org_id=user.org_id, po_number=po_num, supplier_id=body.supplier_id,
        product_id=body.product_id, destination_location_id=body.destination_location_id,
        ordered_qty=body.ordered_qty, received_qty=0, unit_cost=body.unit_cost,
        total_cost=round(body.ordered_qty * body.unit_cost, 2), eta_at=body.eta_at, status="Proposed"
    ))
    db.commit()
    return {"id": pid, "po_number": po_num, "status": "Proposed"}


@router.post("/procurement/purchase-orders/{po_id}/approve")
def approve_po(
    po_id: str,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.org_id == user.org_id).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase order not found")
    if po.status in ("Approved", "Completed", "Received"):
        raise HTTPException(status_code=400, detail=f"PO already {po.status}; duplicate approval blocked.")
    po.status = "Approved"
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Procurement", summary=f"Approved PO {po.po_number} ({po.ordered_qty}u).", reference_id=po.id
    ))
    db.commit()
    return {"id": po.id, "status": po.status}


@router.post("/procurement/purchase-orders/{po_id}/receive")
def receive_po_goods(
    po_id: str,
    body: POReceiveRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Warehouse Staff")),
    db: Session = Depends(get_db),
):
    po = db.query(PurchaseOrder).filter(PurchaseOrder.id == po_id, PurchaseOrder.org_id == user.org_id).first()
    if not po:
        raise HTTPException(status_code=404, detail="Purchase order not found")
    if po.status not in ("Approved", "Dispatched", "In Transit", "Partially Received"):
        raise HTTPException(status_code=400, detail=f"Cannot receive goods for PO in status '{po.status}'.")
    if body.received_qty <= 0 or po.received_qty + body.received_qty > po.ordered_qty:
        raise HTTPException(status_code=400, detail="Invalid receipt quantity (exceeds ordered quantity).")

    po.received_qty += body.received_qty
    po.status = "Received" if po.received_qty == po.ordered_qty else "Partially Received"

    inv = db.query(Inventory).filter(
        Inventory.org_id == user.org_id, Inventory.product_id == po.product_id, Inventory.location_id == po.destination_location_id
    ).first()
    if not inv:
        inv = Inventory(
            id=f"inv-{uuid.uuid4().hex[:10]}", org_id=user.org_id,
            product_id=po.product_id, location_id=po.destination_location_id, current_qty=0, reserved_qty=0, age_days=0
        )
        db.add(inv)
    inv.current_qty += body.received_qty
    db.add(InventoryMovement(
        id=f"mov-{uuid.uuid4().hex[:10]}", org_id=user.org_id, product_id=po.product_id,
        location_id=po.destination_location_id, movement_type="receipt", delta_qty=body.received_qty,
        balance_after=inv.current_qty, reference_id=po.po_number, reason="Goods receipt", actor=user.email
    ))
    db.commit()
    return {"id": po.id, "status": po.status, "received_qty": po.received_qty}


@router.get("/customers/impact")
def get_customer_impact(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    board = simulate_pickup_board(
        ctx["locations"], ctx["orders"], ctx["deliveries"], ctx["dispatches"],
        ctx["disruption_active"], ctx["disrupted_supplier_id"]
    )
    notifs = db.query(CustomerNotification).filter(CustomerNotification.org_id == user.org_id).order_by(CustomerNotification.created_at.desc()).all()
    at_risk = [o for o in board if o["at_risk"]]
    return {
        "at_risk_customers": [
            {
                "order_id": o["id"], "order_code": o["order_code"], "customer_name": o["customer_name"],
                "customer_contact": o["customer_contact"], "location_code": o["location_code"],
                "units": o["units"], "shortage": o["shortage"], "due_at": o["due_at"],
                "priority": o["priority"],
                "revised_pickup_estimate": o["due_at"][:10] + "T18:00",
                "reason": "Primary supplier dispatch paused; awaiting backup or warehouse transfer.",
            }
            for o in at_risk
        ],
        "notifications": [
            {
                "id": n.id, "order_id": n.order_id, "channel": n.channel,
                "draft_message": n.draft_message, "revised_pickup_at": n.revised_pickup_at,
                "reason": n.reason, "status": n.status, "approved_by": n.approved_by,
            }
            for n in notifs
        ],
    }


@router.post("/customers/notifications/draft")
def draft_customer_notification(
    body: NotificationDraftRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Shop Staff")),
    db: Session = Depends(get_db),
):
    order = db.query(CustomerOrder).filter(CustomerOrder.id == body.order_id, CustomerOrder.org_id == user.org_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    revised = order.due_at[:10] + "T18:00"
    if body.lang == "hi":
        msg = (
            f"नमस्ते {order.customer_name} जी, आपके ऑर्डर {order.order_code} ({order.units} यूनिट) के संबंध में: "
            f"सप्लायर डिलीवरी में अस्थायी देरी के कारण आपका नया पिकअप समय {revised} है। "
            f"यदि आप अन्य स्लॉट चाहते हैं तो कृपया उत्तर दें।"
        )
    else:
        msg = (
            f"Hello {order.customer_name}, regarding your order {order.order_code} ({order.units} units): "
            f"due to an upstream supplier transit pause, your revised pickup window is {revised}. "
            f"Reply if you prefer an alternate slot."
        )
    nid = f"NTF-{uuid.uuid4().hex[:6].upper()}"
    db.add(CustomerNotification(
        id=nid, org_id=user.org_id, order_id=order.id, channel=body.channel,
        draft_message=msg, revised_pickup_at=revised,
        reason="Upstream supplier disruption delay", status="Draft"
    ))
    db.commit()
    return {"id": nid, "status": "Draft", "draft_message": msg}


@router.post("/customers/notifications/{notif_id}/approve")
def approve_customer_notification(
    notif_id: str,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    n = db.query(CustomerNotification).filter(CustomerNotification.id == notif_id, CustomerNotification.org_id == user.org_id).first()
    if not n:
        raise HTTPException(status_code=404, detail="Notification not found")
    n.status = "Approved"
    n.approved_by = user.email
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Customer", summary=f"Approved {n.channel} notification {n.id} for manager dispatch.", reference_id=n.id
    ))
    db.commit()
    return {"id": n.id, "status": "Approved"}


# ==========================================================================
# Full CRUD Endpoints: Suppliers, Buyers/Orders, Products Update
# ==========================================================================
class SupplierCrudRequest(BaseModel):
    code: str
    name: str
    role_type: str = "primary"
    lead_time_days: float = 2.0
    capacity_units: int = 50
    moq: int = 1
    unit_cost: float = 35.0
    reliability_score: float = 0.92


class OrderCrudRequest(BaseModel):
    order_code: str
    customer_name: str
    customer_contact: str = ""
    location_code: str = "rau"
    product_id: Optional[str] = None
    units: int = 5
    due_at: str = "2027-03-27T14:00"
    priority: str = "Standard"


class ProductUpdateRequest(BaseModel):
    name: Optional[str] = None
    purchase_price: Optional[float] = None
    selling_price: Optional[float] = None
    reorder_point: Optional[int] = None
    safety_stock: Optional[int] = None


@router.get("/suppliers")
def list_suppliers_crud(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.query(Supplier).filter(Supplier.org_id == user.org_id).all()
    return {
        "suppliers": [
            {
                "id": s.id, "code": s.code, "name": s.name, "role_type": s.role_type,
                "lead_time_days": s.lead_time_days, "capacity_units": s.capacity_units,
                "moq": s.moq, "unit_cost": s.unit_cost, "reliability_score": s.reliability_score,
                "status": s.status,
            }
            for s in rows
        ]
    }


@router.post("/suppliers")
def create_supplier(
    body: SupplierCrudRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    if db.query(Supplier).filter(Supplier.org_id == user.org_id, Supplier.code == body.code).first():
        raise HTTPException(status_code=400, detail=f"Supplier code '{body.code}' already exists.")
    sid = f"{user.org_id}-{body.code.lower()}-{uuid.uuid4().hex[:5]}"
    db.add(Supplier(
        id=sid, org_id=user.org_id, code=body.code, name=body.name, role_type=body.role_type,
        lead_time_days=body.lead_time_days, capacity_units=body.capacity_units, moq=body.moq,
        unit_cost=body.unit_cost, reliability_score=body.reliability_score, status="active",
    ))
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Supplier", summary=f"Added supplier {body.name} ({body.code}).", reference_id=sid,
    ))
    db.commit()
    return {"id": sid, "status": "created"}


@router.put("/suppliers/{supplier_id}")
def update_supplier(
    supplier_id: str,
    body: SupplierCrudRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    sup = db.query(Supplier).filter(Supplier.id == supplier_id, Supplier.org_id == user.org_id).first()
    if not sup:
        raise HTTPException(status_code=404, detail="Supplier not found")
    sup.code = body.code
    sup.name = body.name
    sup.role_type = body.role_type
    sup.lead_time_days = body.lead_time_days
    sup.capacity_units = body.capacity_units
    sup.moq = body.moq
    sup.unit_cost = body.unit_cost
    sup.reliability_score = body.reliability_score
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Supplier", summary=f"Updated supplier {sup.name}.", reference_id=sup.id,
    ))
    db.commit()
    return {"id": sup.id, "status": "updated"}


@router.delete("/suppliers/{supplier_id}")
def delete_supplier(
    supplier_id: str,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    sup = db.query(Supplier).filter(Supplier.id == supplier_id, Supplier.org_id == user.org_id).first()
    if not sup:
        raise HTTPException(status_code=404, detail="Supplier not found")
    db.delete(sup)
    db.commit()
    return {"id": supplier_id, "status": "deleted"}


@router.get("/orders")
def list_orders_crud(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = load_org_operational_context(db, user.org_id)
    return {"orders": ctx["orders"], "locations": ctx["locations"], "products": ctx["products"]}


@router.post("/orders")
def create_order_crud(
    body: OrderCrudRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Shop Staff")),
    db: Session = Depends(get_db),
):
    if db.query(CustomerOrder).filter(CustomerOrder.org_id == user.org_id, CustomerOrder.order_code == body.order_code).first():
        raise HTTPException(status_code=400, detail=f"Order '{body.order_code}' already exists.")
    loc = db.query(Location).filter(Location.org_id == user.org_id, Location.code == body.location_code).first()
    if not loc:
        loc = db.query(Location).filter(Location.org_id == user.org_id, Location.kind == "shop").first()
    prod_id = body.product_id
    if not prod_id:
        p = db.query(Product).filter(Product.org_id == user.org_id, Product.is_active == True).first()
        prod_id = p.id if p else ""
    oid = f"{user.org_id}-{body.order_code}-{uuid.uuid4().hex[:4]}"
    db.add(CustomerOrder(
        id=oid, org_id=user.org_id, order_code=body.order_code, customer_name=body.customer_name,
        customer_contact=body.customer_contact, location_id=loc.id, product_id=prod_id,
        units=body.units, due_at=body.due_at, priority=body.priority, pinned=False, status="Open",
    ))
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}", org_id=user.org_id, actor=user.email,
        category="Order", summary=f"Created buyer order {body.order_code} ({body.customer_name}, {body.units}u).", reference_id=oid,
    ))
    db.commit()
    return {"id": oid, "status": "created"}


@router.put("/orders/{order_id}")
def update_order_crud(
    order_id: str,
    body: OrderCrudRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Shop Staff")),
    db: Session = Depends(get_db),
):
    ord_row = db.query(CustomerOrder).filter(CustomerOrder.id == order_id, CustomerOrder.org_id == user.org_id).first()
    if not ord_row:
        raise HTTPException(status_code=404, detail="Order not found")
    loc = db.query(Location).filter(Location.org_id == user.org_id, Location.code == body.location_code).first()
    if loc:
        ord_row.location_id = loc.id
    ord_row.customer_name = body.customer_name
    ord_row.customer_contact = body.customer_contact
    ord_row.units = body.units
    ord_row.due_at = body.due_at
    ord_row.priority = body.priority
    db.commit()
    return {"id": ord_row.id, "status": "updated"}


@router.delete("/orders/{order_id}")
def delete_order_crud(
    order_id: str,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    ord_row = db.query(CustomerOrder).filter(CustomerOrder.id == order_id, CustomerOrder.org_id == user.org_id).first()
    if not ord_row:
        raise HTTPException(status_code=404, detail="Order not found")
    db.delete(ord_row)
    db.commit()
    return {"id": order_id, "status": "deleted"}


@router.put("/products/{product_id}")
def update_product_crud(
    product_id: str,
    body: ProductUpdateRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager", "Procurement Manager")),
    db: Session = Depends(get_db),
):
    prod = db.query(Product).filter(Product.id == product_id, Product.org_id == user.org_id).first()
    if not prod:
        raise HTTPException(status_code=404, detail="Product not found")
    if body.name is not None:
        prod.name = body.name
    if body.purchase_price is not None:
        prod.purchase_price = body.purchase_price
    if body.selling_price is not None:
        prod.selling_price = body.selling_price
    if body.reorder_point is not None:
        prod.reorder_point = body.reorder_point
    if body.safety_stock is not None:
        prod.safety_stock = body.safety_stock
    db.commit()
    return {"id": prod.id, "status": "updated"}
