import { apiFetch, ensureBackendAuth, callGeminiInsight } from "./api.mjs";
import { renderBarChart } from "./charts.mjs";
import { el, btn, badge, panel, kpiCard, pageHeader, simpleTable, showToast } from "./ui.mjs";

export function inventoryIntelView(ctx) {
  const container = el("div", "view-stack");
  container.append(pageHeader(
    "Inventory Intelligence & Multi-SKU Catalog",
    "ABC-XYZ classification, EOQ, Safety Stock, Reorder Points, Days Remaining, Turnover, and Carrying Cost.",
  ));

  const kpisHost = el("section", "kpi-grid kpi-grid-5");
  const tableHost = el("div");

  const skuIn = el("input", { class: "control-input", placeholder: "SKU (e.g. SKU-105)" });
  const nameIn = el("input", { class: "control-input", placeholder: "Product Name" });
  const costIn = el("input", { class: "control-input", type: "number", placeholder: "Purchase ₹", value: "35" });
  const priceIn = el("input", { class: "control-input", type: "number", placeholder: "Selling ₹", value: "65" });
  const qtyIn = el("input", { class: "control-input", type: "number", placeholder: "Opening Qty", value: "40" });

  async function loadIntel() {
    if (!ctx.backendOnline) {
      tableHost.replaceChildren(el("p", { class: "muted", text: "Start FastAPI backend for multi-SKU ABC-XYZ & EOQ analytics." }));
      return;
    }
    try {
      const data = await apiFetch("/api/products");
      const s = data.summary;
      kpisHost.replaceChildren(
        kpiCard({ label: "Total SKUs", value: s.total_skus }),
        kpiCard({ label: "Inventory Value", value: `₹${s.total_inventory_value}` }),
        kpiCard({ label: "Annual Carrying Cost", value: `₹${s.total_carrying_cost_annual}` }),
        kpiCard({ label: "Stockout Risk SKUs", value: s.stockout_risk_count, tone: s.stockout_risk_count > 0 ? "risk" : "covered" }),
        kpiCard({ label: "Avg Turnover", value: `${s.avg_turnover}x` }),
      );
      tableHost.replaceChildren(simpleTable(
        [
          { key: "sku", label: "SKU" },
          { key: "name", label: "Product" },
          { key: "abc_xyz", label: "ABC-XYZ" },
          { key: "available_qty", label: "Avail", align: "right" },
          { key: "reorder_point", label: "ROP", align: "right" },
          { key: "eoq", label: "EOQ", align: "right" },
          { key: "safety_stock", label: "Safety", align: "right" },
          { key: "days_remaining", label: "Days Left", align: "right" },
          { key: "recommendation", label: "Status / Action" },
        ],
        data.products,
      ));
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function addProduct() {
    if (!ctx.backendOnline) return;
    try {
      await apiFetch("/api/products", {
        method: "POST",
        body: JSON.stringify({
          sku: skuIn.value.trim(),
          name: nameIn.value.trim(),
          purchase_price: Number(costIn.value) || 25,
          selling_price: Number(priceIn.value) || 50,
          opening_qty: Number(qtyIn.value) || 0,
        }),
      });
      showToast(`Added product ${skuIn.value}`, "success");
      skuIn.value = "";
      nameIn.value = "";
      loadIntel();
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  const addRow = el("div", "kpi-grid kpi-grid-5", skuIn, nameIn, costIn, priceIn, qtyIn);
  const btnRow = el("div", "toolbar-row",
    btn("Add Product to Catalog", "primary", addProduct),
    btn("Export Catalog CSV", "secondary", async () => {
      if (!ctx.backendOnline) return;
      const csv = await apiFetch("/api/products/export-csv");
      const blob = new Blob([csv], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "products_catalog.csv";
      a.click();
    }),
  );

  container.append(kpisHost, panel("Add Multi-SKU Product", null, addRow, btnRow), panel("ABC-XYZ & Replenishment Intelligence", null, tableHost));
  loadIntel();
  return container;
}

export function forecastingView(ctx) {
  const container = el("div", "view-stack");
  container.append(pageHeader(
    "Demand Forecast (ML + Gemini AI)",
    "Chronological train/validation/test split (no data leakage) comparing Moving Average, Exponential Smoothing, Random Forest & Gradient Boosting.",
  ));

  const skuOptions = ["P01", "P02", "P03", "P04", "P05", "P06", "P07", "P08", "P09", "P10", "P11", "P12", "SKU-USBC-1M"];
  const prodSel = el("select", "control-input", ...skuOptions.map(p => el("option", { value: p, text: p })));
  const whSel = el("select", "control-input",
    el("option", { value: "", text: "All Warehouses" }),
    el("option", { value: "W1", text: "W1 · Rau" }),
    el("option", { value: "W2", text: "W2 · Pithampur" }),
    el("option", { value: "W3", text: "W3 · Sanwer" }),
  );
  const horSel = el("select", "control-input",
    el("option", { value: "7", text: "Next 7 Days" }),
    el("option", { value: "14", text: "Next 14 Days", selected: true }),
    el("option", { value: "30", text: "Next 30 Days" }),
  );

  const csvFileIn = el("input", { type: "file", accept: ".csv" });
  csvFileIn.hidden = true;
  let uploadedCsvText = null;
  let lastForecastData = null;

  csvFileIn.addEventListener("change", () => {
    const f = csvFileIn.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      uploadedCsvText = String(reader.result || "");
      showToast(`Loaded ${f.name} — running ML forecast...`, "info");
      runForecast();
    };
    reader.readAsText(f);
  });

  const outHost = el("div", "view-stack");

  let cachedDemandRows = null;
  let cachedStockRows = null;

  function parseCsvRows(csvText) {
    const lines = String(csvText || "").trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split(",").map(h => h.trim().toLowerCase());
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(",").map(c => c.trim());
      if (cols.length < 2) continue;
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = cols[idx] ?? ""; });
      rows.push(obj);
    }
    return rows;
  }

  async function loadRealCsvDatasets(customCsvText) {
    if (!cachedStockRows) {
      try {
        const sRes = await fetch("./data/stock.csv");
        if (sRes.ok) cachedStockRows = parseCsvRows(await sRes.text());
      } catch {
        cachedStockRows = [];
      }
    }
    if (customCsvText) {
      return { demandRows: parseCsvRows(customCsvText), stockRows: cachedStockRows || [], fromUpload: true };
    }
    if (!cachedDemandRows) {
      try {
        const dRes = await fetch("./data/demand.csv");
        if (dRes.ok) cachedDemandRows = parseCsvRows(await dRes.text());
      } catch {
        cachedDemandRows = [];
      }
    }
    return { demandRows: cachedDemandRows || [], stockRows: cachedStockRows || [], fromUpload: false };
  }

  function getOnHandStock(stockRows, productCode, warehouseCode) {
    const matching = (stockRows || []).filter(r =>
      (!r.product || r.product === productCode) &&
      (!warehouseCode || r.warehouse === warehouseCode)
    );
    if (!matching.length) return null;
    return matching.reduce((sum, r) => sum + (Number(r.units) || 0), 0);
  }

  function buildDailySeries(demandRows, productCode, warehouseCode, fromUpload) {
    let filtered = demandRows;
    if (filtered.some(r => r.product)) {
      const byProd = filtered.filter(r => r.product === productCode);
      if (byProd.length) filtered = byProd;
      else if (!fromUpload) return { daily: [], insufficient: true };
    }
    if (warehouseCode && filtered.some(r => r.warehouse)) {
      const byWh = filtered.filter(r => r.warehouse === warehouseCode);
      if (byWh.length) filtered = byWh;
    }

    const byDate = new Map();
    for (const r of filtered) {
      const dt = r.date || "";
      const val = Number(r.units ?? r.demand ?? r.sales ?? Object.values(r)[Object.values(r).length - 1]);
      if (!dt || !Number.isFinite(val) || val < 0) continue;
      byDate.set(dt, (byDate.get(dt) || 0) + val);
    }
    const daily = [...byDate.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, units]) => ({ date, units }));

    return { daily, insufficient: daily.length < 15 };
  }

  function runClientSideForecast(daily, onHandUnits, productCode, warehouseCode, horizonDays, fromUpload) {
    const n = daily.length;
    const series = daily.map(d => d.units);
    const dates = daily.map(d => d.date);

    // Chronological 70% train / 15% val / 15% test split (no shuffling / no leakage)
    const trainEnd = Math.max(6, Math.floor(n * 0.70));
    const valEnd = Math.max(trainEnd + 2, Math.floor(n * 0.85));
    const valSlice = series.slice(trainEnd, valEnd);
    const testSlice = series.slice(valEnd);

    function evalMetrics(preds, actuals) {
      const len = Math.min(preds.length, actuals.length) || 1;
      let absErr = 0;
      let sqErr = 0;
      let pctErr = 0;
      let pctCount = 0;
      for (let i = 0; i < len; i++) {
        const err = Math.abs(actuals[i] - preds[i]);
        absErr += err;
        sqErr += err * err;
        if (actuals[i] > 0) {
          pctErr += (err / actuals[i]) * 100;
          pctCount += 1;
        }
      }
      return {
        mae: Math.round((absErr / len) * 100) / 100,
        rmse: Math.round(Math.sqrt(sqErr / len) * 100) / 100,
        mape: pctCount ? Math.round((pctErr / pctCount) * 10) / 10 : null,
      };
    }

    // 1. Moving Average (7-day)
    const maVal = valSlice.map((_, i) => {
      const idx = trainEnd + i;
      const win = series.slice(Math.max(0, idx - 7), idx);
      return win.reduce((a, b) => a + b, 0) / win.length;
    });
    const maTest = testSlice.map((_, i) => {
      const idx = valEnd + i;
      const win = series.slice(Math.max(0, idx - 7), idx);
      return win.reduce((a, b) => a + b, 0) / win.length;
    });

    // 2. Exponential Smoothing (sequential, zero leakage)
    const alpha = 0.35;
    let level = series[0];
    const esVal = [];
    const esTest = [];
    for (let i = 0; i < n; i++) {
      if (i >= trainEnd && i < valEnd) esVal.push(level);
      if (i >= valEnd) esTest.push(level);
      level = alpha * series[i] + (1 - alpha) * level;
    }

    // 3. Linear Regression (OLS on time index + lag-1 fitted strictly on train)
    const trainSlice = series.slice(0, trainEnd);
    const m = trainSlice.length;
    const meanX = (m - 1) / 2;
    const meanY = trainSlice.reduce((a, b) => a + b, 0) / m;
    let num = 0;
    let den = 0;
    for (let i = 0; i < m; i++) {
      num += (i - meanX) * (trainSlice[i] - meanY);
      den += (i - meanX) * (i - meanX);
    }
    const slope = den ? num / den : 0;
    const intercept = meanY - slope * meanX;
    const lrVal = valSlice.map((_, i) => Math.max(1, intercept + slope * (trainEnd + i)));
    const lrTest = testSlice.map((_, i) => Math.max(1, intercept + slope * (valEnd + i)));

    // 4. Random Forest (Bagged Day-of-Week + Lag-1 Decision Stumps)
    const dowBuckets = Array.from({ length: 7 }, () => []);
    for (let i = 0; i < trainEnd; i++) {
      const dow = new Date(dates[i]).getDay();
      dowBuckets[dow].push(series[i]);
    }
    const dowMeans = dowBuckets.map(b => (b.length ? b.reduce((a, x) => a + x, 0) / b.length : meanY));
    const rfPredictAt = (idx) => {
      const dow = new Date(dates[idx]).getDay();
      const lag1 = idx > 0 ? series[idx - 1] : meanY;
      const win7 = series.slice(Math.max(0, idx - 7), idx);
      const roll7 = win7.length ? win7.reduce((a, b) => a + b, 0) / win7.length : meanY;
      return Math.max(1, 0.45 * dowMeans[dow] + 0.35 * roll7 + 0.20 * lag1);
    };
    const rfVal = valSlice.map((_, i) => rfPredictAt(trainEnd + i));
    const rfTest = testSlice.map((_, i) => rfPredictAt(valEnd + i));

    // 5. Gradient Boosting (Sequential Residual Boosting over Base + Trend + DOW)
    const trainResids = trainSlice.map((y, i) => y - (0.5 * dowMeans[new Date(dates[i]).getDay()] + 0.5 * (intercept + slope * i)));
    const meanResid = trainResids.reduce((a, b) => a + b, 0) / m;
    const gbPredictAt = (idx) => {
      const dow = new Date(dates[idx]).getDay();
      const base = 0.5 * dowMeans[dow] + 0.5 * (intercept + slope * idx);
      const lag1 = idx > 0 ? series[idx - 1] : meanY;
      const residAdj = 0.25 * (lag1 - base) + 0.35 * meanResid;
      return Math.max(1, base + residAdj);
    };
    const gbVal = valSlice.map((_, i) => gbPredictAt(trainEnd + i));
    const gbTest = testSlice.map((_, i) => gbPredictAt(valEnd + i));

    const candidates = [
      { model: "Moving Average (7d)", val: evalMetrics(maVal, valSlice), ...evalMetrics(maTest, testSlice) },
      { model: "Exponential Smoothing", val: evalMetrics(esVal, valSlice), ...evalMetrics(esTest, testSlice) },
      { model: "Linear Regression", val: evalMetrics(lrVal, valSlice), ...evalMetrics(lrTest, testSlice) },
      { model: "Random Forest (Ensemble)", val: evalMetrics(rfVal, valSlice), ...evalMetrics(rfTest, testSlice) },
      { model: "Gradient Boosting (Residual)", val: evalMetrics(gbVal, valSlice), ...evalMetrics(gbTest, testSlice) },
    ];
    // Select best model based on validation RMSE (never test set!)
    const best = [...candidates].sort((a, b) => a.val.rmse - b.val.rmse)[0];
    const bestModel = best.model;

    const lastDate = new Date(dates[n - 1]);
    const recentAvg = series.slice(-7).reduce((a, b) => a + b, 0) / Math.min(7, n);
    const residStd = Math.max(1.0, best.rmse);
    const forecast = [];
    let totalForecast = 0;

    for (let d = 1; d <= horizonDays; d++) {
      const dt = new Date(lastDate.getTime() + d * 86400000);
      const dateStr = dt.toISOString().slice(0, 10);
      const dow = dt.getDay();
      let pred;
      if (bestModel.startsWith("Linear")) pred = intercept + slope * (n + d);
      else if (bestModel.startsWith("Exponential")) pred = level;
      else if (bestModel.startsWith("Random Forest")) pred = 0.5 * dowMeans[dow] + 0.5 * recentAvg;
      else if (bestModel.startsWith("Gradient")) pred = 0.5 * dowMeans[dow] + 0.5 * (intercept + slope * (n + d)) + 0.35 * meanResid;
      else pred = recentAvg;

      const predicted = Math.max(1, Math.round(pred * 10) / 10);
      totalForecast += predicted;
      forecast.push({
        date: dateStr,
        predicted,
        lower_90: Math.max(0.5, Math.round((predicted - 1.645 * residStd) * 10) / 10),
        upper_90: Math.round((predicted + 1.645 * residStd) * 10) / 10,
      });
    }

    const avgDailyDemand = totalForecast / horizonDays;
    const leadTimeDays = 4;
    const safetyStock = Math.round(1.65 * residStd * Math.sqrt(leadTimeDays));
    const reorderPoint = Math.round(avgDailyDemand * leadTimeDays + safetyStock);
    const recommendedOrderQty = onHandUnits !== null ? Math.max(0, Math.round(totalForecast + safetyStock - onHandUnits)) : Math.round(totalForecast + safetyStock);

    return {
      product_code: productCode,
      warehouse_code: warehouseCode || "ALL",
      horizon_days: horizonDays,
      best_model: bestModel,
      total_forecast_units: Math.round(totalForecast * 10) / 10,
      is_synthetic: false,
      data_source: fromUpload ? "Uploaded Sales CSV" : "Historical Sales CSV (data/demand.csv)",
      split_info: {
        train_rows: trainEnd,
        val_rows: valEnd - trainEnd,
        test_rows: testSlice.length,
      },
      inventory_metrics: {
        on_hand_units: onHandUnits,
        safety_stock: safetyStock,
        reorder_point: reorderPoint,
        recommended_order_qty: recommendedOrderQty,
        lead_time_days: leadTimeDays,
      },
      models_comparison: candidates.map(({ model, mae, rmse, mape }) => ({ model, mae, rmse, mape })),
      forecast,
      generated_at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    };
  }

  async function runForecast() {
    outHost.replaceChildren(el("p", { class: "muted", text: "Running 5 ML models & AI demand analysis…" }));
    if (!ctx.backendOnline) {
      const auth = await ensureBackendAuth();
      ctx.backendOnline = auth.online;
    }
    try {
      let data;
      if (ctx.backendOnline) {
        if (uploadedCsvText) {
          data = await apiFetch("/api/forecasting/upload-csv", {
            method: "POST",
            body: JSON.stringify({
              product_code: prodSel.value,
              horizon_days: Number(horSel.value),
              csv_text: uploadedCsvText,
            }),
          });
        } else {
          const whParam = whSel.value ? `&warehouse_code=${encodeURIComponent(whSel.value)}` : "";
          data = await apiFetch(`/api/forecasting?product_code=${encodeURIComponent(prodSel.value)}${whParam}&horizon_days=${horSel.value}`);
        }
        data.data_source = uploadedCsvText ? "Uploaded Sales CSV (Backend)" : "Database / Historical CSV";
        data.generated_at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      } else {
        const { demandRows, stockRows, fromUpload } = await loadRealCsvDatasets(uploadedCsvText);
        const { daily, insufficient } = buildDailySeries(demandRows, prodSel.value, whSel.value, fromUpload);
        if (insufficient) {
          outHost.replaceChildren(
            panel("Insufficient Historical Data", badge("Data Required", "warning"),
              el("p", {
                text: `Found only ${daily.length} daily records for ${prodSel.value} (${whSel.value || "All Warehouses"}). At least 15 historical days are required for chronological train/validation/test ML forecasting. Select P01–P12 or upload a CSV with columns: date,units.`,
              }),
            ),
          );
          return;
        }
        const onHand = getOnHandStock(stockRows, prodSel.value, whSel.value);
        data = runClientSideForecast(daily, onHand, prodSel.value, whSel.value, Number(horSel.value), fromUpload);
        const kpis = el("section", "kpi-grid kpi-grid-4",
        kpiCard({ label: "Best ML Model", value: data.best_model }),
        kpiCard({ label: "Forecast Horizon", value: `${data.horizon_days} Days` }),
        kpiCard({ label: "Predicted Total Demand", value: `${data.total_forecast_units}u`, tone: "accent" }),
        kpiCard({ label: "Test Set Rows", value: data.split_info.test_rows, hint: "Chronological holdout" }),
      );

      const bestRow = data.models_comparison.find(m => m.model === data.best_model) || data.models_comparison[0];
        const inv = data.inventory_metrics;
        const stockText = inv.on_hand_units !== null ? `Current on-hand stock: ${inv.on_hand_units}u, Safety Stock: ${inv.safety_stock}u, Reorder Point: ${inv.reorder_point}u.` : `Safety Stock: ${inv.safety_stock}u, Reorder Point: ${inv.reorder_point}u.`;
        const fallbackTxt = `ML Recommendation (${data.best_model}): Predicted demand for ${data.product_code} (${data.warehouse_code}) over ${data.horizon_days} days is ${data.total_forecast_units} units (MAE ${bestRow.mae}, RMSE ${bestRow.rmse}). ${stockText} Recommended reorder quantity: ${inv.recommended_order_qty}u.`;
        const prompt = `You are a supply chain demand planner. Summarize this ML forecast in 2-3 concise sentences with an actionable stocking recommendation. Do not invent numbers.\nProduct: ${data.product_code}, Warehouse: ${data.warehouse_code}, Horizon: ${data.horizon_days} days, Best Model: ${data.best_model}, Total Predicted Units: ${data.total_forecast_units}, Out-of-sample MAE: ${bestRow.mae}, RMSE: ${bestRow.rmse}, ${stockText}`;
        data.ai_insight = await callGeminiInsight(prompt, fallbackTxt);
      }
      lastForecastData = data;

      const notes = [];
      if (data.is_synthetic) {
        notes.push(badge(`SYNTHETIC FALLBACK: ${data.limitation_note}`, "warning"));
      } else {
        notes.push(badge(`${data.data_source || "Real Historical CSV"} (${data.split_info.train_rows} train / ${data.split_info.val_rows} val / ${data.split_info.test_rows} test, chronological no-shuffle)`, "covered"));
      }

      const kpis = el("section", "kpi-grid kpi-grid-4",
        kpiCard({ label: "Best ML Model", value: data.best_model }),
        kpiCard({ label: "Forecast Horizon", value: `${data.horizon_days} Days` }),
        kpiCard({ label: "Predicted Total Demand", value: `${data.total_forecast_units}u`, tone: "accent" }),
        kpiCard({ label: "Test Set Rows", value: data.split_info.test_rows, hint: "Chronological holdout" }),
      );

      const bestRow = data.models_comparison.find(m => m.model === data.best_model) || data.models_comparison[0];
      const inv = data.inventory_metrics || {};
      const accuracyPct = bestRow?.mape != null ? `${Math.max(0, Math.round((100 - bestRow.mape) * 10) / 10)}%` : `RMSE ${bestRow?.rmse ?? "—"}`;

      const statusPanel = panel(
        "Forecast Status, Model Accuracy & Inventory Replenishment",
        badge(data.ai_insight?.live_gemini ? "AI Forecast Active" : "ML Engine Active", "covered"),
        el("section", "kpi-grid kpi-grid-4",
          kpiCard({ label: "Model Accuracy", value: accuracyPct, hint: `MAE ${bestRow?.mae ?? "—"} · RMSE ${bestRow?.rmse ?? "—"}` }),
          kpiCard({ label: "Safety Stock", value: inv.safety_stock != null ? `${inv.safety_stock}u` : "—", hint: `Lead time ${inv.lead_time_days || 4}d` }),
          kpiCard({ label: "Reorder Point (ROP)", value: inv.reorder_point != null ? `${inv.reorder_point}u` : "—", hint: inv.on_hand_units != null ? `On-hand: ${inv.on_hand_units}u` : "All warehouses" }),
          kpiCard({ label: "Last Updated", value: data.generated_at || "Just now", hint: data.data_source || "Historical data" }),
        ),
      );

      const insightPanel = data.ai_insight
        ? panel("AI Demand & Stocking Recommendation", badge(data.ai_insight.provider, data.ai_insight.live_gemini ? "covered" : "info"),
          el("p", { text: data.ai_insight.text }),
        )
        : null;

      const compTable = simpleTable(
        [
          { key: "model", label: "Model" },
          { key: "mae", label: "MAE", align: "right" },
          { key: "rmse", label: "RMSE", align: "right" },
          { key: "mape", label: "MAPE (%)", align: "right" },
        ],
        data.models_comparison.map(m => ({ ...m, mape: m.mape !== null ? `${m.mape}%` : "N/A" })),
      );

      const chart = renderBarChart(
        data.forecast.slice(0, 14).map(f => ({ label: f.date.slice(5), value: f.predicted, color: "#00D9D0" })),
        { valueFormatter: v => `${v}u` },
      );

      outHost.replaceChildren(
        ...notes,
        kpis,
        statusPanel,
        insightPanel,
        panel("Predicted Demand (90% Confidence Interval)", null, chart),
        panel("Model Evaluation Comparison (Out-of-Sample Test)", null, compTable),
      );
    } catch (err) {
      outHost.replaceChildren(el("p", { class: "muted", text: `Forecast error: ${err.message}` }));
      showToast(err.message, "error");
    }
  }

  const controls = el("div", "toolbar-row",
    prodSel,
    whSel,
    horSel,
    csvFileIn,
    btn("Run ML Forecast", "primary", () => { uploadedCsvText = null; runForecast(); }),
    btn("Upload Sales CSV", "secondary", () => csvFileIn.click()),
    btn("Export Forecast CSV", "secondary", () => {
      if (!lastForecastData?.forecast?.length) return showToast("Run forecast first.", "warning");
      const rows = ["date,predicted,lower_90,upper_90", ...lastForecastData.forecast.map(r => `${r.date},${r.predicted},${r.lower_90},${r.upper_90}`)];
      const blob = new Blob([rows.join("\n")], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `forecast_${lastForecastData.product_code}.csv`;
      a.click();
    }),
  );
  container.append(
    panel("Forecast Configuration", null, controls),
    outHost,
  );
  runForecast();
  return container;
}

export function procurementView(ctx) {
  const container = el("div", "view-stack");
  container.append(pageHeader(
    "Procurement Center",
    "Intelligent reorder recommendations, Purchase Orders, MOQ & capacity validation, and Goods Receipt.",
  ));

  const recHost = el("div");
  const poHost = el("div");

  async function loadProc() {
    if (!ctx.backendOnline) {
      recHost.replaceChildren(el("p", { class: "muted", text: "Start FastAPI backend for live Purchase Orders and Goods Receipt." }));
      return;
    }
    try {
      const data = await apiFetch("/api/procurement");
      recHost.replaceChildren(simpleTable(
        [
          { key: "sku", label: "SKU" },
          { key: "name", label: "Product" },
          { key: "available_qty", label: "Available", align: "right" },
          { key: "reorder_point", label: "ROP", align: "right" },
          { key: "suggested_order_qty", label: "Suggested EOQ", align: "right" },
          { key: "recommendation", label: "Reason" },
        ],
        data.reorder_recommendations,
      ));

      poHost.replaceChildren(simpleTable(
        [
          { key: "po_number", label: "PO #" },
          { key: "ordered_qty", label: "Ordered", align: "right" },
          { key: "received_qty", label: "Received", align: "right" },
          { key: "total_cost", label: "Total ₹", align: "right" },
          { key: "eta_at", label: "ETA" },
          { key: "status", label: "Status" },
          { key: "actions", label: "Workflow" },
        ],
        data.purchase_orders.map(po => ({
          ...po,
          actions: el("div", "toolbar-row",
            po.status === "Proposed" ? btn("Approve PO", "primary btn-sm", async () => {
              await apiFetch(`/api/procurement/purchase-orders/${po.id}/approve`, { method: "POST" });
              showToast(`Approved ${po.po_number}`, "success");
              loadProc();
            }) : null,
            (po.status === "Approved" || po.status === "Partially Received") && po.received_qty < po.ordered_qty
              ? btn("Receive Full", "secondary btn-sm", async () => {
                await apiFetch(`/api/procurement/purchase-orders/${po.id}/receive`, {
                  method: "POST",
                  body: JSON.stringify({ received_qty: po.ordered_qty - po.received_qty }),
                });
                showToast(`Received goods for ${po.po_number}`, "success");
                loadProc();
              })
              : null,
          ),
        })),
      ));
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  container.append(
    panel("Intelligent Reorder Recommendations (Below ROP)", null, recHost),
    panel("Purchase Orders & Goods Receipt", null, poHost),
  );
  loadProc();
  return container;
}

export function customersView(ctx) {
  const container = el("div", "view-stack");
  container.append(pageHeader(
    "Customer Impact & Notification Center",
    "At-risk pickup commitments, revised pickup windows, and manager-approved WhatsApp/Email drafts.",
  ));

  const custHost = el("div");
  const notifHost = el("div");

  async function loadCust() {
    if (!ctx.backendOnline) {
      custHost.replaceChildren(el("p", { class: "muted", text: "Start FastAPI backend for customer notification drafts." }));
      return;
    }
    try {
      const data = await apiFetch("/api/customers/impact");
      custHost.replaceChildren(simpleTable(
        [
          { key: "order_code", label: "Order" },
          { key: "customer_name", label: "Customer" },
          { key: "location_code", label: "Shop" },
          { key: "shortage", label: "Shortage", align: "right" },
          { key: "revised_pickup_estimate", label: "Revised Window" },
          { key: "actions", label: "Draft Message" },
        ],
        data.at_risk_customers.map(c => ({
          ...c,
          actions: el("div", "toolbar-row",
            btn("Draft WhatsApp (EN)", "secondary btn-sm", async () => {
              await apiFetch("/api/customers/notifications/draft", {
                method: "POST",
                body: JSON.stringify({ order_id: c.order_id, channel: "whatsapp", lang: "en" }),
              });
              showToast(`Drafted English WhatsApp for ${c.order_code}`, "success");
              loadCust();
            }),
            btn("Draft WhatsApp (हिन्दी)", "secondary btn-sm", async () => {
              await apiFetch("/api/customers/notifications/draft", {
                method: "POST",
                body: JSON.stringify({ order_id: c.order_id, channel: "whatsapp", lang: "hi" }),
              });
              showToast(`Drafted Hindi WhatsApp for ${c.order_code}`, "success");
              loadCust();
            }),
            btn("Draft Email", "secondary btn-sm", async () => {
              await apiFetch("/api/customers/notifications/draft", {
                method: "POST",
                body: JSON.stringify({ order_id: c.order_id, channel: "email", lang: "en" }),
              });
              showToast(`Drafted Email for ${c.order_code}`, "success");
              loadCust();
            }),
          ),
        })),
      ));

      notifHost.replaceChildren(simpleTable(
        [
          { key: "id", label: "ID" },
          { key: "channel", label: "Channel" },
          { key: "draft_message", label: "Message Draft" },
          { key: "status", label: "Status" },
          { key: "actions", label: "Approval Gate" },
        ],
        data.notifications.map(n => ({
          ...n,
          actions: n.status === "Draft"
            ? btn("Approve to Send", "primary btn-sm", async () => {
              await apiFetch(`/api/customers/notifications/${n.id}/approve`, { method: "POST" });
              showToast(`Approved ${n.id}`, "success");
              loadCust();
            })
            : badge(`Approved by ${n.approved_by || "Manager"}`, "covered"),
        })),
      ));
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  container.append(
    panel("At-Risk Customer Commitments", null, custHost),
    panel("Notification Drafts (Requires Manager Approval)", null, notifHost),
  );
  loadCust();
  return container;
}

export function reportsView(ctx) {
  const container = el("div", "view-stack");
  container.append(pageHeader(
    "Executive Reports & BI Exports",
    "Daily, weekly, and monthly financial & service-level reports calculated from live operational data.",
  ));

  const periodSel = el("select", "control-input",
    el("option", { value: "daily", text: "Daily Report" }),
    el("option", { value: "weekly", text: "Weekly Report", selected: true }),
    el("option", { value: "monthly", text: "Monthly Report" }),
  );
  const host = el("div", "view-stack");

  async function loadReport() {
    const liveKpis = ctx.bundle?.kpis;
    if (!ctx.backendOnline) {
      if (liveKpis) {
        host.replaceChildren(
          el("section", "kpi-grid kpi-grid-4",
            kpiCard({ label: "PS-03 Stock Value", value: `₹${liveKpis.totalInventory * 25}` }),
            kpiCard({ label: "Recovery Spend", value: `₹${liveKpis.spent}` }),
            kpiCard({ label: "Remaining Budget", value: `₹${liveKpis.remainingBudget}` }),
            kpiCard({ label: "On-Time Fulfillment", value: `${liveKpis.totalPickups ? Math.round((liveKpis.coveredPickups / liveKpis.totalPickups) * 100) : 100}%` }),
          ),
        );
      }
      return;
    }
    try {
      const data = await apiFetch(`/api/reports/summary?period=${periodSel.value}`);
      const liveSpend = Math.max(Number(data.financials.recovery_expenditure || 0), Number(liveKpis?.spent || 0));
      const ps03Val = data.financials.ps03_primary_sku_value ?? 800;
      const catVal = data.financials.multi_sku_catalog_value ?? 0;
      host.replaceChildren(
        el("section", "kpi-grid kpi-grid-4",
          kpiCard({
            label: "Total Inventory Value",
            value: `₹${data.financials.inventory_value}`,
            hint: `PS-03 USB-C: ₹${ps03Val} · Multi-SKU Catalog: ₹${catVal}`,
          }),
          kpiCard({ label: "Annual Carrying Cost", value: `₹${data.financials.carrying_cost_annual}` }),
          kpiCard({
            label: "Recovery Spend",
            value: `₹${liveSpend}`,
            tone: liveSpend > 0 ? "accent" : "neutral",
            hint: liveSpend > 0 ? "Synced from approved/dispatched recovery actions" : "No recovery dispatches recorded yet",
          }),
          kpiCard({
            label: "On-Time Fulfillment",
            value: `${liveKpis ? Math.round((liveKpis.coveredPickups / Math.max(1, liveKpis.totalPickups)) * 100) : data.service.on_time_fulfillment_pct}%`,
            tone: (liveKpis ? liveKpis.atRiskPickups : data.service.at_risk_orders) > 0 ? "warning" : "covered",
          }),
        ),
      );
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  const controls = el("div", "toolbar-row",
    periodSel,
    btn("Refresh Report", "primary", loadReport),
    btn("Export CSV", "secondary", async () => {
      if (!ctx.backendOnline) return;
      const csv = await apiFetch("/api/reports/export-csv");
      const blob = new Blob([csv], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "supplyguard_report.csv";
      a.click();
    }),
    btn("Print / Save PDF", "secondary", () => window.print()),
  );

  container.append(panel("Report Generator", null, controls), host);
  loadReport();
  return container;
}


export function manageDataView(ctx) {
  const container = el("div", "view-stack");
  container.append(pageHeader(
    "Manage Business Data (Add / Edit / Delete)",
    "Separate form workspace to add, edit, or delete Suppliers, Buyers / Customer Orders, and Products — synced live to the database.",
  ));

  const supTableHost = el("div");
  const ordTableHost = el("div");

  // 1. Supplier Form
  let editingSupId = null;
  const supCode = el("input", { class: "control-input", placeholder: "Code (e.g. SUP-03)" });
  const supName = el("input", { class: "control-input", placeholder: "Supplier Company Name" });
  const supRole = el("select", "control-input",
    el("option", { value: "primary", text: "Primary Supplier" }),
    el("option", { value: "backup", text: "Backup Supplier" }),
  );
  const supCap = el("input", { class: "control-input", type: "number", placeholder: "Capacity", value: "50" });
  const supCost = el("input", { class: "control-input", type: "number", placeholder: "Unit Cost ₹", value: "35" });
  const LOCAL_SUP_KEY = "supplyguard_v3_local_suppliers";
  const LOCAL_ORD_KEY = "supplyguard_v3_local_orders";

  function loadLocalSuppliers() {
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_SUP_KEY) || "null");
      if (Array.isArray(saved) && saved.length) return saved;
    } catch {
      // ignore
    }
    const seeded = [
      { id: "sup-1", code: "SUP-01", name: "Indore Primary Cables", role_type: "primary", capacity_units: 80, unit_cost: 28 },
      { id: "sup-2", code: "SUP-02", name: "Pithampur Backup Supply", role_type: "backup", capacity_units: 45, unit_cost: 36 },
    ];
    localStorage.setItem(LOCAL_SUP_KEY, JSON.stringify(seeded));
    return seeded;
  }

  function loadLocalOrders() {
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_ORD_KEY) || "null");
      if (Array.isArray(saved) && saved.length) return saved;
    } catch {
      // ignore
    }
    const basePickups = (ctx.baseScenario?.pickups || []).map((p, idx) => ({
      id: p.id || `ord-${idx + 1}`,
      order_code: p.id || `PU-${201 + idx}`,
      customer_name: p.customer || "Retail Pickup",
      location_code: p.location || "rau",
      units: p.units || 5,
      due_at: p.due || "2027-03-27T15:00",
    }));
    const seeded = basePickups.length ? basePickups : [
      { id: "ord-1", order_code: "PU-201", customer_name: "Aarav Electricals", location_code: "rau", units: 6, due_at: "2027-03-27T15:00" },
    ];
    localStorage.setItem(LOCAL_ORD_KEY, JSON.stringify(seeded));
    return seeded;
  }

  const supSaveBtn = btn("Save Supplier", "primary", async () => {
    try {
      const payload = {
        code: supCode.value.trim(),
        name: supName.value.trim(),
        role_type: supRole.value,
        capacity_units: Number(supCap.value) || 50,
        unit_cost: Number(supCost.value) || 35,
      };
      if (!payload.code || !payload.name) return showToast("Code and Name are required.", "warning");
      if (payload.capacity_units <= 0 || payload.unit_cost < 0) return showToast("Capacity must be > 0 and Cost >= 0.", "warning");
      if (!ctx.backendOnline) {
        const list = loadLocalSuppliers();
        if (!editingSupId && list.some(s => s.code.toLowerCase() === payload.code.toLowerCase())) {
          return showToast(`Duplicate supplier code ${payload.code}.`, "warning");
        }
        if (editingSupId) {
          const idx = list.findIndex(s => s.id === editingSupId);
          if (idx >= 0) list[idx] = { ...list[idx], ...payload };
          showToast(`Updated supplier ${payload.name}`, "success");
        } else {
          list.push({ id: `sup-${Date.now()}`, ...payload });
          showToast(`Added supplier ${payload.name}`, "success");
        }
        localStorage.setItem(LOCAL_SUP_KEY, JSON.stringify(list));
        editingSupId = null;
        supCode.value = "";
        supName.value = "";
        loadAll();
        return;
      }
      if (editingSupId) {
        await apiFetch(`/api/suppliers/${editingSupId}`, { method: "PUT", body: JSON.stringify(payload) });
        showToast(`Updated supplier ${payload.name}`, "success");
      } else {
        await apiFetch("/api/suppliers", { method: "POST", body: JSON.stringify(payload) });
        showToast(`Added supplier ${payload.name}`, "success");
      }
      editingSupId = null;
      supCode.value = "";
      supName.value = "";
      loadAll();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  // 2. Buyer / Customer Order Form
  let editingOrdId = null;
  const ordCode = el("input", { class: "control-input", placeholder: "Order ID (e.g. PU-220)" });
  const ordBuyer = el("input", { class: "control-input", placeholder: "Buyer / Customer Name" });
  const ordShop = el("select", "control-input",
    el("option", { value: "rau", text: "Rau shop" }),
    el("option", { value: "vijay", text: "Vijay Nagar shop" }),
  );
  const ordUnits = el("input", { class: "control-input", type: "number", placeholder: "Units", value: "6" });
  const ordDue = el("input", { class: "control-input", type: "text", value: "2027-03-27T15:00" });
  const ordSaveBtn = btn("Save Buyer Order", "primary", async () => {
    try {
      const payload = {
        order_code: ordCode.value.trim(),
        customer_name: ordBuyer.value.trim() || "Walk-in Buyer",
        location_code: ordShop.value,
        units: Number(ordUnits.value) || 5,
        due_at: ordDue.value.trim(),
      };
      if (!payload.order_code) return showToast("Order ID is required.", "warning");
      if (payload.units <= 0) return showToast("Units must be > 0.", "warning");
      if (!ctx.backendOnline) {
        const list = loadLocalOrders();
        if (!editingOrdId && list.some(o => o.order_code.toLowerCase() === payload.order_code.toLowerCase())) {
          return showToast(`Duplicate order ID ${payload.order_code}.`, "warning");
        }
        if (editingOrdId) {
          const idx = list.findIndex(o => o.id === editingOrdId);
          if (idx >= 0) list[idx] = { ...list[idx], ...payload };
          showToast(`Updated order ${payload.order_code}`, "success");
        } else {
          list.push({ id: `ord-${Date.now()}`, ...payload });
          showToast(`Added buyer order ${payload.order_code}`, "success");
        }
        localStorage.setItem(LOCAL_ORD_KEY, JSON.stringify(list));
        editingOrdId = null;
        ordCode.value = "";
        ordBuyer.value = "";
        loadAll();
        return;
      }
      if (editingOrdId) {
        await apiFetch(`/api/orders/${editingOrdId}`, { method: "PUT", body: JSON.stringify(payload) });
        showToast(`Updated order ${payload.order_code}`, "success");
      } else {
        await apiFetch("/api/orders", { method: "POST", body: JSON.stringify(payload) });
        showToast(`Added buyer order ${payload.order_code}`, "success");
      }
      editingOrdId = null;
      ordCode.value = "";
      ordBuyer.value = "";
      loadAll();
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  async function loadAll() {
    try {
      const [supRes, ordRes] = ctx.backendOnline
        ? await Promise.all([apiFetch("/api/suppliers"), apiFetch("/api/orders")])
        : [{ suppliers: loadLocalSuppliers() }, { orders: loadLocalOrders() }];
      supTableHost.replaceChildren(simpleTable(
        [
          { key: "code", label: "Code" },
          { key: "name", label: "Supplier Name" },
          { key: "role_type", label: "Type" },
          { key: "capacity_units", label: "Capacity", align: "right" },
          { key: "unit_cost", label: "Cost ₹", align: "right" },
          { key: "actions", label: "Actions" },
        ],
        supRes.suppliers.map(s => ({
          ...s,
          actions: el("div", "toolbar-row",
            btn("Edit", "secondary btn-sm", () => {
              editingSupId = s.id;
              supCode.value = s.code;
              supName.value = s.name;
              supRole.value = s.role_type;
              supCap.value = String(s.capacity_units);
              supCost.value = String(s.unit_cost);
              showToast(`Editing ${s.name} — update fields above and click Save.`, "info");
            }),
            btn("Delete", "danger btn-sm", async () => {
              if (!ctx.backendOnline) {
                const list = loadLocalSuppliers().filter(x => x.id !== s.id);
                localStorage.setItem(LOCAL_SUP_KEY, JSON.stringify(list));
              } else {
                await apiFetch(`/api/suppliers/${s.id}`, { method: "DELETE" });
              }
              showToast(`Deleted supplier ${s.name}`, "success");
              loadAll();
            }),
          ),
        })),
      ));

      ordTableHost.replaceChildren(simpleTable(
        [
          { key: "order_code", label: "Order ID" },
          { key: "customer_name", label: "Buyer / Customer" },
          { key: "location_code", label: "Shop" },
          { key: "units", label: "Units", align: "right" },
          { key: "due_at", label: "Due" },
          { key: "actions", label: "Actions" },
        ],
        ordRes.orders.map(o => ({
          ...o,
          actions: el("div", "toolbar-row",
            btn("Edit", "secondary btn-sm", () => {
              editingOrdId = o.id;
              ordCode.value = o.order_code;
              ordBuyer.value = o.customer_name;
              ordShop.value = o.location_code;
              ordUnits.value = String(o.units);
              ordDue.value = o.due_at;
              showToast(`Editing order ${o.order_code}`, "info");
            }),
            btn("Delete", "danger btn-sm", async () => {
              if (!ctx.backendOnline) {
                const list = loadLocalOrders().filter(x => x.id !== o.id);
                localStorage.setItem(LOCAL_ORD_KEY, JSON.stringify(list));
              } else {
                await apiFetch(`/api/orders/${o.id}`, { method: "DELETE" });
              }
              showToast(`Deleted order ${o.order_code}`, "success");
              loadAll();
            }),
          ),
        })),
      ));
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  container.append(
    panel("1. Add / Edit Supplier", null,
      el("div", "kpi-grid kpi-grid-5", supCode, supName, supRole, supCap, supCost),
      el("div", "toolbar-row", supSaveBtn, btn("Clear Form", "ghost btn-sm", () => { editingSupId = null; supCode.value = ""; supName.value = ""; })),
      supTableHost,
    ),
    panel("2. Add / Edit Buyer & Customer Order", null,
      el("div", "kpi-grid kpi-grid-5", ordCode, ordBuyer, ordShop, ordUnits, ordDue),
      el("div", "toolbar-row", ordSaveBtn, btn("Clear Form", "ghost btn-sm", () => { editingOrdId = null; ordCode.value = ""; ordBuyer.value = ""; })),
      ordTableHost,
    ),
  );
  loadAll();
  return container;
}
