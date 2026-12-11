from datetime import datetime
from sqlalchemy import (
    Boolean, Column, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, Index
)
from sqlalchemy.orm import relationship
from backend.database import Base


class Organization(Base):
    __tablename__ = "organizations"
    id = Column(String(64), primary_key=True)
    name = Column(String(160), nullable=False)
    industry = Column(String(80), nullable=False, default="Retail")
    scenario_key = Column(String(64), nullable=False, default="electrical")
    is_synthetic = Column(Boolean, nullable=False, default=False)
    currency = Column(String(12), nullable=False, default="INR")
    currency_symbol = Column(String(8), nullable=False, default="₹")
    recovery_budget = Column(Float, nullable=False, default=1200.0)
    created_at = Column(DateTime, default=datetime.utcnow)


class Role(Base):
    __tablename__ = "roles"
    id = Column(String(64), primary_key=True)
    name = Column(String(80), nullable=False, unique=True)
    permissions = Column(Text, nullable=False, default="read")


class User(Base):
    __tablename__ = "users"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    role_id = Column(String(64), ForeignKey("roles.id"), nullable=False)
    email = Column(String(160), nullable=False, unique=True, index=True)
    full_name = Column(String(120), nullable=False)
    password_hash = Column(String(256), nullable=False)
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    organization = relationship("Organization")
    role = relationship("Role")


class Location(Base):
    __tablename__ = "locations"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    code = Column(String(64), nullable=False)
    name = Column(String(160), nullable=False)
    kind = Column(String(32), nullable=False)  # warehouse | shop
    city = Column(String(80), nullable=False, default="Indore")
    lat = Column(Float, nullable=True)
    lon = Column(Float, nullable=True)
    __table_args__ = (UniqueConstraint("org_id", "code", name="uq_location_org_code"),)


class Warehouse(Base):
    __tablename__ = "warehouses"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    location_id = Column(String(64), ForeignKey("locations.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(160), nullable=False)
    capacity_units = Column(Integer, nullable=False, default=5000)
    handling_cost_per_unit = Column(Float, nullable=False, default=20.0)


class Shop(Base):
    __tablename__ = "shops"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    location_id = Column(String(64), ForeignKey("locations.id", ondelete="CASCADE"), nullable=False)
    name = Column(String(160), nullable=False)
    priority_tier = Column(String(32), nullable=False, default="Standard")


class ProductCategory(Base):
    __tablename__ = "product_categories"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(120), nullable=False)
    description = Column(Text, nullable=True)


class Supplier(Base):
    __tablename__ = "suppliers"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    code = Column(String(64), nullable=False)
    name = Column(String(160), nullable=False)
    role_type = Column(String(32), nullable=False, default="primary")  # primary | backup
    lead_time_days = Column(Float, nullable=False, default=2.0)
    lead_time_std_days = Column(Float, nullable=False, default=0.5)
    capacity_units = Column(Integer, nullable=False, default=100)
    moq = Column(Integer, nullable=False, default=1)
    unit_cost = Column(Float, nullable=False, default=40.0)
    reliability_score = Column(Float, nullable=False, default=0.92)
    status = Column(String(32), nullable=False, default="active")  # active | paused | disrupted
    __table_args__ = (UniqueConstraint("org_id", "code", name="uq_supplier_org_code"),)


class Product(Base):
    __tablename__ = "products"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    sku = Column(String(64), nullable=False)
    name = Column(String(160), nullable=False)
    category_id = Column(String(64), ForeignKey("product_categories.id"), nullable=True)
    category_name = Column(String(120), nullable=False, default="General")
    description = Column(Text, nullable=True)
    uom = Column(String(32), nullable=False, default="unit")
    purchase_price = Column(Float, nullable=False, default=20.0)
    selling_price = Column(Float, nullable=False, default=45.0)
    supplier_id = Column(String(64), ForeignKey("suppliers.id"), nullable=True)
    lead_time_days = Column(Float, nullable=False, default=2.0)
    min_stock = Column(Integer, nullable=False, default=5)
    max_stock = Column(Integer, nullable=False, default=100)
    safety_stock = Column(Integer, nullable=False, default=8)
    reorder_point = Column(Integer, nullable=False, default=15)
    storage_location = Column(String(120), nullable=False, default="Indore warehouse")
    is_active = Column(Boolean, nullable=False, default=True)
    __table_args__ = (UniqueConstraint("org_id", "sku", name="uq_product_org_sku"),)


class SupplierPerformance(Base):
    __tablename__ = "supplier_performance"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    supplier_id = Column(String(64), ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True)
    period_label = Column(String(40), nullable=False)
    on_time_pct = Column(Float, nullable=False, default=95.0)
    avg_delay_hours = Column(Float, nullable=False, default=1.0)
    cancellation_rate = Column(Float, nullable=False, default=0.02)
    quality_rejection_rate = Column(Float, nullable=False, default=0.01)
    price_variation_pct = Column(Float, nullable=False, default=0.02)
    fulfillment_rate = Column(Float, nullable=False, default=0.98)
    delayed_label = Column(Integer, nullable=False, default=0)  # 0 or 1 for supervised ML


class Inventory(Base):
    __tablename__ = "inventory"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id = Column(String(64), ForeignKey("products.id", ondelete="CASCADE"), nullable=False, index=True)
    location_id = Column(String(64), ForeignKey("locations.id", ondelete="CASCADE"), nullable=False, index=True)
    current_qty = Column(Integer, nullable=False, default=0)
    reserved_qty = Column(Integer, nullable=False, default=0)
    age_days = Column(Integer, nullable=False, default=12)
    updated_at = Column(DateTime, default=datetime.utcnow)
    __table_args__ = (UniqueConstraint("org_id", "product_id", "location_id", name="uq_inv_org_prod_loc"),)


class InventoryMovement(Base):
    __tablename__ = "inventory_movements"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id = Column(String(64), ForeignKey("products.id"), nullable=False)
    location_id = Column(String(64), ForeignKey("locations.id"), nullable=False)
    movement_type = Column(String(32), nullable=False)  # adjustment | reservation | receipt | dispatch | return | transfer
    delta_qty = Column(Integer, nullable=False)
    balance_after = Column(Integer, nullable=False)
    reference_id = Column(String(64), nullable=True)
    reason = Column(Text, nullable=True)
    actor = Column(String(120), nullable=False, default="system")
    created_at = Column(DateTime, default=datetime.utcnow, index=True)


class PurchaseRequisition(Base):
    __tablename__ = "purchase_requisitions"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id = Column(String(64), ForeignKey("products.id"), nullable=False)
    location_id = Column(String(64), ForeignKey("locations.id"), nullable=False)
    requested_qty = Column(Integer, nullable=False)
    reason = Column(Text, nullable=True)
    status = Column(String(32), nullable=False, default="Draft")  # Draft | Proposed | Approved | Rejected | Converted
    created_by = Column(String(120), nullable=False, default="system")
    created_at = Column(DateTime, default=datetime.utcnow)


class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    po_number = Column(String(64), nullable=False)
    supplier_id = Column(String(64), ForeignKey("suppliers.id"), nullable=False)
    product_id = Column(String(64), ForeignKey("products.id"), nullable=False)
    destination_location_id = Column(String(64), ForeignKey("locations.id"), nullable=False)
    ordered_qty = Column(Integer, nullable=False)
    received_qty = Column(Integer, nullable=False, default=0)
    unit_cost = Column(Float, nullable=False)
    total_cost = Column(Float, nullable=False)
    dispatch_at = Column(String(32), nullable=True)
    eta_at = Column(String(32), nullable=True)
    status = Column(String(32), nullable=False, default="Proposed")  # Draft | Proposed | Approved | Dispatched | In Transit | Partially Received | Received | Completed | Rejected | Cancelled
    created_at = Column(DateTime, default=datetime.utcnow)
    __table_args__ = (UniqueConstraint("org_id", "po_number", name="uq_po_org_num"),)


class Delivery(Base):
    __tablename__ = "deliveries"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    reference_code = Column(String(64), nullable=False)
    supplier_id = Column(String(64), ForeignKey("suppliers.id"), nullable=True)
    product_id = Column(String(64), ForeignKey("products.id"), nullable=True)
    location_id = Column(String(64), ForeignKey("locations.id"), nullable=False)
    units = Column(Integer, nullable=False)
    dispatch_at = Column(String(32), nullable=False)
    eta_at = Column(String(32), nullable=False)
    status = Column(String(32), nullable=False, default="scheduled")  # scheduled | cancelled | in_transit | received


class CustomerOrder(Base):
    __tablename__ = "customer_orders"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    order_code = Column(String(64), nullable=False)
    customer_name = Column(String(120), nullable=False, default="Retail Customer")
    customer_contact = Column(String(120), nullable=True)
    location_id = Column(String(64), ForeignKey("locations.id"), nullable=False)
    product_id = Column(String(64), ForeignKey("products.id"), nullable=False)
    units = Column(Integer, nullable=False)
    due_at = Column(String(32), nullable=False)
    priority = Column(String(32), nullable=False, default="Standard")  # VIP | High | Standard
    pinned = Column(Boolean, nullable=False, default=False)
    status = Column(String(32), nullable=False, default="Open")
    __table_args__ = (UniqueConstraint("org_id", "order_code", name="uq_order_org_code"),)


class TransportationRoute(Base):
    __tablename__ = "transportation_routes"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    quote_code = Column(String(64), nullable=False)
    kind = Column(String(48), nullable=False)  # warehouse transfer | backup supplier
    source_name = Column(String(120), nullable=False)
    source_location_id = Column(String(64), nullable=True)
    supplier_id = Column(String(64), nullable=True)
    destinations_csv = Column(String(256), nullable=False)
    capacity_units = Column(Integer, nullable=False)
    eta_at = Column(String(32), nullable=False)
    cost_per_unit = Column(Float, nullable=False)
    transit_hours = Column(Float, nullable=False, default=4.0)


class Disruption(Base):
    __tablename__ = "disruptions"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    title = Column(String(160), nullable=False)
    supplier_id = Column(String(64), nullable=True)
    category = Column(String(64), nullable=False, default="Supplier Shutdown")
    source_type = Column(String(32), nullable=False, default="manual")  # manual | simulated | external_api
    verification_status = Column(String(32), nullable=False, default="Verified")
    location_name = Column(String(120), nullable=False, default="Indore")
    start_date = Column(String(32), nullable=False)
    duration_days = Column(Integer, nullable=False, default=7)
    severity = Column(String(32), nullable=False, default="High")
    is_active = Column(Boolean, nullable=False, default=True)
    affected_entities_json = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class RecoveryPlan(Base):
    __tablename__ = "recovery_plans"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    plan_code = Column(String(32), nullable=False)
    strategy_key = Column(String(48), nullable=False)
    name = Column(String(120), nullable=False)
    feasible = Column(Boolean, nullable=False, default=True)
    total_cost = Column(Float, nullable=False, default=0.0)
    saved_count = Column(Integer, nullable=False, default=0)
    score = Column(Float, nullable=False, default=0.0)
    fingerprint = Column(String(128), nullable=False, index=True)
    status = Column(String(32), nullable=False, default="Proposed")  # Draft | Proposed | Approved | Rejected | Completed
    explanation_json = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class RecoveryAction(Base):
    __tablename__ = "recovery_actions"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    plan_id = Column(String(64), ForeignKey("recovery_plans.id", ondelete="CASCADE"), nullable=False)
    tx_code = Column(String(32), nullable=False)
    route_id = Column(String(64), nullable=True)
    source_name = Column(String(120), nullable=False)
    destination_location_id = Column(String(64), nullable=False)
    units = Column(Integer, nullable=False)
    cost = Column(Float, nullable=False)
    eta_at = Column(String(32), nullable=False)
    status = Column(String(32), nullable=False, default="Approved")  # Approved | Dispatched | In Transit | Received | Completed


class Approval(Base):
    __tablename__ = "approvals"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    entity_type = Column(String(48), nullable=False)  # recovery_plan | purchase_order | customer_notification
    entity_id = Column(String(64), nullable=False)
    fingerprint = Column(String(128), nullable=True, index=True)
    decision = Column(String(32), nullable=False)  # Approved | Rejected
    reason = Column(Text, nullable=True)
    decided_by = Column(String(120), nullable=False)
    decided_at = Column(DateTime, default=datetime.utcnow)


class SimulationScenario(Base):
    __tablename__ = "simulation_scenarios"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(120), nullable=False)
    sim_type = Column(String(32), nullable=False, default="what_if")  # what_if | monte_carlo
    params_json = Column(Text, nullable=False)
    results_json = Column(Text, nullable=False)
    created_by = Column(String(120), nullable=False, default="system")
    created_at = Column(DateTime, default=datetime.utcnow)


class ForecastRun(Base):
    __tablename__ = "forecast_runs"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id = Column(String(64), nullable=False)
    horizon_days = Column(Integer, nullable=False, default=14)
    best_model = Column(String(64), nullable=False)
    metrics_json = Column(Text, nullable=False)
    forecast_json = Column(Text, nullable=False)
    is_synthetic = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class SupplierRiskPrediction(Base):
    __tablename__ = "supplier_risk_predictions"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    supplier_id = Column(String(64), ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False)
    delay_probability = Column(Float, nullable=False)
    risk_score = Column(Float, nullable=False)
    risk_category = Column(String(32), nullable=False)
    method = Column(String(64), nullable=False)
    factors_json = Column(Text, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class AuditLog(Base):
    __tablename__ = "audit_logs"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    actor = Column(String(120), nullable=False, default="system")
    category = Column(String(64), nullable=False)
    summary = Column(Text, nullable=False)
    reference_id = Column(String(64), nullable=True)
    details_json = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)


class CustomerNotification(Base):
    __tablename__ = "customer_notifications"
    id = Column(String(64), primary_key=True)
    org_id = Column(String(64), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True)
    order_id = Column(String(64), ForeignKey("customer_orders.id", ondelete="CASCADE"), nullable=False)
    channel = Column(String(32), nullable=False, default="whatsapp")  # whatsapp | email
    draft_message = Column(Text, nullable=False)
    revised_pickup_at = Column(String(32), nullable=True)
    reason = Column(Text, nullable=False)
    status = Column(String(32), nullable=False, default="Draft")  # Draft | Approved | Sent
    approved_by = Column(String(120), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
