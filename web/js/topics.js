// Compare topic profiles: picks institutions, computes profiles in the
// browser (topics-data.js), draws a specialization heatmap table and a share
// bar chart. The selection and options live in the URL.
import { client } from "./openalex.js";
import { initShell, errorNode } from "./shell.js";
import { institutionPicker } from "./picker.js";
import { compareInstitutions, DEFAULT_TYPES, LEVELS, BASELINES, NeedsApiKey } from "./topics-data.js";

initShell();

const SERIES = 8;          // categorical slots; more institutions are refused by the picker
const ROWS = 30;           // heatmap rows shown before "Show all rows"
const BAR_CATEGORIES = 10;

const form = document.getElementById("topics-form");
const search = document.getElementById("institution-search");
const box = document.getElementById("topics-suggestions");
const chips = document.getElementById("selected-institutions");
const statusEl = document.getElementById("topics-status");
const output = document.getElementById("topics-output");
let shareChart = null;
let lastResult = null;
let showAll = false;

const cssVar = (name) => getComputedStyle(output).getPropertyValue(name).trim();
const pct = (v) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`;
const fmtSI = (v) => (v === null ? "–" : v >= 10 ? v.toFixed(0) : v.toFixed(2));

// -- institution picker ------------------------------------------------------

function selected() {
  return [...chips.querySelectorAll("li")].map((li) => ({ id: li.dataset.id, name: li.dataset.name }));
}

function renderSwatches() {
  chips.querySelectorAll(".swatch").forEach((s, i) => {
    s.style.background = cssVar(`--series-${i + 1}`);
  });
}

function addChip(id, name) {
  if (chips.querySelector(`[data-id="${CSS.escape(id)}"]`)) return;
  if (chips.children.length >= SERIES) {
    statusEl.textContent = `Compare at most ${SERIES} institutions at a time.`;
    return;
  }
  const li = document.createElement("li");
  li.className = "chip";
  li.dataset.id = id;
  li.dataset.name = name;
  const swatch = document.createElement("span");
  swatch.className = "swatch";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.setAttribute("aria-label", `Remove ${name}`);
  remove.textContent = "×";
  remove.addEventListener("click", () => { li.remove(); renderSwatches(); });
  li.append(swatch, name, remove);
  chips.append(li);
  renderSwatches();
}

institutionPicker(search, box, (item) => {
  addChip(item.id, item.name);
  search.value = "";
});
search.addEventListener("keydown", (e) => { if (e.key === "Enter") e.preventDefault(); });

// -- query string <-> form ---------------------------------------------------

function queryFromForm() {
  const params = new URLSearchParams();
  for (const inst of selected()) { params.append("id", inst.id); params.append("name", inst.name); }
  const fd = new FormData(form);
  for (const key of ["level", "baseline", "from", "to", "types", "children"]) {
    const v = fd.get(key);
    if (v) params.set(key, v);
  }
  return params;
}

function formFromQuery(params) {
  const ids = params.getAll("id");
  const names = params.getAll("name");
  ids.forEach((id, i) => addChip(id, names[i] || id));
  for (const key of ["level", "baseline", "from", "to", "types"]) {
    if (params.has(key)) form.elements[key].value = params.get(key);
  }
  form.elements.children.checked = params.get("children") === "1";
  return ids.length > 0;
}

// -- heatmap table -------------------------------------------------------------

const tip = document.createElement("div");
tip.className = "cell-tip";
tip.hidden = true;
output.append(tip);  // inside .viz-root so it gets the colour variables

function cellColor(rsi) {
  if (rsi === null) return "";
  const pole = rsi < 0 ? "var(--div-neg)" : "var(--div-pos)";
  // rsi in [-1, 1]; cap the tint so text stays readable on it.
  return `color-mix(in oklab, ${pole} ${Math.round(Math.min(Math.abs(rsi), 1) * 75)}%, var(--div-mid))`;
}

function drawTable(result) {
  const table = document.getElementById("si-table");
  const head = document.createElement("tr");
  head.innerHTML = `<th scope="col">${result.level[0].toUpperCase() + result.level.slice(1)}</th>`;
  result.institutions.forEach((inst) => {
    const th = document.createElement("th");
    th.scope = "col";
    th.className = "inst";
    th.append(inst.name, document.createElement("br"));
    const small = document.createElement("small");
    small.textContent = `${inst.total.toLocaleString()} works`;
    th.append(small);
    head.append(th);
  });
  const baseTh = document.createElement("th");
  baseTh.scope = "col";
  baseTh.className = "inst";
  baseTh.innerHTML = "Baseline<br><small>share</small>";
  head.append(baseTh);
  table.tHead.replaceChildren(head);

  const n = showAll ? result.categories.length : Math.min(ROWS, result.categories.length);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const cat = result.categories[i];
    const tr = document.createElement("tr");
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = cat.name;
    tr.append(th);
    result.institutions.forEach((inst) => {
      const td = document.createElement("td");
      td.className = "si";
      td.textContent = fmtSI(inst.specialization[i]);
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
    const base = document.createElement("td");
    base.className = "base";
    base.textContent = pct(cat.baseline_share);
    tr.append(base);
    rows.push(tr);
  }
  table.tBodies[0].replaceChildren(...rows);

  const more = document.getElementById("show-all");
  more.hidden = showAll || result.categories.length <= ROWS;
  more.textContent = `Show all ${result.categories.length} rows`;
}

document.getElementById("si-table").addEventListener("mousemove", (e) => {
  const td = e.target.closest("td.si");
  if (!td) { tip.hidden = true; return; }
  const { title, lines } = JSON.parse(td.dataset.tip);
  const strong = document.createElement("strong");
  strong.textContent = title;
  tip.replaceChildren(strong, ...lines.flatMap((l) => [l, document.createElement("br")]).slice(0, -1));
  tip.hidden = false;
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  tip.style.left = `${x}px`;
  tip.style.top = `${e.clientY + 14}px`;
});
document.getElementById("si-table").addEventListener("mouseleave", () => { tip.hidden = true; });

document.getElementById("show-all").addEventListener("click", () => {
  showAll = true;
  drawTable(lastResult);
});

// -- share bar chart -----------------------------------------------------------

function drawShares(result) {
  const cats = result.categories.slice(0, BAR_CATEGORIES);
  const text = cssVar("--text-secondary");
  const grid = cssVar("--grid");
  const surface = cssVar("--surface-1");
  const datasets = result.institutions.map((inst, k) => ({
    label: inst.name,
    data: cats.map((_, i) => inst.shares[i] * 100),
    backgroundColor: cssVar(`--series-${k + 1}`),
    borderColor: surface,
    borderWidth: { right: 0, left: 0, top: 1, bottom: 1 },  // surface gap between adjacent bars
    borderRadius: { topRight: 4, bottomRight: 4 },
    borderSkipped: "left",
    maxBarThickness: 14,
  }));
  if (shareChart) shareChart.destroy();
  document.querySelector(".share-box").style.height = `${Math.max(260, cats.length * (result.institutions.length * 14 + 16) + 80)}px`;
  shareChart = new Chart(document.getElementById("share-chart"), {
    type: "bar",
    data: { labels: cats.map((c) => c.name), datasets },
    options: {
      indexAxis: "y",
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "nearest", axis: "y", intersect: false },
      plugins: {
        legend: { display: result.institutions.length > 1, position: "top", align: "start",
                  labels: { color: text, boxWidth: 10, boxHeight: 10 } },
        tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.x.toFixed(1)}%` } },
      },
      scales: {
        x: { beginAtZero: true, grid: { color: grid }, border: { display: false },
             ticks: { color: text, callback: (v) => `${v}%` } },
        y: { grid: { display: false }, border: { color: grid }, ticks: { color: text } },
      },
    },
  });
}

function downloadCsv(result) {
  const header = ["institution_id", "institution", "category_id", "category", "count", "share",
                  "baseline_share", "specialization", "rsi"];
  const esc = (v) => (v === null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const lines = [header.join(",")];
  for (const inst of result.institutions) {
    result.categories.forEach((cat, i) => {
      lines.push([inst.id, inst.name, cat.id, cat.name, inst.counts[i], inst.shares[i],
                  cat.baseline_share, inst.specialization[i], inst.rsi[i]].map(esc).join(","));
    });
  }
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `topic-profiles-${result.level}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
document.getElementById("download-csv").addEventListener("click", (e) => {
  e.preventDefault();
  if (lastResult) downloadCsv(lastResult);
});

// -- run ---------------------------------------------------------------------------

async function run(params) {
  statusEl.hidden = false;
  statusEl.classList.remove("is-error");
  const level = LEVELS[params.get("level")] ? params.get("level") : "field";
  statusEl.textContent = level === "topic" && !client().apiKey
    ? "Loading from OpenAlex… without an API key the topic level takes about 250 requests per institution."
    : "Loading from OpenAlex…";
  const onProgress = (done, total) => {
    if (total > 5) statusEl.textContent = `Loading from OpenAlex… ${done} of ${total} chunks (add an API key to make this a few requests).`;
  };
  try {
    const ids = params.getAll("id").slice(0, SERIES);
    if (!ids.length) throw new Error("Pick at least one institution.");
    const names = params.getAll("name");
    const yearFrom = parseInt(params.get("from"), 10) || null;
    const yearTo = parseInt(params.get("to"), 10) || null;
    const data = await compareInstitutions(client(), ids, {
      level,
      baseline: BASELINES.includes(params.get("baseline")) ? params.get("baseline") : "world",
      yearFrom, yearTo,
      workTypes: params.get("types") === "all" ? null : DEFAULT_TYPES,
      includeChildren: params.get("children") === "1",
      names: Object.fromEntries(ids.map((id, i) => [id, names[i]]).filter(([, n]) => n)),
      onProgress,
    });
    if (!data.institutions.some((i) => i.total > 0)) {
      statusEl.textContent = "OpenAlex has no classified works for these filters.";
      output.hidden = true;
      return;
    }
    lastResult = data;
    showAll = false;
    statusEl.hidden = true;
    output.hidden = false;
    document.getElementById("baseline-label").textContent =
      data.baseline === "world" ? "all of OpenAlex" : "the selected institutions combined";
    drawTable(data);
    drawShares(data);
  } catch (err) {
    const e = err instanceof NeedsApiKey
      ? { hint: "This level needs an OpenAlex API key. Add one under Settings." } : err;
    statusEl.replaceChildren(errorNode(e));
    statusEl.classList.add("is-error");
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const params = queryFromForm();
  if (!params.has("id")) { statusEl.textContent = "Pick at least one institution first."; return; }
  history.replaceState(null, "", `?${params}`);
  run(params);
});

const initial = new URLSearchParams(location.search);
if (formFromQuery(initial)) run(queryFromForm());
