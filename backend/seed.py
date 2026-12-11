import csv
import json
from datetime import datetime
from sqlalchemy.orm import Session

from backend.auth import hash_password
from backend.config import DATA_DIR
from backend.database import Base, engine
from backend.models import (
    AuditLog,
    CustomerOrder,
    Delivery,
    Disruption,
    Inventory,
    InventoryMovement,
    Location,
    Organization,
    Product,
    ProductCategory,
    PurchaseOrder,
    PurchaseRequisition,
    Role,
    Shop,
    Supplier,
    SupplierPerformance,
    TransportationRoute,
    User,
    Warehouse,
)


ROLES_SEED = [
    ("role-admin", "Administrator", "all"),
    ("role-ops", "Operations Manager", "read,write,approve,dispatch,simulate"),
    ("role-proc", "Procurement Manager", "read,write,approve_po,procurement"),
    ("role-wh", "Warehouse Staff", "read,dispatch,receive,adjust_stock"),
    ("role-shop", "Shop Staff", "read,reserve,pin_order"),
    ("role-analyst", "Read-only Analyst", "read,export"),
]


def _seed_roles(db: Session):
    for rid, name, perms in ROLES_SEED:
        if not db.query(Role).filter(Role.id == rid).first():
            db.add(Role(id=rid, name=name, permissions=perms))
    db.flush()


def _seed_electrical_org(db: Session):
    org_id = "org-electrical"
    if db.query(Organization).filter(Organization.id == org_id).first():
        return

    with open(DATA_DIR / "pickups.json", "r", encoding="utf-8") as f:
        pickups = json.load(f)

    db.add(
        Organization(
            id=org_id,
            name="Indore Retail Network (PS-03 Official)",
            industry="Electrical Retailer",
            scenario_key="electrical",
            is_synthetic=False,
            currency="INR",
            currency_symbol="₹",
            recovery_budget=float(pickups["budget"]),
        )
    )
    db.flush()

    # Users across all 6 roles
    demo_pw = hash_password("SupplyGuard@2027")
    users = [
        ("usr-elec-admin", "role-admin", "admin@indore-retail.in", "Aarav Sharma (Admin)"),
        ("usr-elec-ops", "role-ops", "ops@indore-retail.in", "Priya Verma (Ops Manager)"),
        ("usr-elec-proc", "role-proc", "proc@indore-retail.in", "Rohan Joshi (Procurement)"),
        ("usr-elec-wh", "role-wh", "warehouse@indore-retail.in", "Vikram Patel (Warehouse)"),
        ("usr-elec-shop", "role-shop", "shop@indore-retail.in", "Neha Gupta (Shop Staff)"),
        ("usr-elec-analyst", "role-analyst", "analyst@indore-retail.in", "Karan Mehta (Analyst)"),
    ]
    for uid, rid, email, full_name in users:
        db.add(User(id=uid, org_id=org_id, role_id=rid, email=email, full_name=full_name, password_hash=demo_pw))

    # Categories
    cat_cables = ProductCategory(id="cat-elec-cables", org_id=org_id, name="Electrical & Cables", description="Official PS-03 retail cables & accessories")
    cat_pantry = ProductCategory(id="cat-elec-pantry", org_id=org_id, name="Multi-SKU Warehouse Stock", description="Legacy multi-SKU warehouse dataset (data/products.csv)")
    db.add_all([cat_cables, cat_pantry])
    db.flush()

    # Locations from pickups.json
    loc_map = {}
    for loc in pickups["locations"]:
        lid = f"{org_id}-{loc['id']}"
        loc_map[loc["id"]] = lid
        db.add(Location(id=lid, org_id=org_id, code=loc["id"], name=loc["name"], kind=loc["kind"], city="Indore"))
        db.flush()
        if loc["kind"] == "warehouse":
            db.add(Warehouse(id=f"wh-{lid}", org_id=org_id, location_id=lid, name=loc["name"], capacity_units=1000, handling_cost_per_unit=20.0))
        else:
            db.add(Shop(id=f"sh-{lid}", org_id=org_id, location_id=lid, name=loc["name"], priority_tier="High" if loc["id"] == "rau" else "Standard"))

    # Suppliers
    sup_primary = Supplier(
        id=f"{org_id}-central",
        org_id=org_id,
        code="SUP-CCS",
        name=pickups["supplier"],
        role_type="primary",
        lead_time_days=1.0,
        lead_time_std_days=0.4,
        capacity_units=100,
        moq=6,
        unit_cost=25.0,
        reliability_score=0.78,
        status="active",
    )
    sup_backup = Supplier(
        id=f"{org_id}-palasia",
        org_id=org_id,
        code="SUP-PEW",
        name="Palasia Electrical Wholesale",
        role_type="backup",
        lead_time_days=1.0,
        lead_time_std_days=0.2,
        capacity_units=24,
        moq=1,
        unit_cost=40.0,
        reliability_score=0.95,
        status="active",
    )
    db.add_all([sup_primary, sup_backup])
    db.flush()

    # Supplier performance history (for ML risk model training)
    perf_rows = [
        ("sp-e-1", sup_primary.id, "2026-W48", 94.0, 1.2, 0.02, 0.01, 0.02, 0.98, 0),
        ("sp-e-2", sup_primary.id, "2026-W49", 91.0, 2.5, 0.04, 0.02, 0.03, 0.96, 0),
        ("sp-e-3", sup_primary.id, "2026-W50", 76.0, 7.8, 0.12, 0.03, 0.06, 0.85, 1),
        ("sp-e-4", sup_primary.id, "2026-W51", 72.0, 9.5, 0.15, 0.04, 0.08, 0.82, 1),
        ("sp-e-5", sup_backup.id, "2026-W48", 98.0, 0.5, 0.01, 0.01, 0.01, 0.99, 0),
        ("sp-e-6", sup_backup.id, "2026-W49", 96.0, 0.8, 0.01, 0.01, 0.02, 0.98, 0),
        ("sp-e-7", sup_backup.id, "2026-W50", 95.0, 1.0, 0.02, 0.01, 0.02, 0.97, 0),
        ("sp-e-8", sup_backup.id, "2026-W51", 97.0, 0.6, 0.01, 0.01, 0.01, 0.99, 0),
    ]
    for pid_sp, sid, per, otd, delay, canc, rej, pvar, ful, lbl in perf_rows:
        db.add(SupplierPerformance(
            id=pid_sp, org_id=org_id, supplier_id=sid, period_label=per,
            on_time_pct=otd, avg_delay_hours=delay, cancellation_rate=canc,
            quality_rejection_rate=rej, price_variation_pct=pvar, fulfillment_rate=ful, delayed_label=lbl
        ))

    # Primary PS-03 Product
    main_prod = Product(
        id=f"{org_id}-usbc-1m",
        org_id=org_id,
        sku="SKU-USBC-1M",
        name=pickups["product"],
        category_id=cat_cables.id,
        category_name="Electrical & Cables",
        description="Official PS-03 primary retail SKU (USB-C cable 1 m)",
        uom="unit",
        purchase_price=25.0,
        selling_price=95.0,
        supplier_id=sup_primary.id,
        lead_time_days=1.0,
        min_stock=4,
        max_stock=60,
        safety_stock=6,
        reorder_point=12,
        storage_location="Indore warehouse",
    )
    db.add(main_prod)
    db.flush()

    # Opening inventory for PS-03 locations
    for loc in pickups["locations"]:
        lid = loc_map[loc["id"]]
        db.add(Inventory(
            id=f"inv-{lid}-usbc",
            org_id=org_id,
            product_id=main_prod.id,
            location_id=lid,
            current_qty=int(loc["stock"]),
            reserved_qty=0,
            age_days=8,
        ))

    # Also load multi-SKU catalog from data/products.csv into Indore warehouse for multi-SKU inventory & forecasting
    if (DATA_DIR / "products.csv").exists():
        with open(DATA_DIR / "products.csv", "r", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            for idx, row in enumerate(reader):
                p_id = f"{org_id}-{row['id']}"
                db.add(Product(
                    id=p_id,
                    org_id=org_id,
                    sku=row["id"],
                    name=f"{row['name']} ({row['pack']})",
                    category_id=cat_pantry.id,
                    category_name="Multi-SKU Warehouse Stock",
                    description=f"Warehouse SKU from data/products.csv · Pack {row['pack']}",
                    uom=row["pack"],
                    purchase_price=32.0 + idx * 4.5,
                    selling_price=55.0 + idx * 7.0,
                    supplier_id=sup_primary.id,
                    lead_time_days=2.0 + (idx % 3),
                    min_stock=15,
                    max_stock=200,
                    safety_stock=20,
                    reorder_point=35,
                    storage_location="Indore warehouse",
                ))
                db.flush()
                db.add(Inventory(
                    id=f"inv-{org_id}-{row['id']}",
                    org_id=org_id,
                    product_id=p_id,
                    location_id=loc_map["depot"],
                    current_qty=45 + (idx * 7) % 40,
                    reserved_qty=5,
                    age_days=5 + idx * 3,
                ))

    # Customer orders from pickups.json
    customer_names = {
        "PU-214": ("Ramesh Kulkarni", "+91-98260-11214", "Standard"),
        "PU-215": ("Sita Agrawal", "+91-98260-11215", "Standard"),
        "PU-216": ("Apex Contractors", "+91-98260-11216", "VIP"),
        "PU-217": ("Deepak Jain", "+91-98260-11217", "Standard"),
        "PU-218": ("Malwa Telecom", "+91-98260-11218", "High"),
        "PU-219": ("Narmada Electronics", "+91-98260-11219", "High"),
    }
    for order in pickups["orders"]:
        cname, contact, prio = customer_names.get(order["id"], ("Walk-in Customer", "+91-98260-00000", "Standard"))
        db.add(CustomerOrder(
            id=f"{org_id}-{order['id']}",
            org_id=org_id,
            order_code=order["id"],
            customer_name=cname,
            customer_contact=contact,
            location_id=loc_map[order["location"]],
            product_id=main_prod.id,
            units=int(order["units"]),
            due_at=order["due"],
            priority=prio,
            pinned=False,
            status="Open",
        ))

    # Deliveries (PO-461, PO-462)
    for d in pickups["deliveries"]:
        db.add(Delivery(
            id=f"{org_id}-{d['id']}",
            org_id=org_id,
            reference_code=d["id"],
            supplier_id=sup_primary.id,
            product_id=main_prod.id,
            location_id=loc_map[d["location"]],
            units=int(d["units"]),
            dispatch_at=d["dispatch"],
            eta_at=d["eta"],
            status=d["status"],
        ))
        db.add(PurchaseOrder(
            id=f"po-{org_id}-{d['id']}",
            org_id=org_id,
            po_number=d["id"],
            supplier_id=sup_primary.id,
            product_id=main_prod.id,
            destination_location_id=loc_map[d["location"]],
            ordered_qty=int(d["units"]),
            received_qty=0,
            unit_cost=25.0,
            total_cost=float(d["units"]) * 25.0,
            dispatch_at=d["dispatch"],
            eta_at=d["eta"],
            status="Approved",
        ))

    # Transportation Routes / Quotes (Q-17, Q-22)
    for q in pickups["quotes"]:
        is_wh = q["kind"] == "warehouse transfer"
        db.add(TransportationRoute(
            id=f"{org_id}-{q['id']}",
            org_id=org_id,
            quote_code=q["id"],
            kind=q["kind"],
            source_name=q["source"],
            source_location_id=loc_map[q["source"]] if is_wh and q["source"] in loc_map else None,
            supplier_id=sup_backup.id if not is_wh else None,
            destinations_csv=",".join(q["destinations"]),
            capacity_units=int(q["capacity"]),
            eta_at=q["eta"],
            cost_per_unit=float(q["costPerUnit"]),
            transit_hours=2.0 if is_wh else 4.0,
        ))

    # Default disruption record (inactive at baseline)
    db.add(Disruption(
        id=f"dis-{org_id}-ccs",
        org_id=org_id,
        title="Central Cable Supply 7-Day Dispatch Pause",
        supplier_id=sup_primary.id,
        category="Supplier Shutdown",
        source_type="manual",
        verification_status="Verified",
        location_name="Indore",
        start_date=pickups["start"],
        duration_days=int(pickups["days"]),
        severity="Critical",
        is_active=False,
        affected_entities_json=json.dumps({"orders": ["PU-216", "PU-218", "PU-219"], "pos": ["PO-461", "PO-462"]}),
    ))

    db.add(AuditLog(
        id=f"aud-{org_id}-init",
        org_id=org_id,
        actor="system",
        category="System",
        summary="Initialized Official PS-03 Indore Retail Network dataset.",
        reference_id=org_id,
    ))


def _seed_synthetic_org(
    db: Session,
    org_id: str,
    name: str,
    industry: str,
    scenario_key: str,
    admin_email: str,
    budget: float,
    locations_spec: list,
    suppliers_spec: list,
    products_spec: list,
    orders_spec: list,
    deliveries_spec: list,
    routes_spec: list,
    disruption_title: str,
):
    if db.query(Organization).filter(Organization.id == org_id).first():
        return

    db.add(Organization(
        id=org_id, name=name, industry=industry, scenario_key=scenario_key,
        is_synthetic=True, currency="INR", currency_symbol="₹", recovery_budget=budget
    ))
    db.flush()
    demo_pw = hash_password("SupplyGuard@2027")
    db.add(User(
        id=f"usr-{org_id}-admin", org_id=org_id, role_id="role-admin",
        email=admin_email, full_name=f"{industry} Admin", password_hash=demo_pw
    ))
    cat = ProductCategory(id=f"cat-{org_id}", org_id=org_id, name=industry, description=f"SYNTHETIC demo category for {industry}")
    db.add(cat)
    db.flush()

    loc_map = {}
    for code, lname, kind, stock_map in locations_spec:
        lid = f"{org_id}-{code}"
        loc_map[code] = lid
        db.add(Location(id=lid, org_id=org_id, code=code, name=lname, kind=kind, city="Indore"))
        db.flush()
        if kind == "warehouse":
            db.add(Warehouse(id=f"wh-{lid}", org_id=org_id, location_id=lid, name=lname, capacity_units=2000, handling_cost_per_unit=15.0))
        else:
            db.add(Shop(id=f"sh-{lid}", org_id=org_id, location_id=lid, name=lname, priority_tier="High"))

    sup_map = {}
    for scode, sname, rtype, lt, cap, ucost, rel in suppliers_spec:
        sid = f"{org_id}-{scode}"
        sup_map[scode] = sid
        db.add(Supplier(
            id=sid, org_id=org_id, code=scode, name=sname, role_type=rtype,
            lead_time_days=lt, lead_time_std_days=0.6, capacity_units=cap,
            moq=1, unit_cost=ucost, reliability_score=rel, status="active"
        ))
        db.flush()
        for w_idx, (otd, dly, canc, lbl) in enumerate([(95, 1.0, 0.02, 0), (88, 3.0, 0.05, 0), (74, 8.0, 0.14, 1)]):
            db.add(SupplierPerformance(
                id=f"sp-{sid}-{w_idx}", org_id=org_id, supplier_id=sid, period_label=f"2026-W{49+w_idx}",
                on_time_pct=otd if rtype == "primary" else 97, avg_delay_hours=dly if rtype == "primary" else 0.7,
                cancellation_rate=canc, quality_rejection_rate=0.02, price_variation_pct=0.03,
                fulfillment_rate=0.92 if rtype == "primary" else 0.99, delayed_label=lbl if rtype == "primary" else 0
            ))

    prod_map = {}
    for sku, pname, uom, pprice, sprice, scode, lt in products_spec:
        pid = f"{org_id}-{sku}"
        prod_map[sku] = pid
        db.add(Product(
            id=pid, org_id=org_id, sku=sku, name=pname, category_id=cat.id, category_name=industry,
            description=f"[SYNTHETIC] {pname}", uom=uom, purchase_price=pprice, selling_price=sprice,
            supplier_id=sup_map[scode], lead_time_days=lt, min_stock=5, max_stock=150,
            safety_stock=10, reorder_point=20, storage_location=locations_spec[0][1]
        ))
    db.flush()
    for sku, pname, uom, pprice, sprice, scode, lt in products_spec:
        pid = prod_map[sku]
        for code, _, _, stock_map in locations_spec:
            qty = stock_map.get(sku, 10)
            db.add(Inventory(
                id=f"inv-{org_id}-{code}-{sku}", org_id=org_id, product_id=pid,
                location_id=loc_map[code], current_qty=qty, reserved_qty=0, age_days=10
            ))

    for ocode, cname, lcode, sku, units, due, prio in orders_spec:
        db.add(CustomerOrder(
            id=f"{org_id}-{ocode}", org_id=org_id, order_code=ocode, customer_name=cname,
            location_id=loc_map[lcode], product_id=prod_map[sku], units=units,
            due_at=due, priority=prio, pinned=False, status="Open"
        ))

    for dcode, scode, lcode, sku, units, disp, eta in deliveries_spec:
        db.add(Delivery(
            id=f"{org_id}-{dcode}", org_id=org_id, reference_code=dcode, supplier_id=sup_map[scode],
            product_id=prod_map[sku], location_id=loc_map[lcode], units=units,
            dispatch_at=disp, eta_at=eta, status="scheduled"
        ))

    for qcode, kind, src, dests, cap, eta, cost in routes_spec:
        is_wh = kind == "warehouse transfer"
        db.add(TransportationRoute(
            id=f"{org_id}-{qcode}", org_id=org_id, quote_code=qcode, kind=kind,
            source_name=src, source_location_id=loc_map.get(src) if is_wh else None,
            supplier_id=sup_map.get(src) if not is_wh else None,
            destinations_csv=",".join(dests), capacity_units=cap, eta_at=eta, cost_per_unit=cost
        ))

    db.add(Disruption(
        id=f"dis-{org_id}", org_id=org_id, title=disruption_title,
        supplier_id=sup_map[suppliers_spec[0][0]], category="Supplier Shutdown",
        source_type="simulated", verification_status="Simulated",
        location_name="Regional Hub", start_date="2027-03-25", duration_days=7,
        severity="High", is_active=True
    ))


def init_and_seed_db():
    Base.metadata.create_all(bind=engine)
    db = SessionLocal() if False else None
    from backend.database import SessionLocal
    db = SessionLocal()
    try:
        _seed_roles(db)
        _seed_electrical_org(db)

        # Scenario B: Electronics Distributor (SYNTHETIC)
        _seed_synthetic_org(
            db,
            org_id="org-electronics",
            name="Deccan Tech Distribution [SYNTHETIC]",
            industry="Electronics Distributor",
            scenario_key="electronics",
            admin_email="admin@deccan-tech.in",
            budget=85000.0,
            locations_spec=[
                ("hub", "Central Tech Hub", "warehouse", {"EL-LAP": 8, "EL-CPU": 14, "EL-RAM": 20, "EL-SSD": 18, "EL-BAT": 10, "EL-DSP": 6}),
                ("blr", "Bengaluru Retail Partner", "shop", {"EL-LAP": 4, "EL-CPU": 6, "EL-RAM": 10, "EL-SSD": 8, "EL-BAT": 4, "EL-DSP": 2}),
                ("hyd", "Hyderabad Enterprise Desk", "shop", {"EL-LAP": 3, "EL-CPU": 4, "EL-RAM": 8, "EL-SSD": 6, "EL-BAT": 5, "EL-DSP": 3}),
            ],
            suppliers_spec=[
                ("SUP-SEMI", "SiliconCore Components", "primary", 3.0, 120, 4200.0, 0.74),
                ("SUP-BACKUP-ELEC", "Apex Electronics Backup", "backup", 1.5, 60, 5800.0, 0.94),
            ],
            products_spec=[
                ("EL-LAP", "ProBook 14 Laptop", "unit", 42000.0, 54000.0, "SUP-SEMI", 3.0),
                ("EL-CPU", "Ryzen 7 Processor", "unit", 18000.0, 24500.0, "SUP-SEMI", 3.0),
                ("EL-RAM", "16GB DDR5 RAM", "unit", 3800.0, 5400.0, "SUP-SEMI", 2.0),
                ("EL-SSD", "1TB NVMe SSD", "unit", 4900.0, 6900.0, "SUP-SEMI", 2.0),
                ("EL-BAT", "65Wh Li-Ion Battery", "unit", 2600.0, 3900.0, "SUP-SEMI", 2.5),
                ("EL-DSP", "14-inch IPS Display", "unit", 6500.0, 9200.0, "SUP-SEMI", 3.5),
            ],
            orders_spec=[
                ("EL-301", "Infosys Campus Desk", "blr", "EL-RAM", 18, "2027-03-26T14:00", "VIP"),
                ("EL-302", "TechPark Assembly", "hyd", "EL-SSD", 14, "2027-03-27T12:00", "High"),
                ("EL-303", "Deccan IT Solutions", "blr", "EL-BAT", 12, "2027-03-27T17:00", "Standard"),
            ],
            deliveries_spec=[
                ("PO-EL-1", "SUP-SEMI", "blr", "EL-RAM", 25, "2027-03-25T09:00", "2027-03-26T10:00"),
                ("PO-EL-2", "SUP-SEMI", "hyd", "EL-SSD", 20, "2027-03-26T09:00", "2027-03-27T09:00"),
            ],
            routes_spec=[
                ("Q-EL-WH", "warehouse transfer", "hub", ["blr", "hyd"], 20, "2027-03-26T11:00", 450.0),
                ("Q-EL-BK", "backup supplier", "SUP-BACKUP-ELEC", ["blr", "hyd"], 35, "2027-03-26T12:00", 2200.0),
            ],
            disruption_title="[SYNTHETIC] SiliconCore Component Shortage (7 Days)",
        )

        # Scenario C: Grocery Distribution (SYNTHETIC)
        _seed_synthetic_org(
            db,
            org_id="org-grocery",
            name="Malwa Fresh & Staples [SYNTHETIC]",
            industry="Grocery Distribution",
            scenario_key="grocery",
            admin_email="admin@malwa-fresh.in",
            budget=18000.0,
            locations_spec=[
                ("dc1", "Dewas Central Cold & Dry DC", "warehouse", {"GR-RICE": 40, "GR-ATTA": 35, "GR-OIL": 25, "GR-MILK": 30, "GR-PACK": 45}),
                ("mk1", "Annapurna Supermart", "shop", {"GR-RICE": 12, "GR-ATTA": 10, "GR-OIL": 8, "GR-MILK": 10, "GR-PACK": 15}),
                ("mk2", "Sapna Sangeeta Mart", "shop", {"GR-RICE": 10, "GR-ATTA": 12, "GR-OIL": 6, "GR-MILK": 8, "GR-PACK": 12}),
            ],
            suppliers_spec=[
                ("SUP-AGRO", "Narmada Agro Mills", "primary", 1.5, 250, 95.0, 0.81),
                ("SUP-FRESH", "Ujjain Express Wholesale", "backup", 1.0, 150, 135.0, 0.96),
            ],
            products_spec=[
                ("GR-RICE", "Basmati Rice (5 kg)", "bag", 340.0, 440.0, "SUP-AGRO", 1.5),
                ("GR-ATTA", "Whole Wheat Flour (10 kg)", "bag", 310.0, 395.0, "SUP-AGRO", 1.5),
                ("GR-OIL", "Refined Cooking Oil (1 L)", "bottle", 125.0, 165.0, "SUP-AGRO", 1.0),
                ("GR-MILK", "Toned Milk (1 L Tetra)", "pack", 52.0, 68.0, "SUP-AGRO", 1.0),
                ("GR-PACK", "Ready Breakfast Mix (500 g)", "box", 85.0, 125.0, "SUP-AGRO", 2.0),
            ],
            orders_spec=[
                ("GR-501", "Hotel Indraprastha", "mk1", "GR-RICE", 30, "2027-03-26T11:00", "VIP"),
                ("GR-502", "City Hostel Mess", "mk2", "GR-OIL", 24, "2027-03-26T16:00", "High"),
                ("GR-503", "Sunrise Cafe Chain", "mk1", "GR-MILK", 28, "2027-03-27T10:00", "Standard"),
            ],
            deliveries_spec=[
                ("PO-GR-1", "SUP-AGRO", "mk1", "GR-RICE", 40, "2027-03-25T07:00", "2027-03-26T08:00"),
                ("PO-GR-2", "SUP-AGRO", "mk2", "GR-OIL", 30, "2027-03-26T07:00", "2027-03-26T12:00"),
            ],
            routes_spec=[
                ("Q-GR-DC", "warehouse transfer", "dc1", ["mk1", "mk2"], 45, "2027-03-26T09:00", 60.0),
                ("Q-GR-BK", "backup supplier", "SUP-FRESH", ["mk1", "mk2"], 60, "2027-03-26T10:00", 140.0),
            ],
            disruption_title="[SYNTHETIC] Narmada Agro Transport Strike + Demand Spike",
        )

        db.commit()
    finally:
        db.close()
