import { apiFetch } from "./api.mjs";
import { renderBarChart } from "./charts.mjs";
import { el, btn, badge, panel, kpiCard, pageHeader, simpleTable, showToast } from "./ui.mjs";

export function digitalTwinView(ctx) {
  const { scenario, state, bundle } = ctx;
  const container = el("div", "view-stack");
  const header = pageHeader(
    "Supply Chain Digital Twin",
    "Interactive network topology showing suppliers, warehouses, retail shops, routes, and disruption propagation.",
  );
  container.append(header);

  const controls = el("div", "toolbar-row");
  let selectedSup = "";
  let zoom = 1.0;

  const supSelect = el("select", "control-input");
  supSelect.append(el("option", { value: "", text: "Active Scenario Supplier" }));
  supSelect.append(el("option", { value: "org-electrical-central", text: scenario.supplier + " (Primary)" }));
  supSelect.append(el("option", { value: "org-electrical-palasia", text: "Palasia Electrical Wholesale (Backup)" }));
  supSelect.onchange = () => {
    selectedSup = supSelect.value;
    loadTwin();
  };

  const zoomInBtn = btn("Zoom +", "secondary btn-sm", () => {
    zoom = Math.min(1.5, zoom + 0.15);
    const svg = graphHost.querySelector("svg");
    if (svg) svg.style.transform = `scale(${zoom})`;
  });
  const zoomOutBtn = btn("Zoom -", "secondary btn-sm", () => {
    zoom = Math.max(0.7, zoom - 0.15);
    const svg = graphHost.querySelector("svg");
    if (svg) svg.style.transform = `scale(${zoom})`;
  });
  controls.append(supSelect, zoomInBtn, zoomOutBtn);

  const summaryRow = el("section", "kpi-grid kpi-grid-4");
  const graphHost = el("div", "twin-svg-host");
  graphHost.style.overflow = "auto";
  graphHost.style.minHeight = "440px";
  graphHost.style.background = "var(--navy-950)";
  graphHost.style.borderRadius = "10px";
  graphHost.style.padding = "12px";

  function renderOfflineTwin() {
    const kpis = bundle.kpis;
    summaryRow.replaceChildren(
      kpiCard({ label: "Disruption Status", value: kpis.disruption.active ? "DISRUPTED" : "NORMAL", tone: kpis.disruption.active ? "risk" : "covered" }),
      kpiCard({ label: "Affected Orders", value: kpis.atRiskPickups, tone: kpis.atRiskPickups > 0 ? "risk" : "covered" }),
      kpiCard({ label: "Affected Shops", value: kpis.affectedShopIds.length }),
      kpiCard({ label: "Earliest Impact", value: kpis.firstShortage ? kpis.firstShortage.due.slice(5, 16) : "None" }),
    );
    graphHost.innerHTML = `<div style="color:#cbd5e1;padding:24px;">Digital Twin connected to local scenario: ${scenario.locations.length} locations, ${scenario.orders.length} orders, ${scenario.quotes.length} recovery routes. Start FastAPI backend for full interactive network propagation.</div>`;
  }

  async function loadTwin() {
    if (!ctx.backendOnline) {
      renderOfflineTwin();
      return;
    }
    try {
      const q = selectedSup ? `?selected_supplier_id=${encodeURIComponent(selectedSup)}` : "";
      const data = await apiFetch(`/api/digital-twin${q}`);
      summaryRow.replaceChildren(
        kpiCard({ label: "Network Status", value: data.disruption_active ? "DISRUPTED" : "HEALTHY", tone: data.disruption_active ? "risk" : "covered" }),
        kpiCard({ label: "Affected Orders", value: data.affected_orders.length, tone: data.affected_orders.length > 0 ? "risk" : "covered", hint: data.affected_orders.join(", ") || "None" }),
        kpiCard({ label: "Affected Shops", value: data.affected_shops.length, hint: data.affected_shops.join(", ") || "None" }),
        kpiCard({ label: "Earliest Deadline", value: data.earliest_impacted_deadline ? data.earliest_impacted_deadline.replace("T", " ") : "None" }),
      );

      const nodeMap = Object.fromEntries(data.nodes.map(n => [n.id, n]));
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("viewBox", "0 0 1120 540");
      svg.setAttribute("width", "100%");
      svg.setAttribute("height", "480");
      svg.style.transformOrigin = "top left";
      svg.style.transition = "transform 0.2s ease";

      for (const edge of data.edges) {
        const a = nodeMap[edge.from];
        const b = nodeMap[edge.to];
        if (!a || !b) continue;
        const line = document.createElementNS(svgNS, "line");
        line.setAttribute("x1", a.x + 90);
        line.setAttribute("y1", a.y + 24);
        line.setAttribute("x2", b.x);
        line.setAttribute("y2", b.y + 24);
        const color = edge.status === "disrupted" ? "#FF6B78" : edge.status === "at_risk" ? "#F5B84B" : edge.status === "recovery" ? "#16D9D2" : "#16D9D2";
        line.setAttribute("stroke", color);
        line.setAttribute("stroke-width", edge.status === "disrupted" ? "3" : "2");
        if (edge.status === "disrupted" || edge.status === "recovery") line.setAttribute("stroke-dasharray", "6 4");
        svg.appendChild(line);
      }

      for (const n of data.nodes) {
        const g = document.createElementNS(svgNS, "g");
        const rect = document.createElementNS(svgNS, "rect");
        rect.setAttribute("x", n.x);
        rect.setAttribute("y", n.y);
        rect.setAttribute("width", "185");
        rect.setAttribute("height", "48");
        rect.setAttribute("rx", "8");
        const fill = n.status === "disrupted" || n.status === "at_risk" ? "rgba(255, 107, 120, 0.16)" : "rgba(20, 28, 40, 0.85)";
        const stroke = n.status === "disrupted" || n.status === "at_risk" ? "#FF6B78" : "#16D9D2";
        rect.setAttribute("fill", fill);
        rect.setAttribute("stroke", stroke);
        rect.setAttribute("stroke-width", "1.5");
        g.appendChild(rect);

        const t1 = document.createElementNS(svgNS, "text");
        t1.setAttribute("x", n.x + 10);
        t1.setAttribute("y", n.y + 20);
        t1.setAttribute("fill", "#f8fafc");
        t1.setAttribute("font-size", "12");
        t1.setAttribute("font-weight", "600");
        t1.textContent = n.label.slice(0, 24);
        g.appendChild(t1);

        const t2 = document.createElementNS(svgNS, "text");
        t2.setAttribute("x", n.x + 10);
        t2.setAttribute("y", n.y + 37);
        t2.setAttribute("fill", "#94a3b8");
        t2.setAttribute("font-size", "10");
        t2.textContent = n.meta;
        g.appendChild(t2);

        svg.appendChild(g);
      }
      graphHost.replaceChildren(svg);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  container.append(summaryRow, panel("Interactive Network Topology & Disruption Propagation", null, controls, graphHost));
  loadTwin();
  return container;
}

export function monteCarloView(ctx) {
  const container = el("div", "view-stack");
  container.append(pageHeader(
    "Monte Carlo Disruption Simulator",
    "Probabilistic risk engine running 500–2,000 reproducible disruption scenarios (isolated from live inventory).",
  ));

  const nInput = el("input", { class: "control-input", type: "number", value: "500", min: "100", max: "2000", step: "100" });
  const seedInput = el("input", { class: "control-input", type: "number", value: "42" });
  const failInput = el("input", { class: "control-input", type: "number", value: "0.65", min: "0", max: "1", step: "0.05" });
  const demInput = el("input", { class: "control-input", type: "number", value: "0.15", min: "0", max: "0.5", step: "0.05" });

  const resultsHost = el("div", "view-stack");

  async function runSim() {
    if (!ctx.backendOnline) {
      showToast("Start FastAPI backend to run NumPy Monte Carlo simulation.", "warning");
      return;
    }
    try {
      const data = await apiFetch("/api/monte-carlo/run", {
        method: "POST",
        body: JSON.stringify({
          num_scenarios: Number(nInput.value) || 500,
          seed: Number(seedInput.value) || 42,
          supplier_failure_prob: Number(failInput.value) || 0.65,
          demand_cv: Number(demInput.value) || 0.15,
        }),
      });
      const m = data.metrics;
      const kpis = el(
        "section",
        "kpi-grid kpi-grid-4",
        kpiCard({ label: "Stockout Probability", value: `${m.stockout_probability_pct}%`, tone: m.stockout_probability_pct > 50 ? "risk" : "warning" }),
        kpiCard({ label: "Save All Commitments", value: `${m.prob_save_all_commitments_pct}%`, tone: "covered" }),
        kpiCard({ label: "Expected Recovery Cost", value: `₹${m.expected_recovery_cost}`, hint: `Median ₹${m.median_cost}` }),
        kpiCard({ label: "Expected Service Level", value: `${m.expected_service_level_pct}%`, hint: `90% CI: ${m.ci_90_service_level[0]}%–${m.ci_90_service_level[1]}%` }),
      );

      const chart = renderBarChart(
        data.cost_histogram.map(h => ({ label: h.range, value: h.count, color: "#16D9D2" })),
        { valueFormatter: v => `${v} runs` },
      );

      const intervals = simpleTable(
        [
          { key: "metric", label: "Probabilistic Metric" },
          { key: "val", label: "Simulated Value", align: "right" },
        ],
        [
          { metric: "Scenarios Executed (Reproducible Seed)", val: `${data.num_scenarios} (seed=${data.seed})` },
          { metric: "Best-Case Recovery Cost", val: `₹${m.best_case_cost}` },
          { metric: "Median Recovery Cost", val: `₹${m.median_cost}` },
          { metric: "Worst-Case Recovery Cost", val: `₹${m.worst_case_cost}` },
          { metric: "90% Cost Uncertainty Interval", val: `₹${m.ci_90_cost[0]} – ₹${m.ci_90_cost[1]}` },
          { metric: "95% Cost Uncertainty Interval", val: `₹${m.ci_95_cost[0]} – ₹${m.ci_95_cost[1]}` },
          { metric: "Expected Late Orders", val: `${m.expected_late_orders}` },
        ],
      );

      resultsHost.replaceChildren(
        badge("SIMULATED PROBABILISTIC OUTPUT · ISOLATED FROM LIVE LEDGER", "warning"),
        kpis,
        panel("Recovery Cost Distribution Histogram", null, chart),
        panel("Uncertainty Intervals & Summary", null, intervals),
      );
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  const runBtn = btn("Run Monte Carlo Simulation", "primary", runSim);
  const formGrid = el("div", "kpi-grid kpi-grid-5",
    el("label", "field-label", "Scenarios (500–2000)", nInput),
    el("label", "field-label", "Random Seed", seedInput),
    el("label", "field-label", "Supplier Failure Prob", failInput),
    el("label", "field-label", "Demand Volatility (CV)", demInput),
    el("div", { style: "display:flex;align-items:flex-end;" }, runBtn),
  );

  container.append(panel("Simulation Parameters", null, formGrid), resultsHost);
  if (ctx.backendOnline) runSim();
  return container;
}

export function agentsCommandView(ctx) {
  const container = el("div", "view-stack");
  let attachedFile = null;

  const clearBtn = btn("Clear Chat", "secondary btn-sm", () => {
    chatMessages.replaceChildren(
      makeBubble("ai", "Hello! Ask me anything about your suppliers, dispatches, inventory, at-risk orders, or recovery plans — or attach any CSV, JSON, or text file to extract its full details."),
    );
  });

  container.append(pageHeader(
    "Stock Switch AI Chatbot",
    "Ask questions about your suppliers, dispatches, inventory, or upload any file (CSV, JSON, TXT) to extract full details.",
    clearBtn,
  ));

  function makeBubble(role, text, meta = "") {
    const bubble = el("div", "alert-item " + (role === "user" ? "tone-covered" : "tone-warning"));
    bubble.style.whiteSpace = "pre-wrap";
    bubble.style.alignSelf = role === "user" ? "flex-end" : "flex-start";
    bubble.style.maxWidth = "92%";
    bubble.append(
      el("strong", { style: "display:block;font-size:11px;margin-bottom:4px;", text: role === "user" ? "You" : "Stock Switch AI" }),
      el("div", { text }),
      meta ? el("small", { class: "muted", style: "display:block;margin-top:6px;", text: meta }) : null,
    );
    return bubble;
  }

  const chatMessages = el("div", "view-stack");
  chatMessages.style.maxHeight = "440px";
  chatMessages.style.overflowY = "auto";
  chatMessages.style.padding = "4px";
  chatMessages.append(
    makeBubble("ai", "Hello! Ask me anything about your suppliers, dispatches, inventory, at-risk orders, or recovery plans — or attach any CSV, JSON, or text file to extract its full details."),
  );

  const filePill = el("span", "badge badge-info");
  filePill.hidden = true;

  const fileInput = el("input", { type: "file", accept: "*/*" });
  fileInput.hidden = true;
  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const isBinary = /\.(xlsx|xlsm|xls|pdf|doc|docx)$/i.test(f.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (isBinary) {
        const b64 = String(reader.result || "").split(",")[1] || "";
        attachedFile = { name: f.name, text: null, b64, size: f.size };
      } else {
        attachedFile = { name: f.name, text: String(reader.result || ""), b64: null, size: f.size };
      }
      filePill.textContent = `Attached: ${f.name} (${Math.max(0.1, Math.round(f.size / 102.4) / 10)} KB) ✕`;
      filePill.hidden = false;
      filePill.style.cursor = "pointer";
    };
    if (isBinary) reader.readAsDataURL(f);
    else reader.readAsText(f);
  });
  filePill.addEventListener("click", () => {
    attachedFile = null;
    fileInput.value = "";
    filePill.hidden = true;
  });

  const chatInput = el("input", {
    class: "control-input",
    type: "text",
    style: "flex:1;min-width:240px;",
    placeholder: "Ask about suppliers, dispatches, orders, inventory, or upload a file...",
  });
  chatInput.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendChat();
    }
  });

  function localFallbackAnswer(q, fileObj) {
    const kpis = ctx.bundle?.kpis;
    const ql = (q || "").toLowerCase();
    const parts = [];
    if (fileObj) {
      const lines = fileObj.text.split(/\r?\n/).filter(Boolean);
      parts.push(`File: ${fileObj.name} (${lines.length} lines, ${fileObj.text.length} chars)\nPreview:\n${lines.slice(0, 5).join("\n")}`);
    }
    if (ql.includes("supplier")) {
      parts.push(`Primary Supplier: ${ctx.scenario.supplier} (${kpis?.disruption?.active ? "DISRUPTED" : "Active"})\nBackup: Palasia Electrical Wholesale (24u cap, ₹40/u)`);
    } else if (ql.includes("dispatch") || ql.includes("route")) {
      const disp = ctx.state.dispatches || [];
      parts.push(disp.length ? `Active Dispatches (${disp.length}):\n` + disp.map(d => `- ${d.id}: ${d.units}u ${d.source} -> ${d.location} (₹${d.cost})`).join("\n") : "No dispatches recorded yet.");
    } else if (ql.includes("order") || ql.includes("risk")) {
      const risk = (kpis?.board || []).filter(o => o.atRisk);
      parts.push(risk.length ? `At-Risk Orders (${risk.length}): ` + risk.map(o => `${o.id} (short ${o.shortage}u)`).join(", ") : "All 6/6 pickup orders are covered.");
    } else if (!parts.length) {
      parts.push(`Snapshot: ${kpis?.atRiskPickups ?? 0} orders at risk, ₹${kpis?.remainingBudget ?? 1200} budget left, ${ctx.state.dispatches?.length || 0} active dispatches.`);
    }
    return parts.join("\n\n");
  }

  async function sendChat() {
    const q = chatInput.value.trim();
    if (!q && !attachedFile) return;

    const userLabel = attachedFile ? `${q || "Analyze uploaded file"} [File: ${attachedFile.name}]` : q;
    chatMessages.append(makeBubble("user", userLabel));
    chatInput.value = "";
    const fileToSend = attachedFile;
    attachedFile = null;
    fileInput.value = "";
    filePill.hidden = true;

    try {
      if (ctx.backendOnline) {
        const res = await apiFetch("/api/agents/chat", {
          method: "POST",
          body: JSON.stringify({
            question: q,
            file_name: fileToSend?.name || null,
            file_text: fileToSend?.text || null,
            file_b64: fileToSend?.b64 || null,
          }),
        });
        chatMessages.append(makeBubble("ai", res.answer, `Grounded in live data · ${res.grounded_in?.at_risk_orders ?? 0} at-risk orders`));
      } else {
        chatMessages.append(makeBubble("ai", localFallbackAnswer(q, fileToSend), "Offline local mode"));
      }
    } catch (err) {
      chatMessages.append(makeBubble("ai", localFallbackAnswer(q, fileToSend), `Fallback (${err.message})`));
    }
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  const quickQuestions = [
    "Show my suppliers & risk",
    "What dispatches are active?",
    "Which orders are at risk?",
    "Summarize my inventory",
    "Which recovery plan is best?",
  ];

  const quickRow = el("div", "toolbar-row",
    ...quickQuestions.map(q => btn(q, "secondary btn-sm", () => {
      chatInput.value = q;
      sendChat();
    })),
  );

  const attachBtn = btn("📎 Upload File", "secondary", () => fileInput.click());
  const sendBtn = btn("Send", "primary", sendChat);
  const inputRow = el("div", "toolbar-row", fileInput, attachBtn, chatInput, sendBtn);

  container.append(
    panel("Interactive Business & File Chatbot", null, quickRow, chatMessages, filePill, inputRow),
  );
  return container;
}


export function initNexoraMiniWidget(getCtx) {
  const launcher = document.getElementById("nexora-launcher");
  const widget = document.getElementById("nexora-widget");
  const closeBtn = document.getElementById("nexora-close");
  const messagesEl = document.getElementById("nexora-messages");
  const quickEl = document.getElementById("nexora-quick");
  const filePill = document.getElementById("nexora-file-pill");
  const fileInput = document.getElementById("nexora-file-input");
  const attachBtn = document.getElementById("nexora-attach-btn");
  const inputEl = document.getElementById("nexora-input");
  const sendBtn = document.getElementById("nexora-send-btn");
  if (!launcher || !widget || !messagesEl) return;

  let attached = null;

  function addBubble(role, text) {
    const b = el("div", "alert-item " + (role === "user" ? "tone-covered" : "tone-warning"));
    b.style.whiteSpace = "pre-wrap";
    b.style.fontSize = "12px";
    b.append(
      el("strong", { style: "display:block;font-size:10px;margin-bottom:2px;", text: role === "user" ? "You" : "Nexora AI" }),
      el("div", { text }),
    );
    messagesEl.append(b);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  addBubble("ai", "Hi! I'm Nexora AI. Ask about suppliers, dispatches, orders, or attach any file (Excel, PDF, CSV, JSON, TXT).");

  launcher.addEventListener("click", () => {
    widget.hidden = !widget.hidden;
    if (!widget.hidden) inputEl?.focus();
  });
  closeBtn?.addEventListener("click", () => {
    widget.hidden = true;
  });

  attachBtn?.addEventListener("click", () => fileInput?.click());
  fileInput?.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const isBinary = /\.(xlsx|xlsm|xls|pdf|doc|docx)$/i.test(f.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (isBinary) {
        attached = { name: f.name, text: null, b64: String(reader.result || "").split(",")[1] || "" };
      } else {
        attached = { name: f.name, text: String(reader.result || ""), b64: null };
      }
      if (filePill) {
        filePill.textContent = `📎 ${f.name} ✕`;
        filePill.hidden = false;
      }
    };
    if (isBinary) reader.readAsDataURL(f);
    else reader.readAsText(f);
  });

  filePill?.addEventListener("click", () => {
    attached = null;
    if (fileInput) fileInput.value = "";
    filePill.hidden = true;
  });

  async function send() {
    const q = inputEl?.value?.trim() || "";
    if (!q && !attached) return;
    const fObj = attached;
    addBubble("user", fObj ? `${q || "Analyze file"} [${fObj.name}]` : q);
    if (inputEl) inputEl.value = "";
    attached = null;
    if (fileInput) fileInput.value = "";
    if (filePill) filePill.hidden = true;

    const ctx = getCtx();
    try {
      if (ctx?.backendOnline) {
        const res = await apiFetch("/api/agents/chat", {
          method: "POST",
          body: JSON.stringify({
            question: q,
            file_name: fObj?.name || null,
            file_text: fObj?.text || null,
            file_b64: fObj?.b64 || null,
          }),
        });
        addBubble("ai", res.answer);
      } else {
        const kpis = ctx?.bundle?.kpis;
        addBubble("ai", fObj
          ? `File received: ${fObj.name}. Start FastAPI backend for full Excel/PDF extraction.`
          : `Live Summary: ${kpis?.atRiskPickups ?? 0} orders at risk, ₹${kpis?.remainingBudget ?? 1200} budget left.`);
      }
    } catch (err) {
      addBubble("ai", `Error: ${err.message}`);
    }
  }

  sendBtn?.addEventListener("click", send);
  inputEl?.addEventListener("keydown", e => {
    if (e.key === "Enter") {
      e.preventDefault();
      send();
    }
  });

  if (quickEl) {
    for (const label of ["Suppliers", "Dispatches", "At-Risk Orders"]) {
      quickEl.append(btn(label, "secondary btn-sm", () => {
        if (inputEl) inputEl.value = `Show ${label}`;
        send();
      }));
    }
  }
}
