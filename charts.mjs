const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined && val !== null) node.setAttribute(key, String(val));
  }
  if (text !== null) node.textContent = text;
  return node;
}

function attachTooltip(container, target, getText) {
  let tip = container.querySelector(".chart-tooltip");
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "chart-tooltip";
    tip.hidden = true;
    container.appendChild(tip);
  }
  target.addEventListener("mouseenter", () => {
    tip.textContent = getText();
    tip.hidden = false;
  });
  target.addEventListener("mousemove", event => {
    const rect = container.getBoundingClientRect();
    tip.style.left = Math.min(rect.width - 140, Math.max(8, event.clientX - rect.left + 12)) + "px";
    tip.style.top = Math.max(4, event.clientY - rect.top - 32) + "px";
  });
  target.addEventListener("mouseleave", () => {
    tip.hidden = true;
  });
}

function makeLegend(items) {
  const wrap = document.createElement("div");
  wrap.className = "chart-legend";
  for (const item of items) {
    const chip = document.createElement("span");
    chip.className = "legend-item";
    const swatch = document.createElement("span");
    swatch.className = "legend-swatch";
    swatch.style.background = item.color;
    chip.append(swatch, document.createTextNode(item.label));
    wrap.appendChild(chip);
  }
  return wrap;
}

/**
 * Render a stacked bar chart (e.g., Covered vs At-Risk pickups, or Daily Covered vs Short units).
 */
export function renderStackedBarChart({ data, series, maxOverride = null, emptyMessage = "No chart data." }) {
  const wrap = document.createElement("div");
  wrap.className = "chart-box";
  if (!data || !data.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = emptyMessage;
    wrap.appendChild(p);
    return wrap;
  }

  const width = 560;
  const height = 228;
  const pad = { top: 18, right: 16, bottom: 38, left: 38 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const totals = data.map(d => series.reduce((sum, s) => sum + Number(d[s.key] || 0), 0));
  const rawMax = maxOverride ?? Math.max(1, ...totals);
  const yMax = Math.max(1, Math.ceil(rawMax * 1.12));

  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "chart-svg", role: "img" });

  // Horizontal gridlines
  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const val = Math.round((yMax / steps) * i);
    const y = pad.top + innerH - (val / yMax) * innerH;
    svg.appendChild(svgEl("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: "chart-grid" }));
    svg.appendChild(svgEl("text", { x: pad.left - 8, y: y + 4, "text-anchor": "end", class: "chart-axis-text" }, String(val)));
  }

  const slotW = innerW / data.length;
  const barW = Math.min(38, Math.max(16, slotW * 0.56));

  data.forEach((row, idx) => {
    const x = pad.left + idx * slotW + (slotW - barW) / 2;
    let yCursor = pad.top + innerH;

    series.forEach(s => {
      const value = Number(row[s.key] || 0);
      if (value <= 0) return;
      const barH = (value / yMax) * innerH;
      yCursor -= barH;
      const rect = svgEl("rect", {
        x,
        y: yCursor,
        width: barW,
        height: Math.max(2, barH),
        rx: 3,
        fill: s.color,
        class: "chart-bar",
      });
      attachTooltip(wrap, rect, () => `${row.label} · ${s.label}: ${value}`);
      svg.appendChild(rect);
    });

    const total = totals[idx];
    if (total > 0) {
      svg.appendChild(svgEl("text", {
        x: x + barW / 2,
        y: Math.max(12, yCursor - 5),
        "text-anchor": "middle",
        class: "chart-value-text",
      }, String(total)));
    }

    svg.appendChild(svgEl("text", {
      x: x + barW / 2,
      y: height - 12,
      "text-anchor": "middle",
      class: "chart-axis-text",
    }, row.label));
  });

  wrap.append(svg, makeLegend(series));
  return wrap;
}

/**
 * Render a vertical bar chart with optional dashed threshold line (e.g., Strategy Cost vs Budget).
 */
export function renderBarChart({
  data,
  valueKey = "cost",
  labelKey = "label",
  colorFn = () => "#00D9D0",
  thresholdValue = null,
  thresholdLabel = null,
  valuePrefix = "",
  valueSuffix = "",
  emptyMessage = "No chart data.",
}) {
  const wrap = document.createElement("div");
  wrap.className = "chart-box";
  if (!data || !data.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = emptyMessage;
    wrap.appendChild(p);
    return wrap;
  }

  const width = 560;
  const height = 228;
  const pad = { top: 22, right: 18, bottom: 38, left: 52 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  const vals = data.map(d => Number(d[valueKey] || 0));
  const rawMax = Math.max(1, ...vals, thresholdValue || 0);
  const yMax = Math.ceil(rawMax * 1.15);

  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "chart-svg", role: "img" });

  for (let i = 0; i <= 4; i++) {
    const val = Math.round((yMax / 4) * i);
    const y = pad.top + innerH - (val / yMax) * innerH;
    svg.appendChild(svgEl("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: "chart-grid" }));
    svg.appendChild(svgEl("text", {
      x: pad.left - 8,
      y: y + 4,
      "text-anchor": "end",
      class: "chart-axis-text",
    }, `${valuePrefix}${val}`));
  }

  const slotW = innerW / data.length;
  const barW = Math.min(44, Math.max(18, slotW * 0.54));

  data.forEach((row, idx) => {
    const x = pad.left + idx * slotW + (slotW - barW) / 2;
    const val = Number(row[valueKey] || 0);
    const barH = (val / yMax) * innerH;
    const y = pad.top + innerH - barH;

    const rect = svgEl("rect", {
      x,
      y: val > 0 ? y : pad.top + innerH - 2,
      width: barW,
      height: val > 0 ? Math.max(3, barH) : 2,
      rx: 4,
      fill: colorFn(row, idx),
      class: "chart-bar",
    });
    const statusText = row.feasible === false ? "Infeasible" : `${valuePrefix}${val}${valueSuffix}`;
    attachTooltip(wrap, rect, () => `${row.name || row[labelKey]}: ${statusText}`);
    svg.appendChild(rect);

    svg.appendChild(svgEl("text", {
      x: x + barW / 2,
      y: Math.max(12, y - 5),
      "text-anchor": "middle",
      class: "chart-value-text",
    }, row.feasible === false ? "N/A" : `${valuePrefix}${val}${valueSuffix}`));

    svg.appendChild(svgEl("text", {
      x: x + barW / 2,
      y: height - 12,
      "text-anchor": "middle",
      class: "chart-axis-text",
    }, row[labelKey]));
  });

  if (thresholdValue !== null && thresholdValue > 0) {
    const ty = pad.top + innerH - (thresholdValue / yMax) * innerH;
    svg.appendChild(svgEl("line", {
      x1: pad.left,
      y1: ty,
      x2: width - pad.right,
      y2: ty,
      class: "chart-threshold",
    }));
    if (thresholdLabel) {
      svg.appendChild(svgEl("text", {
        x: width - pad.right - 2,
        y: Math.max(12, ty - 5),
        "text-anchor": "end",
        class: "chart-threshold-label",
      }, thresholdLabel));
    }
  }

  wrap.appendChild(svg);
  return wrap;
}

/**
 * Render a grouped comparison bar chart across multiple numeric metrics per category.
 */
export function renderGroupedBarChart({ data, series, valuePrefix = "", emptyMessage = "No chart data." }) {
  const wrap = document.createElement("div");
  wrap.className = "chart-box";
  if (!data || !data.length) {
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = emptyMessage;
    wrap.appendChild(p);
    return wrap;
  }

  const width = 560;
  const height = 228;
  const pad = { top: 20, right: 16, bottom: 38, left: 44 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;

  let rawMax = 1;
  for (const row of data) {
    for (const s of series) rawMax = Math.max(rawMax, Number(row[s.key] || 0));
  }
  const yMax = Math.ceil(rawMax * 1.15);
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "chart-svg", role: "img" });

  for (let i = 0; i <= 4; i++) {
    const val = Math.round((yMax / 4) * i);
    const y = pad.top + innerH - (val / yMax) * innerH;
    svg.appendChild(svgEl("line", { x1: pad.left, y1: y, x2: width - pad.right, y2: y, class: "chart-grid" }));
    svg.appendChild(svgEl("text", {
      x: pad.left - 8,
      y: y + 4,
      "text-anchor": "end",
      class: "chart-axis-text",
    }, `${valuePrefix}${val}`));
  }

  const groupW = innerW / data.length;
  const barW = Math.min(24, Math.max(10, (groupW * 0.72) / series.length));
  const totalBarsW = barW * series.length + (series.length - 1) * 4;

  data.forEach((row, gIdx) => {
    const groupStart = pad.left + gIdx * groupW + (groupW - totalBarsW) / 2;
    series.forEach((s, sIdx) => {
      const val = Number(row[s.key] || 0);
      const barH = (val / yMax) * innerH;
      const x = groupStart + sIdx * (barW + 4);
      const y = pad.top + innerH - barH;
      const rect = svgEl("rect", {
        x,
        y: val > 0 ? y : pad.top + innerH - 2,
        width: barW,
        height: val > 0 ? Math.max(2, barH) : 2,
        rx: 3,
        fill: s.color,
        class: "chart-bar",
      });
      attachTooltip(wrap, rect, () => `${row.fullName || row.label} · ${s.label}: ${valuePrefix}${val}`);
      svg.appendChild(rect);

      if (val > 0) {
        svg.appendChild(svgEl("text", {
          x: x + barW / 2,
          y: Math.max(12, y - 4),
          "text-anchor": "middle",
          class: "chart-value-text",
        }, `${valuePrefix}${val}`));
      }
    });

    svg.appendChild(svgEl("text", {
      x: pad.left + gIdx * groupW + groupW / 2,
      y: height - 12,
      "text-anchor": "middle",
      class: "chart-axis-text",
    }, row.label));
  });

  wrap.append(svg, makeLegend(series));
  return wrap;
}

/**
 * Render an SVG donut ring chart with centered metric readout.
 */
export function renderDonutChart({ slices, centerValue, centerLabel, formatValue = v => String(v) }) {
  const wrap = document.createElement("div");
  wrap.className = "donut-layout";

  const size = 188;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 66;
  const strokeWidth = 22;
  const circumference = 2 * Math.PI * radius;

  const total = slices.reduce((s, x) => s + Math.max(0, Number(x.value || 0)), 0);
  const svg = svgEl("svg", { viewBox: `0 0 ${size} ${size}`, class: "donut-svg", role: "img" });

  if (total <= 0) {
    svg.appendChild(svgEl("circle", {
      cx,
      cy,
      r: radius,
      fill: "none",
      stroke: "#e2e6f3",
      "stroke-width": strokeWidth,
    }));
  } else {
    let offset = 0;
    slices.forEach(slice => {
      const value = Math.max(0, Number(slice.value || 0));
      if (value <= 0) return;
      const dash = (value / total) * circumference;
      const ring = svgEl("circle", {
        cx,
        cy,
        r: radius,
        fill: "none",
        stroke: slice.color,
        "stroke-width": strokeWidth,
        "stroke-dasharray": `${dash} ${circumference}`,
        "stroke-dashoffset": -offset,
        transform: `rotate(-90 ${cx} ${cy})`,
        class: "chart-bar",
      });
      attachTooltip(wrap, ring, () => `${slice.label}: ${formatValue(value)} (${Math.round((value / total) * 100)}%)`);
      svg.appendChild(ring);
      offset += dash;
    });
  }

  svg.appendChild(svgEl("text", { x: cx, y: cy - 2, "text-anchor": "middle", class: "donut-center-val" }, centerValue));
  svg.appendChild(svgEl("text", { x: cx, y: cy + 16, "text-anchor": "middle", class: "donut-center-lbl" }, centerLabel));

  const legend = document.createElement("div");
  legend.className = "donut-legend";
  for (const slice of slices) {
    const row = document.createElement("div");
    row.className = "donut-legend-row";
    const left = document.createElement("span");
    left.className = "legend-item";
    const swatch = document.createElement("span");
    swatch.className = "legend-swatch";
    swatch.style.background = slice.color;
    left.append(swatch, document.createTextNode(slice.label));
    const val = document.createElement("strong");
    val.className = "number";
    val.textContent = formatValue(slice.value);
    row.append(left, val);
    legend.appendChild(row);
  }

  wrap.append(svg, legend);
  return wrap;
}
