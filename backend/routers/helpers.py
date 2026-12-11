from typing import Dict, List, Optional, Tuple
from sqlalchemy.orm import Session

from backend.models import (
    CustomerOrder,
    Delivery,
    Disruption,
    Inventory,
    Location,
    Organization,
    Product,
    PurchaseOrder,
    RecoveryAction,
    Supplier,
    SupplierPerformance,
    TransportationRoute,
)


def load_org_operational_context(db: Session, org_id: str) -> Dict:
    org = db.query(Organization).filter(Organization.id == org_id).first()
    locations = db.query(Location).filter(Location.org_id == org_id).all()
    loc_by_id = {l.id: l for l in locations}
    products = db.query(Product).filter(Product.org_id == org_id, Product.is_active == True).all()
    prod_by_id = {p.id: p for p in products}
    suppliers = db.query(Supplier).filter(Supplier.org_id == org_id).all()
    sup_by_id = {s.id: s for s in suppliers}
    inv_rows = db.query(Inventory).filter(Inventory.org_id == org_id).all()
    orders = db.query(CustomerOrder).filter(CustomerOrder.org_id == org_id).all()
    deliveries = db.query(Delivery).filter(Delivery.org_id == org_id).all()
    routes = db.query(TransportationRoute).filter(TransportationRoute.org_id == org_id).all()
    disruptions = db.query(Disruption).filter(Disruption.org_id == org_id).all()
    actions = db.query(RecoveryAction).filter(RecoveryAction.org_id == org_id).all()
    pos = db.query(PurchaseOrder).filter(PurchaseOrder.org_id == org_id).all()
    perf = db.query(SupplierPerformance).filter(SupplierPerformance.org_id == org_id).all()

    # Primary SKU stock per location (for PS-03 / primary product board)
    primary_prod = products[0] if products else None
    loc_dicts = []
    for l in locations:
        stock_qty = sum(
            max(0, r.current_qty - r.reserved_qty)
            for r in inv_rows
            if r.location_id == l.id and (primary_prod is None or r.product_id == primary_prod.id)
        )
        loc_dicts.append({
            "id": l.id,
            "code": l.code,
            "name": l.name,
            "kind": l.kind,
            "stock": stock_qty,
        })

    order_dicts = [
        {
            "id": o.id,
            "order_code": o.order_code,
            "customer_name": o.customer_name,
            "customer_contact": o.customer_contact,
            "location_id": o.location_id,
            "location_code": loc_by_id[o.location_id].code if o.location_id in loc_by_id else o.location_id,
            "product_id": o.product_id,
            "product_name": prod_by_id[o.product_id].name if o.product_id in prod_by_id else "Product",
            "units": o.units,
            "due_at": o.due_at,
            "priority": o.priority,
            "pinned": o.pinned,
            "status": o.status,
        }
        for o in orders
    ]

    delivery_dicts = [
        {
            "id": d.id,
            "reference_code": d.reference_code,
            "supplier_id": d.supplier_id,
            "supplier_name": sup_by_id[d.supplier_id].name if d.supplier_id in sup_by_id else "Supplier",
            "location_id": d.location_id,
            "location_code": loc_by_id[d.location_id].code if d.location_id in loc_by_id else d.location_id,
            "units": d.units,
            "dispatch_at": d.dispatch_at,
            "eta_at": d.eta_at,
            "status": d.status,
        }
        for d in deliveries
    ]

    route_dicts = [
        {
            "id": r.id,
            "quote_code": r.quote_code,
            "kind": r.kind,
            "source_name": r.source_name,
            "source_code": loc_by_id[r.source_location_id].code if r.source_location_id in loc_by_id else r.source_name,
            "destinations_csv": r.destinations_csv,
            "capacity_units": r.capacity_units,
            "eta_at": r.eta_at,
            "cost_per_unit": r.cost_per_unit,
            "transit_hours": r.transit_hours,
        }
        for r in routes
    ]

    dispatch_dicts = [
        {
            "id": a.id,
            "tx_code": a.tx_code,
            "quote_code": a.route_id,
            "source": a.source_name,
            "location_code": loc_by_id[a.destination_location_id].code if a.destination_location_id in loc_by_id else a.destination_location_id,
            "units": a.units,
            "cost": a.cost,
            "eta_at": a.eta_at,
            "status": a.status,
        }
        for a in actions
    ]

    active_dis = [d for d in disruptions if d.is_active]
    disruption_active = len(active_dis) > 0
    disrupted_sup_id = active_dis[0].supplier_id if active_dis else None

    return {
        "org": org,
        "locations": loc_dicts,
        "products": [
            {
                "id": p.id, "sku": p.sku, "name": p.name, "category_name": p.category_name,
                "description": p.description, "uom": p.uom, "purchase_price": p.purchase_price,
                "selling_price": p.selling_price, "supplier_id": p.supplier_id,
                "lead_time_days": p.lead_time_days, "min_stock": p.min_stock,
                "max_stock": p.max_stock, "safety_stock": p.safety_stock,
                "reorder_point": p.reorder_point, "storage_location": p.storage_location,
            }
            for p in products
        ],
        "suppliers": [
            {
                "id": s.id, "code": s.code, "name": s.name, "role_type": s.role_type,
                "lead_time_days": s.lead_time_days, "lead_time_std_days": s.lead_time_std_days,
                "capacity_units": s.capacity_units, "moq": s.moq, "unit_cost": s.unit_cost,
                "reliability_score": s.reliability_score,
                "status": "disrupted" if (disruption_active and s.id == disrupted_sup_id) else s.status,
            }
            for s in suppliers
        ],
        "supplier_performance": [
            {
                "id": sp.id, "supplier_id": sp.supplier_id, "period_label": sp.period_label,
                "on_time_pct": sp.on_time_pct, "avg_delay_hours": sp.avg_delay_hours,
                "cancellation_rate": sp.cancellation_rate, "quality_rejection_rate": sp.quality_rejection_rate,
                "price_variation_pct": sp.price_variation_pct, "fulfillment_rate": sp.fulfillment_rate,
                "delayed_label": sp.delayed_label,
            }
            for sp in perf
        ],
        "inventory": [
            {
                "id": i.id, "product_id": i.product_id, "location_id": i.location_id,
                "location_code": loc_by_id[i.location_id].code if i.location_id in loc_by_id else i.location_id,
                "location_name": loc_by_id[i.location_id].name if i.location_id in loc_by_id else i.location_id,
                "current_qty": i.current_qty, "reserved_qty": i.reserved_qty, "age_days": i.age_days,
            }
            for i in inv_rows
        ],
        "orders": order_dicts,
        "deliveries": delivery_dicts,
        "routes": route_dicts,
        "dispatches": dispatch_dicts,
        "disruptions": [
            {
                "id": d.id, "title": d.title, "supplier_id": d.supplier_id, "category": d.category,
                "source_type": d.source_type, "verification_status": d.verification_status,
                "location_name": d.location_name, "start_date": d.start_date,
                "duration_days": d.duration_days, "severity": d.severity, "is_active": d.is_active,
            }
            for d in disruptions
        ],
        "purchase_orders": pos,
        "disruption_active": disruption_active,
        "disrupted_supplier_id": disrupted_sup_id,
    }
