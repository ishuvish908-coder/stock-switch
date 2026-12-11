import io
from datetime import timedelta
from typing import Dict, List, Optional

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, root_mean_squared_error

from backend.config import DATA_DIR


def load_demand_dataframe(csv_text: Optional[str] = None) -> pd.DataFrame:
    if csv_text:
        df = pd.read_csv(io.StringIO(csv_text))
    else:
        path = DATA_DIR / "demand.csv"
        df = pd.read_csv(path)
    df["date"] = pd.to_datetime(df["date"])
    df["units"] = pd.to_numeric(df["units"], errors="coerce").fillna(0.0)
    return df.sort_values("date").reset_index(drop=True)


def _build_time_features(series_df: pd.DataFrame) -> pd.DataFrame:
    df = series_df.copy().sort_values("date").reset_index(drop=True)
    df["dow"] = df["date"].dt.dayofweek
    df["month"] = df["date"].dt.month
    df["is_weekend"] = (df["dow"] >= 5).astype(int)
    df["lag_1"] = df["units"].shift(1)
    df["lag_7"] = df["units"].shift(7)
    df["rolling_mean_7"] = df["units"].shift(1).rolling(7, min_periods=1).mean()
    df["rolling_std_7"] = df["units"].shift(1).rolling(7, min_periods=1).std().fillna(0.0)
    return df.dropna(subset=["lag_1", "lag_7"]).reset_index(drop=True)


def _metrics(y_true: np.ndarray, y_pred: np.ndarray) -> Dict[str, Optional[float]]:
    mae = float(mean_absolute_error(y_true, y_pred))
    rmse = float(root_mean_squared_error(y_true, y_pred))
    nonzero = y_true > 0
    mape = float(np.mean(np.abs((y_true[nonzero] - y_pred[nonzero]) / y_true[nonzero])) * 100.0) if np.any(nonzero) else None
    return {
        "mae": round(mae, 3),
        "rmse": round(rmse, 3),
        "mape": round(mape, 2) if mape is not None else None,
    }


def run_demand_forecast(
    product_code: str = "P01",
    warehouse_code: Optional[str] = None,
    horizon_days: int = 14,
    csv_text: Optional[str] = None,
) -> Dict:
    horizon_days = max(7, min(30, int(horizon_days)))
    raw = load_demand_dataframe(csv_text)

    filtered = raw[raw["product"] == product_code] if "product" in raw.columns else raw
    if warehouse_code and "warehouse" in filtered.columns:
        wh_filtered = filtered[filtered["warehouse"] == warehouse_code]
        if not wh_filtered.empty:
            filtered = wh_filtered

    is_synthetic = False
    limitation_note = None

    if filtered.empty:
        # Insufficient history for this SKU (e.g., SKU-USBC-1M); generate clearly labeled synthetic series
        is_synthetic = True
        limitation_note = (
            f"Insufficient historical rows for '{product_code}'. Using clearly labeled synthetic daily demand "
            "pattern for demonstration; upload historical sales CSV for production accuracy."
        )
        dates = pd.date_range("2026-12-23", periods=90, freq="D")
        rng = np.random.default_rng(42)
        base = 8.0 + 2.0 * (dates.dayofweek >= 5).astype(float) + rng.normal(0, 1.3, size=len(dates))
        daily = pd.DataFrame({"date": dates, "units": np.clip(np.round(base), 2, 20)})
    else:
        daily = filtered.groupby("date", as_index=False)["units"].sum().sort_values("date").reset_index(drop=True)
        if len(daily) < 21:
            is_synthetic = True
            limitation_note = (
                f"Only {len(daily)} historical days found (<21 required for reliable ML split). "
                "Evaluation metrics are illustrative only."
            )

    feat_df = _build_time_features(daily)
    feature_cols = ["dow", "month", "is_weekend", "lag_1", "lag_7", "rolling_mean_7", "rolling_std_7"]

    # Strict chronological split: 70% train, 15% val, 15% test (NO random shuffling)
    n = len(feat_df)
    train_end = max(10, int(n * 0.70))
    val_end = max(train_end + 3, int(n * 0.85))
    train_df = feat_df.iloc[:train_end]
    val_df = feat_df.iloc[train_end:val_end]
    test_df = feat_df.iloc[val_end:] if val_end < n else feat_df.iloc[-5:]

    X_train, y_train = train_df[feature_cols].values, train_df["units"].values
    X_test, y_test = test_df[feature_cols].values, test_df["units"].values

    # 1. Moving Average (7-day)
    ma_preds = test_df["rolling_mean_7"].values
    ma_metrics = _metrics(y_test, ma_preds)

    # 2. Exponential Smoothing (alpha = 0.35, fitted sequentially without future leakage)
    alpha = 0.35
    level = float(train_df["units"].iloc[0])
    for v in train_df["units"].values:
        level = alpha * float(v) + (1 - alpha) * level
    for v in val_df["units"].values:
        level = alpha * float(v) + (1 - alpha) * level
    es_preds = []
    for v in y_test:
        es_preds.append(level)
        level = alpha * float(v) + (1 - alpha) * level
    es_preds = np.array(es_preds)
    es_metrics = _metrics(y_test, es_preds)

    # 3. Linear Regression
    lr = LinearRegression()
    lr.fit(X_train, y_train)
    lr_preds = np.clip(lr.predict(X_test), 0.0, None)
    lr_metrics = _metrics(y_test, lr_preds)

    # 4. Random Forest Regressor
    rf = RandomForestRegressor(n_estimators=80, max_depth=6, random_state=42)
    rf.fit(X_train, y_train)
    rf_preds = rf.predict(X_test)
    rf_metrics = _metrics(y_test, rf_preds)

    # 5. Gradient Boosting Regressor
    gb = GradientBoostingRegressor(n_estimators=80, max_depth=3, learning_rate=0.08, random_state=42)
    gb.fit(X_train, y_train)
    gb_preds = gb.predict(X_test)
    gb_metrics = _metrics(y_test, gb_preds)

    models_comparison = [
        {"model": "Moving Average (7d)", **ma_metrics},
        {"model": "Exponential Smoothing", **es_metrics},
        {"model": "Linear Regression", **lr_metrics},
        {"model": "Random Forest Regressor", **rf_metrics},
        {"model": "Gradient Boosting Regressor", **gb_metrics},
    ]
    best = min(models_comparison, key=lambda m: m["rmse"])

    # Refit best ML model on full available history for forward forecast
    full_X, full_y = feat_df[feature_cols].values, feat_df["units"].values
    if "Gradient" in best["model"]:
        forecaster = GradientBoostingRegressor(n_estimators=80, max_depth=3, learning_rate=0.08, random_state=42)
        best_test_preds = gb_preds
    elif "Linear" in best["model"]:
        forecaster = LinearRegression()
        best_test_preds = lr_preds
    else:
        forecaster = RandomForestRegressor(n_estimators=80, max_depth=6, random_state=42)
        best_test_preds = rf_preds
    forecaster.fit(full_X, full_y)

    # Residual std for 90% prediction interval
    resid_std = float(np.std(y_test - best_test_preds))
    resid_std = max(1.0, resid_std)

    history_tail = list(daily["units"].values[-14:])
    last_date = daily["date"].iloc[-1]
    forecast_points: List[Dict] = []

    for step in range(1, horizon_days + 1):
        next_date = last_date + timedelta(days=step)
        lag_1 = history_tail[-1]
        lag_7 = history_tail[-7] if len(history_tail) >= 7 else history_tail[0]
        r7 = float(np.mean(history_tail[-7:]))
        s7 = float(np.std(history_tail[-7:]))
        x_row = np.array([[next_date.dayofweek, next_date.month, int(next_date.dayofweek >= 5), lag_1, lag_7, r7, s7]])
        pred = max(0.0, float(forecaster.predict(x_row)[0]))
        margin = 1.645 * resid_std * np.sqrt(1 + step * 0.05)
        forecast_points.append({
            "date": next_date.strftime("%Y-%m-%d"),
            "predicted": round(pred, 2),
            "lower_90": round(max(0.0, pred - margin), 2),
            "upper_90": round(pred + margin, 2),
        })
        history_tail.append(pred)

    actual_vs_pred = [
        {
            "date": row["date"].strftime("%Y-%m-%d"),
            "actual": round(float(row["units"]), 2),
            "rf_pred": round(float(rf_p), 2),
            "gb_pred": round(float(gb_p), 2),
        }
        for (_, row), rf_p, gb_p in zip(test_df.iterrows(), rf_preds, gb_preds)
    ]

    total_forecast = round(sum(p["predicted"] for p in forecast_points), 1)
    avg_daily = total_forecast / max(1, horizon_days)
    lead_time_days = 4
    safety_stock = round(1.65 * resid_std * float(np.sqrt(lead_time_days)))
    reorder_point = round(avg_daily * lead_time_days + safety_stock)

    return {
        "product_code": product_code,
        "warehouse_code": warehouse_code or "ALL",
        "horizon_days": horizon_days,
        "is_synthetic": is_synthetic,
        "limitation_note": limitation_note,
        "split_info": {
            "method": "chronological_no_shuffle",
            "train_rows": len(train_df),
            "val_rows": len(val_df),
            "test_rows": len(test_df),
        },
        "best_model": best["model"],
        "models_comparison": models_comparison,
        "inventory_metrics": {
            "safety_stock": safety_stock,
            "reorder_point": reorder_point,
            "lead_time_days": lead_time_days,
        },
        "historical": [
            {"date": d.strftime("%Y-%m-%d"), "units": round(float(u), 2)}
            for d, u in zip(daily["date"].iloc[-30:], daily["units"].iloc[-30:])
        ],
        "actual_vs_predicted": actual_vs_pred,
        "forecast": forecast_points,
        "total_forecast_units": total_forecast,
    }
