from typing import Dict, List
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

FEATURE_NAMES = [
    "on_time_pct",
    "avg_delay_hours",
    "cancellation_rate",
    "quality_rejection_rate",
    "price_variation_pct",
    "fulfillment_rate",
]


def _risk_category(prob: float) -> str:
    if prob >= 0.70:
        return "Critical Risk"
    if prob >= 0.45:
        return "High Risk"
    if prob >= 0.20:
        return "Moderate Risk"
    return "Low Risk"


def evaluate_suppliers_risk(suppliers: List[Dict], perf_rows: List[Dict]) -> Dict:
    """
    Evaluate supplier risk using a trained LogisticRegression classifier when sufficient
    labeled historical performance rows exist (>= 6 rows with both 0 and 1 labels),
    or a transparent rule-based fallback otherwise.
    """
    ml_model = None
    scaler = None
    method = "rule_based_fallback"
    model_note = "Insufficient labeled delay history (<6 rows or single class); using transparent rule-based fallback."
    feature_weights = {}

    if len(perf_rows) >= 6:
        labels = [int(r.get("delayed_label", 0)) for r in perf_rows]
        if len(set(labels)) >= 2:
            X = np.array([[float(r.get(f, 0.0)) for f in FEATURE_NAMES] for r in perf_rows])
            y = np.array(labels)
            scaler = StandardScaler()
            X_scaled = scaler.fit_transform(X)
            ml_model = LogisticRegression(random_state=42, max_iter=500)
            ml_model.fit(X_scaled, y)
            method = "logistic_regression_classifier"
            model_note = f"Trained LogisticRegression on {len(perf_rows)} historical supplier-week observations."
            coefs = ml_model.coef_[0]
            feature_weights = {f: round(float(c), 4) for f, c in zip(FEATURE_NAMES, coefs)}

    results = []
    for sup in suppliers:
        s_perf = [r for r in perf_rows if r.get("supplier_id") == sup["id"]]
        if s_perf:
            latest = s_perf[-1]
            otd = float(latest.get("on_time_pct", 90.0))
            delay_h = float(latest.get("avg_delay_hours", 2.0))
            canc = float(latest.get("cancellation_rate", 0.03))
            rej = float(latest.get("quality_rejection_rate", 0.01))
            pvar = float(latest.get("price_variation_pct", 0.02))
            ful = float(latest.get("fulfillment_rate", 0.95))
        else:
            otd = float(sup.get("reliability_score", 0.9)) * 100.0
            delay_h = float(sup.get("lead_time_std_days", 0.5)) * 4.0
            canc = 0.25 if sup.get("status") != "active" else 0.03
            rej = 0.02
            pvar = 0.03
            ful = float(sup.get("reliability_score", 0.9))

        if sup.get("status") in ("paused", "disrupted"):
            # Active disruption overrides historical probability to reflect current outage
            delay_prob = 0.95
            used_method = "active_disruption_override"
        elif ml_model is not None and scaler is not None:
            x_vec = np.array([[otd, delay_h, canc, rej, pvar, ful]])
            x_sc = scaler.transform(x_vec)
            delay_prob = float(ml_model.predict_proba(x_sc)[0][1])
            used_method = method
        else:
            # Transparent deterministic rule-based fallback
            score_raw = (
                max(0.0, (95.0 - otd) * 0.015)
                + min(0.35, delay_h * 0.03)
                + min(0.30, canc * 1.5)
                + min(0.15, rej * 1.5)
            )
            delay_prob = min(0.95, max(0.03, score_raw))
            used_method = "rule_based_fallback"

        risk_score = round(delay_prob * 100.0, 1)
        reliability_idx = round((1.0 - delay_prob) * 100.0, 1)

        factors = []
        if sup.get("status") in ("paused", "disrupted"):
            factors.append({"factor": "Active Supplier Pause", "impact": "Critical", "detail": "Dispatches currently suspended"})
        if otd < 85.0:
            factors.append({"factor": "Low On-Time Delivery", "impact": "High", "detail": f"{otd:.1f}% OTD"})
        if delay_h > 4.0:
            factors.append({"factor": "High Average Delay", "impact": "High", "detail": f"{delay_h:.1f}h avg delay"})
        if canc > 0.08:
            factors.append({"factor": "Elevated Cancellation Rate", "impact": "Medium", "detail": f"{canc*100:.1f}% cancelled"})
        if not factors:
            factors.append({"factor": "Stable Fulfillment", "impact": "Low", "detail": f"{otd:.1f}% OTD, {delay_h:.1f}h avg delay"})

        results.append({
            "supplier_id": sup["id"],
            "code": sup["code"],
            "name": sup["name"],
            "role_type": sup["role_type"],
            "status": sup["status"],
            "capacity_units": sup["capacity_units"],
            "lead_time_days": sup["lead_time_days"],
            "lead_time_std_days": sup["lead_time_std_days"],
            "on_time_pct": round(otd, 1),
            "avg_delay_hours": round(delay_h, 1),
            "cancellation_rate": round(canc * 100, 1),
            "quality_rejection_rate": round(rej * 100, 1),
            "price_variation_pct": round(pvar * 100, 1),
            "fulfillment_rate": round(ful * 100, 1),
            "delay_probability": round(delay_prob, 3),
            "risk_score": risk_score,
            "reliability_score": reliability_idx,
            "risk_category": _risk_category(delay_prob),
            "method": used_method,
            "confidence": "Calibrated (LogReg)" if used_method == "logistic_regression_classifier" else "Deterministic Rule",
            "risk_factors": factors,
        })

    return {
        "model_method": method,
        "model_note": model_note,
        "feature_weights": feature_weights,
        "training_rows": len(perf_rows),
        "suppliers": results,
    }
