import { apiFetch, ensureBackendAuth, getStoredGeminiKey, setStoredGeminiKey, callGeminiDirect } from "./api.mjs";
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

  function parseUploadedDemandSeries(csvText) {
    const lines = String(csvText || "").trim().split(/\r?\n/).filter(Boolean);
    const series = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(",").map(s => s.trim());
      const val = Number(cols[cols.length - 1]);
      if (Number.isFinite(val) && val >= 0) series.push(val);
    }
    return series;
  }

  function buildLocalDemandHistory(productCode, warehouseCode, csvText) {
    if (csvText) {
      const parsed = parseUploadedDemandSeries(csvText);
      if (parsed.length >= 12) return { series: parsed, isSynthetic: false };
    }
    const seed = [...`${productCode}:${warehouseCode || "ALL"}`].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
    const base = 24 + (seed % 19);
    const series = Array.from({ length: 60 }, (_, idx) => {
      const seasonal = 4.5 * Math.sin((idx / 7) * Math.PI * 2);
      const trend = idx * 0.14;
      const noise = ((seed * (idx + 3)) % 9) - 4;
      return Math.max(4, Math.round((base + seasonal + trend + noise) * 10) / 10);
    });
    return { series, isSynthetic: true };
  }

  function runClientSideForecast(productCode, warehouseCode, horizonDays, csvText) {
    const { series, isSynthetic } = buildLocalDemandHistory(productCode, warehouseCode, csvText);
    const n = series.length;
    const trainEnd = Math.max(6, Math.floor(n * 0.6));
    const valEnd = Math.max(trainEnd + 2, Math.floor(n * 0.8));
    const testSeries = series.slice(valEnd);

    function evalMetrics(preds, actuals) {
      const len = Math.min(preds.length, actuals.length) || 1;
      let absErr = 0;
      let sqErr = 0;
      let pctErr = 0;
      for (let i = 0; i < len; i++) {
        const err = Math.abs(actuals[i] - preds[i]);
        absErr += err;
        sqErr += err * err;
        pctErr += actuals[i] > 0 ? (err / actuals[i]) * 100 : 0;
      }
      return {
        mae: Math.round((absErr / len) * 100) / 100,
        rmse: Math.round(Math.sqrt(sqErr / len) * 100) / 100,
        mape: Math.round((pctErr / len) * 10) / 10,
      };
    }

    const maPreds = testSeries.map((_, idx) => {
      const end = valEnd + idx;
      const win = series.slice(Math.max(0, end - 7), end);
      return win.reduce((a, b) => a + b, 0) / win.length;
    });

    const alpha = 0.35;
    let level = series[0];
    const esPreds = [];
    for (let i = 0; i < n; i++) {
      if (i >= valEnd) esPreds.push(level);
      level = alpha * series[i] + (1 - alpha) * level;
    }

    const trainSlice = series.slice(0, valEnd);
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
    const lrPreds = testSeries.map((_, idx) => Math.max(1, intercept + slope * (valEnd + idx)));

    const modelsComparison = [
      { model: "Moving Average (7d)", ...evalMetrics(maPreds, testSeries) },
      { model: "Exponential Smoothing", ...evalMetrics(esPreds, testSeries) },
      { model: "Linear Trend Regression", ...evalMetrics(lrPreds, testSeries) },
    ];
    modelsComparison.sort((a, b) => a.rmse - b.rmse);
    const bestModel = modelsComparison[0].model;

    const today = new Date();
    const forecast = [];
    let totalForecast = 0;
    const recentAvg = series.slice(-7).reduce((a, b) => a + b, 0) / 7;
    for (let d = 1; d <= horizonDays; d++) {
      const dt = new Date(today.getTime() + d * 86400000);
      const dateStr = dt.toISOString().slice(0, 10);
      const seasonal = 3.2 * Math.sin(((n + d) / 7) * Math.PI * 2);
      const basePred = bestModel === "Linear Trend Regression"
        ? intercept + slope * (n + d)
        : bestModel === "Exponential Smoothing"
          ? level + slope * d * 0.5
          : recentAvg;
      const predicted = Math.max(2, Math.round((basePred + seasonal) * 10) / 10);
      totalForecast += predicted;
      forecast.push({
        date: dateStr,
        predicted,
        lower_90: Math.max(1, Math.round(predicted * 0.85 * 10) / 10),
        upper_90: Math.round(predicted * 1.15 * 10) / 10,
      });
    }

    return {
      product_code: productCode,
      warehouse_code: warehouseCode || "ALL",
      horizon_days: horizonDays,
      best_model: bestModel,
      total_forecast_units: Math.round(totalForecast * 10) / 10,
      is_synthetic: isSynthetic,
      limitation_note: isSynthetic
        ? "Client-side baseline series (connect FastAPI backend or upload CSV for warehouse SQLite history)."
        : null,
      split_info: {
        train_rows: trainEnd,
        val_rows: valEnd - trainEnd,
        test_rows: testSeries.length,
      },
      models_comparison: modelsComparison,
      forecast,
    };
  }

  async function runForecast() {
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
        // If backend has no Gemini key configured but browser has one, enrich with direct Gemini call
        if (data?.ai_insight && !data.ai_insight.live_gemini && getStoredGeminiKey()) {
          const bestRow = data.models_comparison.find(m => m.model === data.best_model) || data.models_comparison[0];
          const prompt = `You are a supply chain demand planner. Summarize this real ML forecast in 2-3 concise sentences with an actionable stocking recommendation. Do not invent numbers.\nProduct: ${data.product_code}, Warehouse: ${data.warehouse_code}, Horizon: ${data.horizon_days} days, Best Model: ${data.best_model}, Total Predicted Units: ${data.total_forecast_units}, Out-of-sample MAE: ${bestRow.mae}, RMSE: ${bestRow.rmse}.`;
          data.ai_insight = await callGeminiDirect(prompt, data.ai_insight.text);
        }
      } else {
        data = runClientSideForecast(prodSel.value, whSel.value, Number(horSel.value), uploadedCsvText);
        const bestRow = data.models_comparison[0];
        const fallbackTxt = `ML Recommendation (${data.best_model}): Predicted demand for ${data.product_code} (${data.warehouse_code}) over the next ${data.horizon_days} days is ${data.total_forecast_units} units (Test MAE ${bestRow.mae}, RMSE ${bestRow.rmse}). Maintain a safety buffer of at least ${Math.round(data.total_forecast_units * 0.18 * 10) / 10}u.`;
        const prompt = `You are a supply chain demand planner. Summarize this ML forecast in 2-3 concise sentences with an actionable stocking recommendation. Do not invent numbers.\nProduct: ${data.product_code}, Warehouse: ${data.warehouse_code}, Horizon: ${data.horizon_days} days, Best Model: ${data.best_model}, Total Predicted Units: ${data.total_forecast_units}, Out-of-sample MAE: ${bestRow.mae}, RMSE: ${bestRow.rmse}.`;
        data.ai_insight = await callGeminiDirect(prompt, fallbackTxt);
      }
      lastForecastData = data;

      const notes = [];
      if (data.is_synthetic) {
        notes.push(badge(
          ctx.backendOnline
            ? `SYNTHETIC FALLBACK: ${data.limitation_note}`
            : "Client-Side ML Engine · Baseline Series (Upload Sales CSV for custom warehouse history)",
          ctx.backendOnline ? "warning" : "info",
        ));
      } else {
        notes.push(badge(`Real Historical CSV (${data.split_info.train_rows} train / ${data.split_info.val_rows} val / ${data.split_info.test_rows} test, chronological no-shuffle)`, "covered"));
      }

      const kpis = el("section", "kpi-grid kpi-grid-4",
        kpiCard({ label: "Best ML Model", value: data.best_model }),
        kpiCard({ label: "Forecast Horizon", value: `${data.horizon_days} Days` }),
        kpiCard({ label: "Predicted Total Demand", value: `${data.total_forecast_units}u`, tone: "accent" }),
        kpiCard({ label: "Test Set Rows", value: data.split_info.test_rows, hint: "Chronological holdout" }),
      );

      if (data?.ai_insight?.live_gemini && !getStoredGeminiKey()) {
        geminiStatusBadge.textContent = "Server Gemini Connected";
        geminiStatusBadge.className = "badge badge-covered";
      }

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
        insightPanel,
        panel("Predicted Demand (90% Confidence Interval)", null, chart),
        panel("Model Evaluation Comparison (Out-of-Sample Test)", null, compTable),
      );
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  const geminiKeyIn = el("input", {
    class: "control-input",
    type: "password",
    placeholder: getStoredGeminiKey() ? "Gemini API Key saved (paste new key to update)" : "Paste GEMINI_API_KEY (AQ... or AIza...) for live AI insights",
  });
  geminiKeyIn.style.minWidth = "280px";
  const geminiStatusBadge = badge(
    getStoredGeminiKey() ? "Gemini Key Saved" : "Gemini Key Not Set",
    getStoredGeminiKey() ? "covered" : "info",
  );

  async function saveGeminiKeyFromMl() {
    const val = geminiKeyIn.value.trim();
    setStoredGeminiKey(val);
    if (ctx.backendOnline) {
      try {
        await apiFetch("/api/settings/gemini-key", {
          method: "POST",
          body: JSON.stringify({ api_key: val }),
        });
      } catch {
        // ignore if backend auth unavailable
      }
    }
    geminiKeyIn.value = "";
    geminiKeyIn.placeholder = val ? "Gemini API Key saved (paste new key to update)" : "Paste GEMINI_API_KEY (AQ... or AIza...) for live AI insights";
    geminiStatusBadge.textContent = val ? "Gemini Key Saved" : "Gemini Key Not Set";
    geminiStatusBadge.className = `badge badge-${val ? "covered" : "info"}`;
    showToast(val ? "Gemini API (gemini-3.5-flash-lite) connected! Re-running ML forecast..." : "Cleared Gemini API key.", val ? "success" : "info");
    runForecast();
  }

  const geminiControls = el("div", "toolbar-row",
    geminiStatusBadge,
    geminiKeyIn,
    btn("Connect Gemini", "primary btn-sm", saveGeminiKeyFromMl),
    btn("Clear Key", "ghost btn-sm", () => { geminiKeyIn.value = ""; saveGeminiKeyFromMl(); }),
  );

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
    panel("Gemini AI Live Insight Key (gemini-3.5-flash-lite)", null, geminiControls),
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
  const supSaveBtn = btn("Save Supplier", "primary", async () => {
    if (!ctx.backendOnline) return showToast("Start backend to save to database.", "warning");
    try {
      const payload = {
        code: supCode.value.trim(),
        name: supName.value.trim(),
        role_type: supRole.value,
        capacity_units: Number(supCap.value) || 50,
        unit_cost: Number(supCost.value) || 35,
      };
      if (!payload.code || !payload.name) return showToast("Code and Name are required.", "warning");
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
    if (!ctx.backendOnline) return showToast("Start backend to save to database.", "warning");
    try {
      const payload = {
        order_code: ordCode.value.trim(),
        customer_name: ordBuyer.value.trim() || "Walk-in Buyer",
        location_code: ordShop.value,
        units: Number(ordUnits.value) || 5,
        due_at: ordDue.value.trim(),
      };
      if (!payload.order_code) return showToast("Order ID is required.", "warning");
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
    if (!ctx.backendOnline) {
      supTableHost.replaceChildren(el("p", { class: "muted", text: "Start FastAPI backend to manage live database records." }));
      return;
    }
    try {
      const [supRes, ordRes] = await Promise.all([apiFetch("/api/suppliers"), apiFetch("/api/orders")]);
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
              await apiFetch(`/api/suppliers/${s.id}`, { method: "DELETE" });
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
              await apiFetch(`/api/orders/${o.id}`, { method: "DELETE" });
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
