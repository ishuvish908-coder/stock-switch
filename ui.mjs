import { timelineDays } from "./operations.mjs";

const timeZone = "Asia/Kolkata";
const fmtDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone });
const fmtDateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone,
});
const fmtDay = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone });
const fmtMoney = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const fmtStamp = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone,
});

export function localDate(value) {
  if (!value) return new Date();
  return new Date((value.includes("T") ? value : value + "T00:00") + "+05:30");
}

export function when(value) {
  return value ? fmtDateTime.format(localDate(value)) : "—";
}

export function shortDate(value) {
  return value ? fmtDate.format(localDate(value)) : "—";
}

export function formatIsoTimestamp(iso) {
  if (!iso) return "—";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? String(iso) : fmtStamp.format(parsed);
}

export function money(value) {
  return fmtMoney.format(Number(value || 0));
}

export function addDaysIso(dateStr, deltaDays) {
  const ms = Date.parse(dateStr + "T00:00Z");
  if (!Number.isFinite(ms)) return dateStr;
  return new Date(ms + Number(deltaDays) * 86_400_000).toISOString().slice(0, 10);
}

export function el(tag, className = "", ...children) {
  const node = document.createElement(tag);
  if (typeof className === "string" && className) {
    node.className = className;
  } else if (className && typeof className === "object" && !(className instanceof Node)) {
    for (const [k, v] of Object.entries(className)) {
      if (k === "text") node.textContent = v;
      else if (k === "class") node.className = v;
      else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) {
      node.append(child);
    }
  }
  return node;
}

export function simpleTable(columns, items, ariaLabel = "Data table") {
  const rows = items.map(item =>
    el(
      "tr",
      "",
      ...columns.map(col => {
        const val = item[col.key];
        const td = el("td", col.align ? "align-" + col.align : "");
        if (val instanceof Node) td.append(val);
        else td.textContent = val !== undefined && val !== null ? String(val) : "—";
        return td;
      }),
    ),
  );
  return dataTable(columns, rows, "", ariaLabel);
}

export function btn(label, variant = "secondary", onClick = null) {
  const control = el("button", "btn btn-" + variant, label);
  control.type = "button";
  if (onClick) control.addEventListener("click", onClick);
  return control;
}

export function badge(label, tone = "neutral") {
  return el("span", "badge badge-" + tone, label);
}

export function pickupStatusBadge(order) {
  return order.atRisk
    ? badge("Short " + (order.units - order.available) + "u", "risk")
    : badge("Covered", "covered");
}

export function panel(title, subtitleOrRight = null, ...children) {
  let headerRight = null;
  let subtitle = null;
  if (typeof subtitleOrRight === "string") {
    subtitle = subtitleOrRight;
  } else if (subtitleOrRight) {
    headerRight = subtitleOrRight;
  }

  const head = el(
    "div",
    "panel-head",
    el("div", "panel-head-text", el("h2", "panel-title", title), subtitle ? el("p", "panel-subtitle", subtitle) : null),
    headerRight,
  );
  return el("section", "card panel", head, el("div", "panel-body", ...children));
}

export function kpiCard({ label, value, hint = "", tone = "neutral", action = null }) {
  const card = el(
    "article",
    "card kpi-card kpi-" + tone,
    el("div", "kpi-top", el("span", "kpi-label", label)),
    el("strong", "kpi-value number", String(value)),
    hint ? el("p", "kpi-hint", hint) : null,
  );
  if (action) card.appendChild(el("div", "kpi-action", action));
  return card;
}

export function pageHeader(title, subtitle, ...actions) {
  return el(
    "div",
    "page-heading",
    el("div", "page-heading-text", el("h1", "", title), el("p", "muted", subtitle)),
    actions.length ? el("div", "page-actions", ...actions) : null,
  );
}

export function dataTable(headers, rows, ariaLabel, tableClass = "") {
  const head = el(
    "thead",
    "",
    el(
      "tr",
      "",
      ...headers.map(h => {
        const th = el("th", h.align ? "align-" + h.align : "", typeof h === "string" ? h : h.label);
        th.scope = "col";
        return th;
      }),
    ),
  );
  const grid = el("table", "data-table " + tableClass, head, el("tbody", "", ...rows));
  const scroll = el("div", "table-scroll", grid);
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", ariaLabel);
  return scroll;
}

export function emptyState(title, message, action = null) {
  return el(
    "div",
    "empty-state",
    el("strong", "", title),
    el("p", "muted", message),
    action ? el("div", "empty-action", action) : null,
  );
}

export function field(caption, control, hint = "") {
  const label = el("label", "field-label", caption);
  if (control.id) label.htmlFor = control.id;
  return el("div", "field", label, control, hint ? el("small", "field-hint", hint) : null);
}

export function selectControl(id, options, value) {
  const select = el(
    "select",
    "input-control",
    ...options.map(opt => {
      const o = el("option", "", opt.name);
      o.value = opt.id;
      return o;
    }),
  );
  if (id) select.id = id;
  select.value = value;
  return select;
}

export function numberInput(id, { min = 0, max = 999999, step = 1, value = 0 } = {}) {
  const input = el("input", "input-control");
  if (id) input.id = id;
  input.type = "number";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  return input;
}

export function textInput(id, { placeholder = "", value = "" } = {}) {
  const input = el("input", "input-control");
  if (id) input.id = id;
  input.type = "text";
  input.placeholder = placeholder;
  input.value = value;
  return input;
}

export function buildShortageTimeline(scenario, shops, board, { title = "Shortage timeline", pinnedOrders = [] } = {}) {
  const pinned = new Set(pinnedOrders);
  const days = timelineDays(scenario, board);
  const headers = [
    "Shop",
    ...days.map(value => {
      const stamp = localDate(value);
      return el("div", "day-label", el("span", "", fmtDay.format(stamp)), el("strong", "", fmtDate.format(stamp)));
    }),
  ];

  const rows = shops.map(shop => {
    const orders = board.filter(order => order.location === shop.id);
    const th = el("th", "location", el("div", "shop-row-name", shop.name), el("small", "muted", `Open: ${shop.stock}u`));
    th.scope = "row";

    return el(
      "tr",
      "",
      th,
      ...days.map(value => {
        const pickups = orders.filter(order => order.due.slice(0, 10) === value);
        return el(
          "td",
          "day-cell",
          ...pickups.map(order =>
            el(
              "div",
              "slot " + (order.atRisk ? "slot-risk" : "slot-covered"),
              el(
                "div",
                "slot-id",
                el("strong", "", order.id + (pinned.has(order.id) ? " ★" : "")),
                el("time", "", order.due.slice(11, 16)),
              ),
              el(
                "span",
                "slot-detail",
                order.atRisk
                  ? `Short ${order.units - order.available}u (need ${order.units})`
                  : `${order.units}u covered`,
              ),
            ),
          ),
        );
      }),
    );
  });

  return panel(
    title,
    `${board.filter(o => !o.atRisk).length} covered · ${board.filter(o => o.atRisk).length} at risk`,
    dataTable(headers, rows, "Shortage timeline by shop and date", "timeline-table"),
  );
}

/**
 * Show an interactive toast notification at the top/bottom corner.
 */
export function showToast(message, tone = "info") {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  while (stack.children.length >= 2) {
    stack.firstElementChild?.remove();
  }
  const toast = el("div", "toast toast-" + tone, el("span", "", message));
  const close = btn("×", "ghost toast-close", () => toast.remove());
  close.setAttribute("aria-label", "Dismiss notification");
  toast.appendChild(close);
  stack.appendChild(toast);
  setTimeout(() => toast.classList.add("is-visible"), 10);
  setTimeout(() => {
    toast.classList.remove("is-visible");
    setTimeout(() => toast.remove(), 220);
  }, 3200);
}

/**
 * Open a clean accessible modal dialog.
 */
export function openModal({ title, body, actions = [], size = "md" }) {
  const root = document.getElementById("modal-root");
  if (!root) return () => {};
  root.replaceChildren();
  root.hidden = false;

  const close = () => {
    root.hidden = true;
    root.replaceChildren();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = e => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);

  const backdrop = el("div", "modal-backdrop");
  backdrop.addEventListener("click", close);

  const closeBtn = btn("×", "ghost modal-close", close);
  closeBtn.setAttribute("aria-label", "Close dialog");

  const dialog = el(
    "div",
    "modal-dialog modal-" + size,
    el("div", "modal-header", el("h2", "", title), closeBtn),
    el("div", "modal-body", ...(Array.isArray(body) ? body : [body])),
    actions.length ? el("div", "modal-footer", ...actions.map(fn => fn(close))) : null,
  );
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  root.append(backdrop, dialog);
  closeBtn.focus();
  return close;
}

const ICON_PATHS = {
  overview: "M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z",
  disruption: "M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z",
  planner: "M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6L12 2z",
  inventory: "M20 7l-8-4-8 4v10l8 4 8-4V7zm-8 2.2L6.2 6.5 12 3.8l5.8 2.7L12 9.2zm-6 .8l5 2.3v6.5l-5-2.5V10zm7 8.8v-6.5l5-2.3v6.3l-5 2.5z",
  suppliers: "M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z",
  shop: "M18.36 9l.6 3H5.04l.6-3h12.72M20 4H4v2h16V4zm0 3H4l-1 5v2h1v6h10v-6h4v6h2v-6h1v-2l-1-5zM6 18v-4h6v4H6z",
  warehouse: "M20 8h-3V4H3c-1.1 0-2 .9-2 2v11h2c0 1.66 1.34 3 3 3s3-1.34 3-3h6c0 1.66 1.34 3 3 3s3-1.34 3-3h2v-5l-3-4zM6 18.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm13.5-9l1.96 2.5H17V9.5h2.5zm-1.5 9c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z",
  simulator: "M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z",
  analytics: "M5 9.2h3V19H5V9.2zM10.6 5h2.8v14h-2.8V5zm5.6 8H19v6h-2.8v-6z",
  activity: "M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z",
  settings: "M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.07.62-.07.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z",
};

export function navIcon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "nav-svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", ICON_PATHS[name] || ICON_PATHS.overview);
  svg.appendChild(path);
  return svg;
}
