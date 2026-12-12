// Small DOM, number-format and Chart.js helpers shared by the comparison
// sections. Colours come from the CSS tokens in style.css (light and dark).

export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};

export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const seriesColor = (i) => cssVar(`--series-${(i % 8) + 1}`);

export const fmt = (v, digits = 0) => (v == null ? "–" : Number(v).toLocaleString(undefined, { maximumFractionDigits: digits }));
export const pct = (v) => (v == null ? "–" : (v * 100).toFixed(1) + "%");
export const meur = (v) => (v == null ? "–" : `€${(v / 1e6).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`);
export const eur = (v) => (v == null ? "–" : `€${Math.round(v).toLocaleString()}`);

export function swatch(i) {
  const key = el("span", { className: "inst-key" });
  key.style.background = seriesColor(i);
  return key;
}

/** Status line helper: text, or an error node. */
export function statusSetter(node) {
  return (content, isError = false) => {
    if (content instanceof Node) node.replaceChildren(content);
    else node.textContent = content || "";
    node.classList.toggle("is-error", isError && Boolean(content));
    node.hidden = !content;
  };
}

/**
 * Fill ``table`` with one column per institution. ``rows`` are
 * ``[label, (inst, i) => text, {text: true}?]`` (text: wrapping prose cell) or ``{section: "Heading"}``.
 */
export function institutionTable(table, institutions, rows, { link = true } = {}) {
  table.replaceChildren();
  const head = table.createTHead().insertRow();
  head.appendChild(el("th"));
  institutions.forEach((inst, i) => {
    const name = link ? el("a", { href: `institution.html?id=${inst.id}`, textContent: inst.name }) : inst.name;
    head.appendChild(el("th", { scope: "col" }, swatch(i), name));
  });
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    if (row.section) {
      tr.className = "group-row";
      tr.appendChild(el("th", { scope: "rowgroup", colSpan: institutions.length + 1, textContent: row.section }));
      continue;
    }
    const [label, fn, opts = {}] = row;
    tr.appendChild(el("th", { scope: "row", textContent: label }));
    institutions.forEach((inst, i) => {
      const td = tr.insertCell();
      td.textContent = fn(inst, i);
      if (opts.text) td.className = "text";
    });
  }
}

export function baseOptions() {
  const text = cssVar("--text-secondary");
  const grid = cssVar("--grid");
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { position: "bottom", labels: { color: text, boxWidth: 10, boxHeight: 10 } },
      tooltip: {
        backgroundColor: cssVar("--surface-1"), titleColor: cssVar("--text-primary"),
        bodyColor: cssVar("--text-primary"), borderColor: cssVar("--border"), borderWidth: 1,
      },
    },
    scales: {
      x: { grid: { display: false }, border: { color: grid }, ticks: { color: text, maxRotation: 0, autoSkipPadding: 12 } },
      y: { grid: { color: grid }, border: { display: false }, ticks: { color: text }, beginAtZero: true },
    },
  };
}

/** Keeps one Chart per key, destroying the old one on redraw. */
export function chartSet() {
  const charts = {};
  return (key, canvas, config) => {
    charts[key]?.destroy();
    charts[key] = new Chart(canvas, config);
    return charts[key];
  };
}

/** One line per institution over ``labels``; ``format`` formats tooltip values. */
export function lineConfig(labels, institutions, pick, { percent = false, format = (v) => fmt(v) } = {}) {
  const options = baseOptions();
  options.interaction = { mode: "index", intersect: false };
  if (percent) {
    options.scales.y.max = 100;
    options.scales.y.ticks.callback = (v) => v + "%";
  } else {
    options.scales.y.ticks.callback = (v) => Number(v).toLocaleString();
  }
  options.plugins.tooltip.callbacks = {
    label: (c) => ` ${c.dataset.label}: ${percent ? c.parsed.y.toFixed(1) + "%" : format(c.parsed.y)}`,
  };
  return {
    type: "line",
    data: {
      labels,
      datasets: institutions.map((inst, i) => ({
        label: inst.name,
        data: pick(inst).map((v) => (v == null ? null : percent ? v * 100 : v)),
        borderColor: seriesColor(i), backgroundColor: seriesColor(i),
        borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, spanGaps: false,
      })),
    },
    options,
  };
}

/** Horizontal 100% stacked bars, one bar per institution. */
export function stackedShareConfig(institutions, series, { tooltipPrefix = "" } = {}) {
  const options = baseOptions();
  options.indexAxis = "y";
  options.scales = {
    x: { stacked: true, max: 100, grid: { color: cssVar("--grid") }, border: { display: false },
         ticks: { color: cssVar("--text-secondary"), callback: (v) => v + "%" } },
    y: { stacked: true, grid: { display: false }, border: { color: cssVar("--grid") }, ticks: { color: cssVar("--text-secondary") } },
  };
  options.plugins.tooltip.callbacks = { label: (c) => ` ${tooltipPrefix}${c.dataset.label}: ${c.parsed.x.toFixed(1)}%` };
  return {
    type: "bar",
    data: {
      labels: institutions.map((i) => i.name),
      datasets: series.map((s) => ({
        label: s.label, backgroundColor: s.color, borderColor: cssVar("--surface-1"),
        borderWidth: { left: 1, right: 1 }, barPercentage: 0.7, data: s.data,
      })),
    },
    options,
  };
}
