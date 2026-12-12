// Topics section: topic profiles and specialization index (topics-data.js),
// as a heatmap table and a share bar chart. Level, baseline, work types and
// child institutions are this section's own options (kept in the URL).
import { compareInstitutions, DEFAULT_TYPES, LEVELS, BASELINES, NeedsApiKey } from "../topics-data.js";
import { el, cssVar, seriesColor, chartSet } from "./ui.js";

const ROWS = 30;           // heatmap rows shown before "Show all rows"
const BAR_CATEGORIES = 10;
const chart = chartSet();
const $ = (id) => document.getElementById(id);
const pct = (v) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`;
const fmtSI = (v) => (v == null ? "–" : v >= 10 ? v.toFixed(0) : v.toFixed(2));

export const id = "topics";
export const OPTION_KEYS = ["level", "baseline", "types", "children"];

export function options(params) {
  return {
    level: LEVELS[params.get("level")] ? params.get("level") : "field",
    baseline: BASELINES.includes(params.get("baseline")) ? params.get("baseline") : "world",
    types: params.get("types") === "all" ? "all" : "scholarly",
    children: params.get("children") === "1",
  };
}

/** Put the URL's options into the section's form. */
export function setForm(params) {
  const o = options(params);
  const form = $("topics-form");
  form.elements.level.value = o.level;
  form.elements.baseline.value = o.baseline;
  form.elements.types.value = o.types;
  form.elements.children.checked = o.children;
}

/** The form's options as URL parameters (defaults left out). */
export function formParams() {
  const form = $("topics-form");
  const out = {};
  if (form.elements.level.value !== "field") out.level = form.elements.level.value;
  if (form.elements.baseline.value !== "world") out.baseline = form.elements.baseline.value;
  if (form.elements.types.value === "all") out.types = "all";
  if (form.elements.children.checked) out.children = "1";
  return out;
}

export function loadingText({ client, params }) {
  return options(params).level === "topic" && !client.apiKey
    ? "Loading topic profiles… without an API key the topic level takes about 250 requests per institution."
    : "Loading topic profiles…";
}

export async function load({ client, ids, names, from, to, params, onStatus }) {
  const o = options(params);
  try {
    return await compareInstitutions(client, ids, {
      level: o.level, baseline: o.baseline, yearFrom: from, yearTo: to,
      workTypes: o.types === "all" ? null : DEFAULT_TYPES,
      includeChildren: o.children, names,
      onProgress: (done, total) => {
        if (total > 5) onStatus(`Loading topic profiles… ${done} of ${total} chunks (an API key makes this a few requests).`);
      },
    });
  } catch (err) {
    if (err instanceof NeedsApiKey) throw Object.assign(new Error(err.message), { hint: "This level needs an OpenAlex API key. Add one under Settings." });
    throw err;
  }
}

export const empty = (data) => !data.institutions.some((i) => i.total > 0);

// -- heatmap ------------------------------------------------------------------------

let showAll = false;
let last = null;
const tip = el("div", { className: "cell-tip", hidden: true });

function cellColor(rsi) {
  if (rsi == null) return "";
  const pole = rsi < 0 ? "var(--div-neg)" : "var(--div-pos)";
  return `color-mix(in oklab, ${pole} ${Math.round(Math.min(Math.abs(rsi), 1) * 75)}%, var(--div-mid))`;
}

function drawTable(result) {
  const table = $("si-table");
  const head = el("tr", {}, el("th", { scope: "col", textContent: result.level[0].toUpperCase() + result.level.slice(1) }));
  result.institutions.forEach((inst, i) => {
    const key = el("span", { className: "inst-key" });
    key.style.background = seriesColor(i);
    head.append(el("th", { scope: "col", className: "inst" }, key, inst.name, el("br"),
      el("small", { textContent: `${inst.total.toLocaleString()} works` })));
  });
  head.append(el("th", { scope: "col", className: "inst" }, "Baseline", el("br"), el("small", { textContent: "share" })));
  table.tHead.replaceChildren(head);

  const n = showAll ? result.categories.length : Math.min(ROWS, result.categories.length);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const cat = result.categories[i];
    const tr = el("tr", {}, el("th", { scope: "row", textContent: cat.name }));
    result.institutions.forEach((inst) => {
      const td = el("td", { className: "si", textContent: fmtSI(inst.specialization[i]) });
      td.style.background = cellColor(inst.rsi[i]);
      td.dataset.tip = JSON.stringify({
        title: `${inst.name} · ${cat.name}`,
        lines: [
          `Specialization ${fmtSI(inst.specialization[i])}`,
          `Share ${pct(inst.shares[i])} vs ${pct(cat.baseline_share)} baseline`,
          `${inst.counts[i].toLocaleString()} works`,
        ],
      });
      tr.append(td);
    });
    tr.append(el("td", { className: "base", textContent: pct(cat.baseline_share) }));
    rows.push(tr);
  }
  table.tBodies[0].replaceChildren(...rows);
  const more = $("show-all");
  more.hidden = showAll || result.categories.length <= ROWS;
  more.textContent = `Show all ${result.categories.length} rows`;
}

function drawShares(result) {
  const cats = result.categories.slice(0, BAR_CATEGORIES);
  const text = cssVar("--text-secondary");
  const grid = cssVar("--grid");
  const surface = cssVar("--surface-1");
  document.querySelector(".share-box").style.height = `${Math.max(260, cats.length * (result.institutions.length * 14 + 16) + 80)}px`;
  chart("share", $("share-chart"), {
    type: "bar",
    data: {
      labels: cats.map((c) => c.name),
      datasets: result.institutions.map((inst, k) => ({
        label: inst.name,
        data: cats.map((_, i) => inst.shares[i] * 100),
        backgroundColor: seriesColor(k),
        borderColor: surface,
        borderWidth: { right: 0, left: 0, top: 1, bottom: 1 },
        borderRadius: { topRight: 4, bottomRight: 4 },
        borderSkipped: "left",
        maxBarThickness: 14,
      })),
    },
    options: {
      indexAxis: "y",
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "nearest", axis: "y", intersect: false },
      plugins: {
        legend: { display: result.institutions.length > 1, position: "top", align: "start", labels: { color: text, boxWidth: 10, boxHeight: 10 } },
        tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.x.toFixed(1)}%` } },
      },
      scales: {
        x: { beginAtZero: true, grid: { color: grid }, border: { display: false }, ticks: { color: text, callback: (v) => `${v}%` } },
        y: { grid: { display: false }, border: { color: grid }, ticks: { color: text } },
      },
    },
  });
}

function downloadCsv(result) {
  const header = ["institution_id", "institution", "category_id", "category", "count", "share", "baseline_share", "specialization", "rsi"];
  const esc = (v) => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const lines = [header.join(",")];
  for (const inst of result.institutions) {
    result.categories.forEach((cat, i) => {
      lines.push([inst.id, inst.name, cat.id, cat.name, inst.counts[i], inst.shares[i],
        cat.baseline_share, inst.specialization[i], inst.rsi[i]].map(esc).join(","));
    });
  }
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  el("a", { href: url, download: `topic-profiles-${result.level}.csv` }).click();
  URL.revokeObjectURL(url);
}

export function draw(data, { reset = false } = {}) {
  if (reset) showAll = false;
  last = data;
  $("baseline-label").textContent = data.baseline === "world" ? "all of OpenAlex" : "the selected institutions combined";
  drawTable(data);
  drawShares(data);
}

/** The largest and the most specialised category per institution (for the overview). */
export function highlights(data) {
  return data.institutions.map((inst) => {
    let top = -1, spec = -1;
    inst.shares.forEach((s, i) => {
      if (top < 0 || s > inst.shares[top]) top = i;
      // Only categories with at least 2% of the institution's works count as a specialization.
      if (s >= 0.02 && inst.specialization[i] != null && (spec < 0 || inst.specialization[i] > inst.specialization[spec])) spec = i;
    });
    const cat = (i) => (i < 0 || !inst.shares[i] ? null : { name: data.categories[i].name, share: inst.shares[i], si: inst.specialization[i] });
    return { largest: cat(top), specialised: cat(spec) };
  });
}

export function init() {
  $("topics-section").append(tip);
  const table = $("si-table");
  table.addEventListener("mousemove", (e) => {
    const td = e.target.closest("td.si");
    if (!td) { tip.hidden = true; return; }
    const { title, lines } = JSON.parse(td.dataset.tip);
    tip.replaceChildren(el("strong", { textContent: title }), ...lines.flatMap((l) => [l, el("br")]).slice(0, -1));
    tip.hidden = false;
    tip.style.left = `${Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${e.clientY + 14}px`;
  });
  table.addEventListener("mouseleave", () => { tip.hidden = true; });
  $("show-all").addEventListener("click", () => { showAll = true; if (last) drawTable(last); });
  $("download-csv").addEventListener("click", (e) => { e.preventDefault(); if (last) downloadCsv(last); });
}
