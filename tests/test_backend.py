import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Use isolated test DB
TEST_DB = ROOT / "test_supplyguard.db"
if TEST_DB.exists():
    TEST_DB.unlink()
os.environ["DATABASE_URL"] = f"sqlite:///{TEST_DB.as_posix()}"

from fastapi.testclient import TestClient
from backend.main import app
from backend.engines.forecasting import run_demand_forecast
from backend.engines.monte_carlo import run_monte_carlo
from backend.engines.optimizer import generate_optimized_plans, simulate_pickup_board


def get_token(client: TestClient, email: str) -> str:
    res = client.post("/api/auth/login", json={"email": email, "password": "SupplyGuard@2027"})
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def test_health_and_auth():
    with TestClient(app) as client:
        h = client.get("/api/health")
        assert h.status_code == 200
        assert h.json()["status"] == "healthy"

        # Protected route rejects unauthenticated
        assert client.get("/api/dashboard").status_code == 401

        # Valid login works
        token = get_token(client, "admin@indore-retail.in")
        me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
        assert me.status_code == 200
        assert me.json()["org_id"] == "org-electrical"


def test_rbac_and_org_isolation():
    with TestClient(app) as client:
        analyst_tok = get_token(client, "analyst@indore-retail.in")
        # Analyst cannot approve recovery plan or adjust inventory
        r1 = client.post(
            "/api/recovery/approve",
            json={"plan_code": "PLAN C"},
            headers={"Authorization": f"Bearer {analyst_tok}"},
        )
        assert r1.status_code == 403

        # Scenario B user has isolated org data
        elec_tok = get_token(client, "admin@deccan-tech.in")
        dash_b = client.get("/api/dashboard", headers={"Authorization": f"Bearer {elec_tok}"}).json()
        assert dash_b["organization"]["id"] == "org-electronics"
        assert dash_b["organization"]["is_synthetic"] is True


def test_inventory_negative_stock_and_procurement():
    with TestClient(app) as client:
        tok = get_token(client, "admin@indore-retail.in")
        hdr = {"Authorization": f"Bearer {tok}"}

        inv = client.get("/api/inventory", headers=hdr).json()
        first_inv = inv["inventory"][0]
        # Negative inventory must be blocked
        bad = client.post(
            "/api/inventory/adjust",
            json={
                "product_id": first_inv["product_id"],
                "location_id": first_inv["location_id"],
                "delta_qty": -99999,
            },
            headers=hdr,
        )
        assert bad.status_code == 400
        assert "Negative inventory blocked" in bad.json()["detail"]

        # Create & approve PO & receive goods
        po_res = client.post(
            "/api/procurement/purchase-orders",
            json={
                "supplier_id": "org-electrical-palasia",
                "product_id": first_inv["product_id"],
                "destination_location_id": first_inv["location_id"],
                "ordered_qty": 5,
                "unit_cost": 40.0,
            },
            headers=hdr,
        )
        assert po_res.status_code == 200
        po_id = po_res.json()["id"]
        assert client.post(f"/api/procurement/purchase-orders/{po_id}/approve", headers=hdr).status_code == 200
        rec = client.post(
            f"/api/procurement/purchase-orders/{po_id}/receive",
            json={"received_qty": 5},
            headers=hdr,
        )
        assert rec.status_code == 200
        assert rec.json()["status"] == "Received"


def test_ml_forecasting_and_supplier_risk():
    fc = run_demand_forecast("P01", horizon_days=14)
    assert fc["split_info"]["method"] == "chronological_no_shuffle"
    assert fc["is_synthetic"] is False
    assert len(fc["forecast"]) == 14
    assert len(fc["models_comparison"]) == 4

    with TestClient(app) as client:
        tok = get_token(client, "admin@indore-retail.in")
        risk = client.get("/api/suppliers/risk", headers={"Authorization": f"Bearer {tok}"}).json()
        assert risk["model_method"] == "logistic_regression_classifier"
        assert len(risk["suppliers"]) >= 2


def test_ortools_optimizer_and_late_eta():
    locs = [
        {"code": "rau", "kind": "shop", "stock": 10},
        {"code": "vijay", "kind": "shop", "stock": 10},
        {"code": "depot", "kind": "warehouse", "stock": 12},
    ]
    orders = [
        {"order_code": "PU-214", "location_code": "rau", "units": 8, "due_at": "2027-03-25T17:00"},
        {"order_code": "PU-216", "location_code": "rau", "units": 8, "due_at": "2027-03-26T12:00"},
    ]
    deliveries = []
    # Late quote arrives after PU-216 deadline
    late_quotes = [
        {"quote_code": "Q-17", "kind": "warehouse transfer", "source_name": "depot", "source_code": "depot",
         "destinations_csv": "rau,vijay", "capacity_units": 12, "eta_at": "2027-03-26T15:00", "cost_per_unit": 20.0},
    ]
    opt = generate_optimized_plans(locs, orders, deliveries, late_quotes, 1200.0, True)
    for p in opt["plans"]:
        assert "PU-216" not in p["saved_orders"], "Late quote must not save earlier pickup"


def test_monte_carlo_reproducibility():
    locs = [{"code": "rau", "kind": "shop", "stock": 10}, {"code": "depot", "kind": "warehouse", "stock": 12}]
    orders = [{"order_code": "PU-216", "location_code": "rau", "units": 16, "due_at": "2027-03-26T12:00"}]
    quotes = [{"quote_code": "Q-17", "kind": "warehouse transfer", "capacity_units": 12, "cost_per_unit": 20.0}]
    r1 = run_monte_carlo(locs, orders, [], quotes, 1200.0, num_scenarios=500, seed=123)
    r2 = run_monte_carlo(locs, orders, [], quotes, 1200.0, num_scenarios=500, seed=123)
    assert r1["metrics"] == r2["metrics"]


def test_multi_agent_and_reports():
    with TestClient(app) as client:
        tok = get_token(client, "admin@indore-retail.in")
        hdr = {"Authorization": f"Bearer {tok}"}

        agents = client.get("/api/agents/run", headers=hdr)
        assert agents.status_code == 200
        assert len(agents.json()["agents"]) >= 1

        chat = client.post("/api/agents/chat", json={"question": "Which supplier has the poorest delivery performance?"}, headers=hdr)
        assert chat.status_code == 200
        assert "Central Cable Supply" in chat.json()["answer"]

        chat_file = client.post("/api/agents/chat", json={
            "question": "What dispatches are active?",
            "file_name": "sample.csv",
            "file_text": "sku,units,cost\nP01,10,200\nP02,20,400\n",
        }, headers=hdr)
        assert chat_file.status_code == 200
        assert "2 rows" in chat_file.json()["answer"]
        assert "Dispatch & Route Status" in chat_file.json()["answer"]

        csv_rep = client.get("/api/reports/export-csv", headers=hdr)
        assert csv_rep.status_code == 200
        assert "inventory_value" in csv_rep.text


def test_e2e_cancellation_plan_approve_report_and_security():
    with TestClient(app) as client:
        # 1. Security headers + Business ID login
        h = client.get("/api/health")
        assert h.headers.get("x-content-type-options") == "nosniff"
        assert h.headers.get("x-frame-options") == "DENY"

        login = client.post("/api/auth/login", json={
            "email": "ops@indore-retail.in",
            "password": "SupplyGuard@2027",
            "business_id": "IND-PS03",
        })
        assert login.status_code == 200
        hdr = {"Authorization": f"Bearer {login.json()['access_token']}"}

        # 2. Trigger disruption (Central Cable Supply cancellation)
        dis_list = client.get("/api/disruptions", headers=hdr).json()["alerts"]
        dis_id = dis_list[0]["id"]
        if not dis_list[0]["is_active"]:
            assert client.post(f"/api/disruptions/{dis_id}/toggle", headers=hdr).status_code == 200

        # 3. Generate OR-Tools recovery plans (and test dual disruption / backup disabled)
        plans = client.get("/api/recovery/plans", headers=hdr).json()
        assert any(p["feasible"] for p in plans["plans"])
        dual_plans = client.get("/api/recovery/plans?backup_disabled=true", headers=hdr).json()
        assert all(p["supplier_units"] == 0 for p in dual_plans["plans"])

        # 4. Approve Plan C -> verify Executive Reports recovery spend > 0
        rec_code = plans["recommended_code"]
        appr = client.post("/api/recovery/approve", json={"plan_code": rec_code}, headers=hdr)
        assert appr.status_code == 200
        rep = client.get("/api/reports/summary", headers=hdr).json()
        assert rep["financials"]["recovery_expenditure"] > 0
        assert rep["financials"]["ps03_primary_sku_value"] > 0

        # 5. Draft Hindi customer delay message
        cust = client.get("/api/customers/impact", headers=hdr).json()
        if cust["at_risk_customers"]:
            oid = cust["at_risk_customers"][0]["order_id"]
            hi = client.post("/api/customers/notifications/draft", json={"order_id": oid, "channel": "whatsapp", "lang": "hi"}, headers=hdr)
            assert hi.status_code == 200
            assert "नमस्ते" in hi.json()["draft_message"]


def test_nexora_excel_and_pdf_extraction():
    import base64
    import io
    import openpyxl

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Orders"
    ws.append(["OrderID", "Shop", "Units"])
    ws.append(["PU-216", "Rau", 8])
    buf = io.BytesIO()
    wb.save(buf)
    xlsx_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    with TestClient(app) as client:
        tok = get_token(client, "admin@indore-retail.in")
        hdr = {"Authorization": f"Bearer {tok}"}
        res = client.post("/api/agents/chat", json={
            "question": "",
            "file_name": "orders.xlsx",
            "file_b64": xlsx_b64,
        }, headers=hdr)
        assert res.status_code == 200
        assert "Excel Workbook" in res.json()["answer"]
        assert "Orders" in res.json()["answer"]
        assert "PU-216" in res.json()["answer"]


def test_supplier_order_and_disruption_crud():
    with TestClient(app) as client:
        tok = get_token(client, "admin@indore-retail.in")
        hdr = {"Authorization": f"Bearer {tok}"}

        # Supplier Create -> Update -> Delete
        s_res = client.post("/api/suppliers", json={
            "code": "SUP-NEW", "name": "Narmada Cables", "role_type": "backup", "capacity_units": 40, "unit_cost": 38.0
        }, headers=hdr)
        assert s_res.status_code == 200
        sid = s_res.json()["id"]
        assert client.put(f"/api/suppliers/{sid}", json={
            "code": "SUP-NEW", "name": "Narmada Cables Updated", "role_type": "backup", "capacity_units": 60, "unit_cost": 36.0
        }, headers=hdr).status_code == 200
        assert client.delete(f"/api/suppliers/{sid}", headers=hdr).status_code == 200

        # Order Create -> Update -> Delete
        o_res = client.post("/api/orders", json={
            "order_code": "PU-999", "customer_name": "Test Buyer", "location_code": "rau", "units": 5
        }, headers=hdr)
        assert o_res.status_code == 200
        oid = o_res.json()["id"]
        assert client.put(f"/api/orders/{oid}", json={
            "order_code": "PU-999", "customer_name": "Test Buyer Updated", "location_code": "vijay", "units": 7
        }, headers=hdr).status_code == 200
        assert client.delete(f"/api/orders/{oid}", headers=hdr).status_code == 200


def test_ml_forecast_api_and_gemini_insight():
    with TestClient(app) as client:
        tok = get_token(client, "admin@indore-retail.in")
        hdr = {"Authorization": f"Bearer {tok}"}

        fc = client.get("/api/forecasting?product_code=P01&warehouse_code=W1&horizon_days=14", headers=hdr)
        assert fc.status_code == 200
        data = fc.json()
        assert data["warehouse_code"] == "W1"
        assert "ai_insight" in data
        assert len(data["ai_insight"]["text"]) > 10

        st = client.get("/api/settings/gemini-status", headers=hdr)
        assert st.status_code == 200
        assert st.json()["model"] == "gemini-3.5-flash-lite"
