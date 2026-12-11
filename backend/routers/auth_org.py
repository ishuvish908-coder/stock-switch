import uuid
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.auth import (
    assert_org_access,
    create_access_token,
    get_current_user,
    require_roles,
    verify_password,
)
from backend.database import get_db
from backend.models import AuditLog, Organization, Role, User

router = APIRouter(prefix="/api", tags=["Auth & Organization"])


class LoginRequest(BaseModel):
    email: str
    password: str
    business_id: str | None = None


class OrgUpdateRequest(BaseModel):
    name: str | None = None
    recovery_budget: float | None = None


@router.post("/auth/login")
def login(body: LoginRequest, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.email == body.email, User.is_active == True).first()
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")
    role = db.query(Role).filter(Role.id == user.role_id).first()
    org = db.query(Organization).filter(Organization.id == user.org_id).first()
    if body.business_id:
        bid_map = {"IND-PS03": "electrical", "DEC-TECH": "electronics", "MAL-FRESH": "grocery"}
        expected_key = bid_map.get(body.business_id.strip().upper(), body.business_id.strip().lower())
        if org and org.scenario_key != expected_key and org.id != body.business_id.strip():
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Business ID does not match account organization")
    token = create_access_token(user.id, user.org_id, role.name if role else "Read-only Analyst", user.email)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "role": role.name if role else "Read-only Analyst",
            "org_id": user.org_id,
            "org_name": org.name if org else "",
            "scenario_key": org.scenario_key if org else "electrical",
            "is_synthetic": org.is_synthetic if org else False,
        },
    }


@router.get("/auth/me")
def me(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    role = db.query(Role).filter(Role.id == user.role_id).first()
    org = db.query(Organization).filter(Organization.id == user.org_id).first()
    return {
        "id": user.id,
        "email": user.email,
        "full_name": user.full_name,
        "role": role.name if role else "Read-only Analyst",
        "org_id": user.org_id,
        "org_name": org.name if org else "",
        "scenario_key": org.scenario_key if org else "electrical",
        "is_synthetic": org.is_synthetic if org else False,
    }


@router.get("/scenarios")
def list_scenarios(db: Session = Depends(get_db)):
    orgs = db.query(Organization).all()
    return {
        "scenarios": [
            {
                "org_id": o.id,
                "scenario_key": o.scenario_key,
                "name": o.name,
                "industry": o.industry,
                "is_synthetic": o.is_synthetic,
                "recovery_budget": o.recovery_budget,
                "demo_login_email": (
                    "admin@indore-retail.in" if o.scenario_key == "electrical"
                    else ("admin@deccan-tech.in" if o.scenario_key == "electronics" else "admin@malwa-fresh.in")
                ),
            }
            for o in orgs
        ]
    }


@router.get("/org/profile")
def get_org_profile(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    org = db.query(Organization).filter(Organization.id == user.org_id).first()
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    return {
        "id": org.id,
        "name": org.name,
        "industry": org.industry,
        "scenario_key": org.scenario_key,
        "is_synthetic": org.is_synthetic,
        "currency": org.currency,
        "currency_symbol": org.currency_symbol,
        "recovery_budget": org.recovery_budget,
    }


@router.put("/org/profile")
def update_org_profile(
    body: OrgUpdateRequest,
    user: User = Depends(require_roles("Administrator", "Operations Manager")),
    db: Session = Depends(get_db),
):
    org = db.query(Organization).filter(Organization.id == user.org_id).first()
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found")
    if body.name is not None:
        org.name = body.name
    if body.recovery_budget is not None and body.recovery_budget >= 0:
        org.recovery_budget = float(body.recovery_budget)
    db.add(AuditLog(
        id=f"aud-{uuid.uuid4().hex[:10]}",
        org_id=org.id,
        actor=user.email,
        category="Organization",
        summary=f"Updated organization profile (budget={org.recovery_budget}).",
        reference_id=org.id,
    ))
    db.commit()
    return {"status": "updated", "recovery_budget": org.recovery_budget, "name": org.name}
