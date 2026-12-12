// Compare institutions: one picker and one year range drive every section
// (overview, output and impact, topics, EU funding, collaboration). Sections
// load in parallel and the overview fills in as each one arrives.
// State lives in the URL: ?ids=I1,I2&from=2014&to=2025[&level=..&baseline=..&types=all&children=1]#section
import { client, normalizeInstitutionId } from "./openalex.js";
import { initShell, errorNode } from "./shell.js";
import { institutionPicker } from "./picker.js";
import { el, fmt, pct, meur, eur, seriesColor, statusSetter, swatch } from "./compare/ui.js";
import * as output from "./compare/output.js";
import * as topics from "./compare/topics.js";
import * as funding from "./compare/funding.js";
import * as collab from "./compare/collab.js";

initShell();

const MAX = 6;
const DEFAULT_FROM = 2014;
const lastYear = () => new Date().getFullYear() - 1;
const SECTIONS = [output, topics, funding, collab];
const $ = (id) => document.getElementById(id);

const input = $("compare-search");
const box = $("compare-suggestions");
const list = $("selected-list");
const btn = $("compare-btn");
const yearFrom = $("year-from");
const yearTo = $("year-to");
const setStatus = statusSetter($("status"));
$("max-n").textContent = MAX;
yearFrom.value = DEFAULT_FROM;
yearTo.value = lastYear();

const selected = []; // {id, name}
let run = null;      // {ids, names, from, to, institutions}
const state = {};    // section id -> {status: "loading"|"done"|"error"|"empty", data}

// -- picker -------------------------------------------------------------------------

function renderSelected() {
  list.replaceChildren(...selected.map((inst, i) => {
    const li = el("li", {}, inst.name);
    li.style.setProperty("--chip-color", seriesColor(i));
    const x = el("button", { type: "button", textContent: "×" });
    x.setAttribute("aria-label", `Remove ${inst.name}`);
    x.addEventListener("click", () => { selected.splice(i, 1); renderSelected(); });
    li.append(x);
    return li;
  }));
  btn.disabled = selected.length === 0;
  input.disabled = selected.length >= MAX;
  input.placeholder = selected.length >= MAX ? `Maximum of ${MAX} reached` : "Add an institution (type 3+ letters)";
}

institutionPicker(input, box, (item) => {
  if (!selected.some((s) => s.id === item.id) && selected.length < MAX) {
    selected.push({ id: item.id, name: item.name });
    renderSelected();
  }
  input.value = "";
}, { onError: (err) => setStatus(`Could not load suggestions: ${err.hint || err.message}`, true) });

// -- URL state ------------------------------------------------------------------------

function params() {
  const p = new URLSearchParams();
  p.set("ids", selected.map((s) => s.id).join(","));
  p.set("from", yearFrom.value);
  p.set("to", yearTo.value);
  for (const [k, v] of Object.entries(topics.formParams())) p.set(k, v);
  return p;
}

function writeUrl() {
  history.replaceState(null, "", `?${params()}${location.hash}`);
}

// -- sections --------------------------------------------------------------------------

function sectionStatus(id) { return statusSetter($(`${id}-status`)); }

async function loadSection(section, ctx) {
  const show = sectionStatus(section.id);
  const body = $(`${section.id}-body`);
  state[section.id] = { status: "loading" };
  renderOverview();
  const text = typeof section.loadingText === "function" ? section.loadingText(ctx) : section.loadingText;
  show(text);
  try {
    const data = await section.load({ ...ctx, onStatus: (t) => show(t) });
    if (ctx !== run) return; // a newer comparison started
    state[section.id] = { status: section.empty(data) ? "empty" : "done", data };
    if (state[section.id].status === "empty") {
      body.hidden = true;
      show(section.id === "funding" ? "No EU-funded projects found for these institutions and years."
        : "OpenAlex has no works for these institutions and years.");
    } else {
      body.hidden = false;
      show("");
      section.draw(data, { reset: true });
    }
  } catch (err) {
    if (ctx !== run) return;
    state[section.id] = { status: "error", error: err };
    body.hidden = true;
    show(errorNode(err, ""), true);
  }
  renderOverview();
}

async function compareAll() {
  const ids = selected.map((s) => s.id);
  if (!ids.length) return;
  let from = parseInt(yearFrom.value, 10) || DEFAULT_FROM;
  let to = parseInt(yearTo.value, 10) || lastYear();
  if (from > to) [from, to] = [to, from];
  yearFrom.value = from;
  yearTo.value = to;
  writeUrl();
  run = {
    client: client(), ids, from, to, params: params(),
    names: Object.fromEntries(selected.map((s) => [s.id, s.name])),
    institutions: selected.map((s) => ({ ...s })),
  };
  if (!$("status").classList.contains("is-error")) setStatus("");
  $("results").hidden = false;
  $("overview-range").textContent = `${from}–${to}`;
  await Promise.all(SECTIONS.map((s) => loadSection(s, run)));
}

btn.addEventListener("click", compareAll);
[yearFrom, yearTo].forEach((f) => f.addEventListener("keydown", (e) => { if (e.key === "Enter") compareAll(); }));

// Topic options re-run only the topics section.
$("topics-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!run) return;
  writeUrl();
  run = { ...run, params: params() };
  loadSection(topics, run);
});

// -- overview ----------------------------------------------------------------------------

const byId = (data, id) => data?.institutions?.find((i) => i.id === id);
const level = () => (state.topics?.data?.level || topics.options(run?.params || new URLSearchParams()).level);

function overviewRows() {
  const L = level();
  return [
    { section: "Output and impact", href: "#output" },
    { label: "Publications", needs: ["output"], value: (c) => c.output?.totals.publications_in_range, text: fmt, best: true },
    { label: "Open-access share", needs: ["output"], value: (c) => c.output?.totals.oa_share_in_range, text: pct, best: true },
    { label: "Mean FWCI", needs: ["output"], value: (c) => c.output?.totals.fwci_mean, text: (v) => (v == null ? "–" : v.toFixed(2)), best: true },
    { label: "Top 10% cited", needs: ["output"], value: (c) => c.output?.totals.top10_share, text: pct, best: true },
    { label: "h-index (all time)", needs: ["output"], value: (c) => c.output?.totals.h_index, text: fmt, best: true },
    { section: "Topics", href: "#topics" },
    { label: `Largest ${L}`, needs: ["topics"], value: (c) => c.topics?.largest,
      text: (v) => (v ? `${v.name} (${pct(v.share)})` : "–") },
    { label: `Most specialised ${L}`, needs: ["topics"], value: (c) => c.topics?.specialised,
      text: (v) => (v ? `${v.name} (SI ${v.si.toFixed(2)})` : "–") },
    { section: "EU funding", href: "#funding" },
    { label: "EC contribution", needs: ["funding"], value: (c) => c.funding?.totals.contribution, text: meur, best: true },
    { label: "Projects", needs: ["funding"], value: (c) => c.funding?.totals.projects, text: fmt, best: true },
    { label: "Coordinated or hosted", needs: ["funding"], value: (c) => c.funding?.totals.coordinated, text: fmt, best: true },
    { label: "ERC grants", needs: ["funding"], value: (c) => c.funding?.totals.erc_grants, text: fmt, best: true },
    { label: "EC contribution per publication", needs: ["funding", "output"],
      value: (c) => (c.output?.totals.publications_in_range ? c.funding.totals.contribution / c.output.totals.publications_in_range : null),
      text: eur, best: true },
    { section: "Collaboration", href: "#collab" },
    { label: "International co-authorship", needs: ["collab"], value: (c) => c.collab?.totals.intl_share, text: pct, best: true },
    { label: "With a company co-author", needs: ["collab"], value: (c) => c.collab?.totals.industry_share, text: pct, best: true },
    { label: "Corresponding author at the institution", needs: ["collab"], value: (c) => c.collab?.totals.lead_share, text: pct, best: true },
    { label: "Top partner country", needs: ["collab"], value: (c) => c.collab?.countries[0],
      text: (v) => (v ? `${v.name} (${pct(v.share)})` : "–") },
  ];
}

function renderOverview() {
  if (!run) return;
  const table = $("overview-table");
  const insts = run.institutions;
  const highlights = state.topics?.data ? topics.highlights(state.topics.data) : null;
  const ctxs = insts.map((inst) => {
    const t = state.topics?.data?.institutions.findIndex((i) => i.id === inst.id);
    return {
      output: byId(state.output?.data, inst.id),
      funding: byId(state.funding?.data, inst.id),
      collab: byId(state.collab?.data, inst.id),
      topics: highlights && t >= 0 ? highlights[t] : null,
    };
  });
  // Names from OpenAlex once any section has them.
  insts.forEach((inst, i) => { inst.name = ctxs[i].output?.name || ctxs[i].collab?.name || inst.name; });

  table.replaceChildren();
  const head = table.createTHead().insertRow();
  head.appendChild(el("th"));
  insts.forEach((inst, i) => head.appendChild(el("th", { scope: "col" }, swatch(i),
    el("a", { href: `institution.html?id=${inst.id}`, textContent: inst.name }))));
  const body = table.createTBody();
  for (const row of overviewRows()) {
    const tr = body.insertRow();
    if (row.section) {
      tr.className = "group-row";
      tr.appendChild(el("th", { scope: "rowgroup", colSpan: insts.length + 1 }, el("a", { href: row.href, textContent: row.section })));
      continue;
    }
    tr.appendChild(el("th", { scope: "row", textContent: row.label }));
    const statuses = row.needs.map((k) => state[k]?.status);
    const pending = statuses.includes("loading");
    const failed = statuses.includes("error");
    const values = insts.map((_, i) => (pending || failed ? null : row.value(ctxs[i]) ?? null));
    const numeric = values.filter((v) => typeof v === "number");
    const top = row.best && insts.length > 1 && numeric.length > 1 ? Math.max(...numeric) : null;
    values.forEach((v) => {
      const td = tr.insertCell();
      if (pending) { td.textContent = "…"; td.className = "muted"; return; }
      td.textContent = failed ? "–" : row.text(v);
      if (!row.best) td.classList.add("text");
      if (top != null && v === top && top > 0) { td.classList.add("best"); td.title = "Highest of the selection"; }
    });
  }
}

// -- section nav: highlight the section in view --------------------------------------

const navLinks = [...document.querySelectorAll(".section-nav a")];
const observer = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    navLinks.forEach((a) => a.classList.toggle("is-active", a.getAttribute("href") === `#${e.target.id}`));
  }
}, { rootMargin: "-30% 0px -60% 0px" });
document.querySelectorAll(".compare-section").forEach((s) => observer.observe(s));

// -- restore a shared link -------------------------------------------------------------

async function restore() {
  const p = new URLSearchParams(location.search);
  const ids = [...new Set((p.get("ids") || p.get("id") || "").split(",").map(normalizeInstitutionId).filter(Boolean))].slice(0, MAX);
  if (p.get("from")) yearFrom.value = p.get("from");
  if (p.get("to")) yearTo.value = p.get("to");
  topics.setForm(p);
  if (!ids.length) return;
  let names = {};
  try {
    const data = await client().get("institutions", { filter: "openalex_id:" + ids.join("|"), per_page: 50, select: "id,display_name" });
    names = Object.fromEntries((data.results || []).map((r) => [normalizeInstitutionId(r.id), r.display_name]));
  } catch { /* names are cosmetic */ }
  // Drop ids OpenAlex does not know (one bad id would fail every section).
  const known = Object.keys(names).length ? ids.filter((id) => names[id]) : ids;
  known.forEach((id) => selected.push({ id, name: names[id] || id }));
  renderSelected();
  if (known.length < ids.length) {
    setStatus(`OpenAlex has no institution ${ids.filter((id) => !known.includes(id)).join(", ")}; left out.`, true);
  }
  if (!known.length) return;
  const target = location.hash ? document.querySelector(location.hash) : null;
  await Promise.race([compareAll(), new Promise((r) => setTimeout(r, 50))]);
  target?.scrollIntoView();
}

// Redraw with the other palette when the system switches between light and dark.
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  renderSelected();
  renderOverview();
  for (const s of SECTIONS) if (state[s.id]?.status === "done") s.draw(state[s.id].data);
});

topics.init();
renderSelected();
restore();
