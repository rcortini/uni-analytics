// Publications page: headline metrics, yearly charts and clickable breakdowns
// for one institution, with OpenAlex filters kept in the page URL.
// The page URL is institution.html?id=I…&<filters>; all numbers are fetched
// from OpenAlex in the browser by publications-data.js.
import { client, normalizeInstitutionId } from "./openalex.js";
import { initShell, errorNode } from "./shell.js";
import {
  DEFAULT_TYPES, FIRST_YEAR as FIRST, lastYear, AUTOCOMPLETE as AUTOCOMPLETE_KINDS,
  parseFilters, profileWithLabels, autocomplete, filterOptions,
} from "./publications-data.js";

initShell();
{
  const INSTITUTION = normalizeInstitutionId(new URLSearchParams(location.search).get("id"));
  const form = document.getElementById("pub-filters");
  const statusEl = document.getElementById("pub-status");
  const output = document.getElementById("pub-output");
  const FIRST_YEAR = String(FIRST);
  const LAST_YEAR = String(lastYear());
  const ID_FILTERS = ["domain", "field", "subfield", "topic", "keyword", "sdg", "country",
    "partner", "source", "funder", "lang", "license"];
  const LIST_FILTERS = ["types", "oa", "source_type"];
  const FLAGS = ["intl", "industry", "lead", "children", "noretracted"];
  const KIND_LABEL = {
    domain: "Domain", field: "Field", subfield: "Subfield", topic: "Topic", keyword: "Keyword",
    sdg: "SDG", country: "Co-author country", partner: "Partner", source: "Venue", funder: "Funder",
    lang: "Language", license: "Licence", types: "Type", oa: "Open access", source_type: "Venue type",
  };
  const FLAG_LABEL = {
    intl: "International co-authors", industry: "Industry co-authors", lead: "Corresponding author here",
    children: "Including child institutions", noretracted: "Without retracted works",
  };
  const IMPACT_LABEL = { fwci: "FWCI above 1", top10: "Top 10% cited", top1: "Top 1% cited" };
  const AUTOCOMPLETE = new Set(Object.keys(AUTOCOMPLETE_KINDS));
  const charts = {};
  let labels = {};      // {param: {id: name}} from the last response
  let options = null;   // fixed lists for domain/field/sdg/country/lang/license
  let lastData = null;
  let requestSeq = 0;

  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fmt = (n) => (n == null ? "–" : Number(n).toLocaleString());
  const pct = (x, digits = 1) => (x == null ? "–" : `${(x * 100).toFixed(digits)}%`);
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c != null));
    return node;
  };

  // -- state <-> URL -----------------------------------------------------------
  // Filters only; the institution id is kept separately and always first in the URL.
  const params = () => { const p = new URLSearchParams(location.search); p.delete("id"); return p; };
  const listOf = (p, key) => (p.get(key) || "").split(",").filter(Boolean);

  function setParams(p, push = true) {
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    const url = `${location.pathname}?id=${INSTITUTION}${p.toString() ? "&" + p : ""}`;
    if (push) history.pushState(null, "", url); else history.replaceState(null, "", url);
    syncControls();
    load();
  }

  function currentTypes(p) {
    const raw = p.get("types");
    if (raw === "all") return [];
    return raw ? raw.split(",") : [...DEFAULT_TYPES];
  }

  function setTypes(p, types) {
    const same = types.length === DEFAULT_TYPES.length && DEFAULT_TYPES.every((t) => types.includes(t));
    if (same) p.delete("types");
    else p.set("types", types.length ? types.join(",") : "all");
  }

  function addValue(kind, id, exclude = false) {
    const p = params();
    if (kind === "types") {
      setTypes(p, exclude ? currentTypes(p).filter((t) => t !== id) : [id]);
    } else if (LIST_FILTERS.includes(kind)) {
      const values = listOf(p, kind);
      if (exclude) {
        // OpenAlex has no "not" for these lists, so exclusion keeps every other value.
        const all = [...form.querySelectorAll(`[data-list="${kind}"] input`)].map((i) => i.value);
        p.set(kind, (values.length ? values : all).filter((v) => v !== id).join(","));
      } else {
        p.set(kind, id);
      }
    } else {
      const values = listOf(p, kind).filter((v) => v.replace(/^-/, "") !== id);
      values.push((exclude ? "-" : "") + id);
      p.set(kind, values.join(","));
    }
    setParams(p);
  }

  function removeValue(kind, raw) {
    const p = params();
    if (kind === "types") setTypes(p, [...DEFAULT_TYPES]);
    else p.set(kind, listOf(p, kind).filter((v) => v !== raw).join(","));
    setParams(p);
  }

  // -- controls ------------------------------------------------------------------
  function syncControls() {
    const p = params();
    form.elements.from.value = p.get("from") || FIRST_YEAR;
    form.elements.to.value = p.get("to") || LAST_YEAR;
    form.elements.impact.value = p.get("impact") || "";
    FLAGS.forEach((f) => { form.elements[f].checked = p.get(f) === "1"; });
    for (const kind of LIST_FILTERS) {
      const values = kind === "types" ? currentTypes(p) : listOf(p, kind);
      const box = form.querySelector(`[data-list="${kind}"]`);
      box.querySelectorAll("input").forEach((i) => { i.checked = values.includes(i.value); });
      const badge = box.querySelector(".count-badge");
      badge.textContent = kind === "types" && !p.get("types") ? "" : values.length ? values.length : kind === "types" ? "all" : "";
    }
    renderChips();
  }

  function renderChips() {
    const p = params();
    const chips = document.getElementById("active-chips");
    chips.replaceChildren();
    const chip = (text, onRemove, exclude = false) => {
      const li = el("li", { className: exclude ? "is-exclude" : "" }, text);
      const x = el("button", { type: "button", textContent: "×", title: "Remove filter" });
      x.setAttribute("aria-label", `Remove ${text}`);
      x.addEventListener("click", onRemove);
      li.append(x);
      chips.append(li);
    };
    const y1 = p.get("from"), y2 = p.get("to");
    if (y1 || y2) chip(`${y1 || FIRST_YEAR}–${y2 || LAST_YEAR}`, () => { const q = params(); q.delete("from"); q.delete("to"); setParams(q); });
    if (p.get("types")) chip(`Type: ${p.get("types") === "all" ? "all" : p.get("types").replaceAll(",", ", ")}`, () => removeValue("types"));
    for (const kind of ["oa", "source_type"]) {
      if (p.get(kind)) chip(`${KIND_LABEL[kind]}: ${p.get(kind).replaceAll(",", ", ")}`, () => { const q = params(); q.delete(kind); setParams(q); });
    }
    if (p.get("impact")) chip(IMPACT_LABEL[p.get("impact")] || p.get("impact"), () => { const q = params(); q.delete("impact"); setParams(q); });
    FLAGS.forEach((f) => { if (p.get(f) === "1") chip(FLAG_LABEL[f], () => { const q = params(); q.delete(f); setParams(q); }); });
    for (const kind of ID_FILTERS) {
      for (const raw of listOf(p, kind)) {
        const exclude = raw.startsWith("-");
        const id = raw.replace(/^-/, "");
        const name = (labels[kind] || {})[id] || id;
        chip(`${exclude ? "Not " : ""}${KIND_LABEL[kind]}: ${name}`, () => removeValue(kind, raw), exclude);
      }
    }
    document.getElementById("active-row").hidden = !chips.children.length;
  }

  form.addEventListener("submit", (e) => e.preventDefault());
  form.addEventListener("change", (e) => {
    const t = e.target;
    if (t.closest(".add-filter")) return;
    const p = params();
    const list = t.closest("[data-list]");
    if (list) {
      const kind = list.dataset.list;
      const values = [...list.querySelectorAll("input:checked")].map((i) => i.value);
      if (kind === "types") setTypes(p, values);
      else p.set(kind, values.join(","));
    } else if (t.name === "from" || t.name === "to") {
      const v = t.value.trim();
      const dflt = t.name === "from" ? FIRST_YEAR : LAST_YEAR;
      if (!v || v === dflt) p.delete(t.name); else p.set(t.name, v);
    } else if (t.name === "impact") {
      p.set("impact", t.value);
    } else if (FLAGS.includes(t.name)) {
      if (t.checked) p.set(t.name, "1"); else p.delete(t.name);
    } else {
      return;
    }
    setParams(p);
  });
  form.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => {
    const p = params();
    if (b.dataset.preset === "all") p.set("types", "all"); else p.delete("types");
    setParams(p);
  }));
  document.getElementById("clear-filters").addEventListener("click", () => setParams(new URLSearchParams()));
  // Close a dropdown when clicking elsewhere.
  document.addEventListener("click", (e) => {
    form.querySelectorAll("details.dropdown[open]").forEach((d) => { if (!d.contains(e.target)) d.open = false; });
  });
  window.addEventListener("popstate", () => { syncControls(); load(); });

  // -- add-filter search ---------------------------------------------------------------
  const kindSel = document.getElementById("add-kind");
  const query = document.getElementById("add-query");
  const sugg = document.getElementById("add-suggestions");
  const excludeBox = document.getElementById("add-exclude");
  let searchTimer;

  async function suggestions(kind, q) {
    if (AUTOCOMPLETE.has(kind)) {
      return autocomplete(client(), kind, q);
    }
    if (!options) options = await filterOptions(client());
    const needle = q.toLowerCase();
    return (options[kind] || []).filter((o) => o.name.toLowerCase().includes(needle) || o.id.toLowerCase() === needle).slice(0, 30);
  }

  async function showSuggestions() {
    const kind = kindSel.value;
    const q = query.value.trim();
    try {
      const rows = await suggestions(kind, q);
      if (kind !== kindSel.value || q !== query.value.trim()) return;  // stale
      sugg.replaceChildren(...rows.map((r) => {
        const item = el("div", { className: "suggestion-item" }, r.name);
        if (r.hint) item.append(el("small", { className: "suggestion-hint", textContent: r.hint.slice(0, 90) }));
        item.addEventListener("mousedown", (e) => {
          e.preventDefault();
          labels[kind] = { ...(labels[kind] || {}), [r.id]: r.name };
          sugg.style.display = "none";
          query.value = "";
          addValue(kind, r.id, excludeBox.checked);
        });
        return item;
      }));
      sugg.style.display = rows.length ? "block" : "none";
    } catch (err) {
      sugg.replaceChildren(el("div", { className: "suggestion-item", textContent: `Could not load suggestions: ${err.hint || err.message}` }));
      sugg.style.display = "block";
    }
  }
  query.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(showSuggestions, 200); });
  query.addEventListener("focus", () => { if (!AUTOCOMPLETE.has(kindSel.value)) showSuggestions(); });
  query.addEventListener("blur", () => setTimeout(() => { sugg.style.display = "none"; }, 150));
  kindSel.addEventListener("change", () => {
    query.value = "";
    query.placeholder = AUTOCOMPLETE.has(kindSel.value) ? "Type 2+ letters to search" : "Type to filter the list";
    sugg.style.display = "none";
  });

  // -- rendering ------------------------------------------------------------------------------
  function kpi(label, value, hint, filter) {
    const tile = el("div", { className: "kpi card" },
      el("div", { className: "kpi-label", textContent: label }),
      el("div", { className: "kpi-value", textContent: value }),
      hint ? el("div", { className: "kpi-hint", textContent: hint }) : null);
    if (filter) {
      const b = el("button", { type: "button", className: "link-btn kpi-filter", textContent: "only these" });
      b.addEventListener("click", filter);
      tile.append(b);
    }
    return tile;
  }

  const setFlag = (name, value = "1") => () => { const p = params(); p.set(name, value); setParams(p); };

  const num = (x, digits = 2) => (x == null ? "–" : Number(x).toFixed(digits));
  const ci = (pair, exact) => (exact ? "exact, all works" : pair ? `95% CI ${num(pair[0])}–${num(pair[1])}` : "");

  function renderKpis(m, imp) {
    const box = document.getElementById("kpis");
    box.replaceChildren(
      kpi("Works", fmt(m.works), "matching the filters"),
      kpi("Mean FWCI", num(imp.mean), ci(imp.mean_ci, imp.exact) || "world average is 1"),
      kpi("Median FWCI", num(imp.median), ci(imp.median_ci, imp.exact)),
      kpi("Open access", pct(m.oa_share), "free to read somewhere"),
      kpi("Top 10% cited", pct(m.top10_share), "world share is 10%", setFlag("impact", "top10")),
      kpi("Top 1% cited", pct(m.top1_share), "world share is 1%", setFlag("impact", "top1")),
      kpi("FWCI above 1", pct(m.fwci_above_1_share), "cited above world average", setFlag("impact", "fwci")),
      kpi("Median citations", m.median_citations == null ? "–" : fmt(m.median_citations), `${pct(m.cited_share)} cited at least once`),
      kpi("International", pct(m.international_share), "co-authors in another country", setFlag("intl")),
      kpi("Industry", pct(m.industry_share), "a co-author at a company", setFlag("industry")),
      kpi("Led here", pct(m.corresponding_share), "corresponding author at this institution", setFlag("lead")),
    );
  }

  function renderAllTime(inst) {
    const a = inst.all_time;
    document.getElementById("all-time").textContent =
      `All time, every work type (ignores filters): ${fmt(a.works_count)} works, ${fmt(a.cited_by_count)} citations, ` +
      `h-index ${fmt(a.h_index)}, i10-index ${fmt(a.i10_index)}, ` +
      `2-year mean citedness ${a.two_year_mean_citedness == null ? "–" : a.two_year_mean_citedness.toFixed(2)}.`;
  }

  function lineChart(id, labelsX, datasets, yFormat) {
    charts[id]?.destroy();
    const text = cssVar("--text-secondary");
    const grid = cssVar("--grid");
    const surface = cssVar("--surface-1");
    charts[id] = new Chart(document.getElementById(id), {
      type: "line",
      data: {
        labels: labelsX,
        datasets: datasets.map((d) => ({
          borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHoverBorderColor: surface,
          pointHoverBorderWidth: 2, tension: 0, spanGaps: false, backgroundColor: d.borderColor, ...d,
        })),
      },
      options: {
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: datasets.length > 1, position: "top", align: "start",
            labels: { color: text, boxWidth: 12, boxHeight: 2 } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${yFormat(ctx.parsed.y)}` } },
        },
        scales: {
          x: { grid: { display: false }, border: { color: grid }, ticks: { color: text, maxRotation: 0, autoSkipPadding: 12 } },
          y: { beginAtZero: true, grid: { color: grid }, border: { display: false },
            ticks: { color: text, callback: (v) => yFormat(v) } },
        },
      },
    });
  }

  function renderYears(py) {
    lineChart("chart-works", py.years, [{ label: "Works", data: py.works, borderColor: cssVar("--series-1") }], fmt);
    lineChart("chart-shares", py.years, [
      { label: "Open access", data: py.oa_share, borderColor: cssVar("--oa-green") },
      { label: "Top 10% cited", data: py.top10_share, borderColor: cssVar("--series-7") },
    ], (v) => (v == null ? "–" : `${Math.round(v * 100)}%`));
    const table = document.getElementById("year-table");
    table.replaceChildren(el("tr", {}, ...["Year", "Works", "Open access", "Top 10% cited"].map((h) => el("th", { scope: "col", textContent: h }))));
    py.years.forEach((y, i) => table.append(el("tr", {},
      el("th", { scope: "row", textContent: y }),
      el("td", { textContent: fmt(py.works[i]) }),
      el("td", { textContent: pct(py.oa_share[i]) }),
      el("td", { textContent: pct(py.top10_share[i]) }))));
  }

  const TOPIC_TITLE = { field: "Fields", subfield: "Subfields", topic: "Topics" };

  function facetCard(title, rows, total, kind, { colorVar, note, excludable = true } = {}) {
    const card = el("section", { className: "card facet" }, el("div", { className: "card-head" }, el("span", { textContent: title })));
    const body = el("div", { className: "card-body" });
    if (!rows.length) {
      body.append(el("p", { className: "note", textContent: "Nothing to show for these filters." }));
    } else {
      const max = Math.max(...rows.map((r) => r.count));
      const list = el("ol", { className: "barlist" });
      rows.forEach((r) => {
        const share = total ? r.count / total : 0;
        const bar = el("span", { className: "barlist-bar" });
        bar.style.width = `${(r.count / max) * 100}%`;
        if (colorVar) bar.style.background = `var(${colorVar(r)})`;
        const name = el("span", { className: "barlist-name", textContent: r.name, title: r.name });
        const value = el("span", { className: "barlist-value", textContent: `${fmt(r.count)} · ${pct(share)}` });
        const li = el("li", {}, name, el("span", { className: "barlist-track" }, bar), value);
        if (kind) {
          li.classList.add("is-clickable");
          li.tabIndex = 0;
          li.title = `Show only works with ${r.name}`;
          const pick = () => { labels[kind] = { ...(labels[kind] || {}), [r.id]: r.name }; addValue(kind, r.id); };
          li.addEventListener("click", pick);
          li.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
          if (excludable) {
            const x = el("button", { type: "button", className: "barlist-exclude", textContent: "−", title: `Leave out ${r.name}` });
            x.setAttribute("aria-label", `Leave out ${r.name}`);
            x.addEventListener("click", (e) => { e.stopPropagation(); labels[kind] = { ...(labels[kind] || {}), [r.id]: r.name }; addValue(kind, r.id, true); });
            li.append(x);
          }
        }
        list.append(li);
      });
      body.append(list);
    }
    if (note) body.append(el("p", { className: "note", textContent: note }));
    card.append(body);
    return card;
  }

  function renderFacets(d) {
    const b = d.breakdowns;
    const total = d.metrics.works;
    const topics = b.topics.level
      ? facetCard(TOPIC_TITLE[b.topics.level], b.topics.rows, total, b.topics.level, { note: "Primary topic of each work. Click to drill down." })
      : null;
    const imp = d.impact;
    const fwci = facetCard("FWCI distribution", imp.bands, imp.works_with_fwci, null, {
      colorVar: (r) => (["0", "0-0.5", "0.5-1"].includes(r.id) ? "--text-secondary" : "--series-1"),
      note: imp.works_with_fwci
        ? `Exact counts of the ${fmt(imp.works_with_fwci)} works with an FWCI (1 = world average for the field and year). ` +
          (imp.exact ? "The mean and median use every work." :
            `The mean adds the ${fmt(imp.top_works_in_full)} highest-FWCI works in full to a fixed random sample of ${fmt(imp.sample_size)} of the rest.`)
        : null,
    });
    const collab = facetCard("Co-author sectors", b.collaboration, total, null,
      { note: "Works with at least one co-author from an institution of this kind." });
    document.getElementById("facets").replaceChildren(...[
      fwci,
      topics,
      facetCard("Work types", b.types, total, "types"),
      facetCard("Open access status", b.oa, total, "oa", { colorVar: (r) => `--oa-${r.id}` }),
      collab,
      facetCard("Co-author countries", b.countries, total, "country", { note: "The institution's own country is left out." }),
      facetCard("Partner institutions", b.partners, total, "partner"),
      facetCard("Venues", b.sources, total, "source"),
      facetCard("Venue types", b.source_types, total, "source_type"),
      facetCard("Funders", b.funders, total, "funder"),
      facetCard("Sustainable Development Goals", b.sdgs, total, "sdg"),
      facetCard("Keywords", b.keywords, total, "keyword"),
      facetCard("Languages", b.languages, total, "lang"),
      facetCard("Licences", b.licenses, total, "license"),
    ].filter(Boolean));
  }

  function renderTopWorks(works) {
    const table = document.getElementById("top-works");
    table.replaceChildren(el("tr", {}, ...["Title", "Year", "Venue", "Citations", "FWCI"].map((h) => el("th", { scope: "col", textContent: h }))));
    if (!works.length) {
      table.append(el("tr", {}, el("td", { colSpan: 5, textContent: "No works match these filters." })));
      return;
    }
    works.forEach((w) => {
      const link = el("a", { href: w.doi || `https://openalex.org/works/${w.id}`, target: "_blank", rel: "noopener", textContent: w.title });
      table.append(el("tr", {},
        el("th", { scope: "row", className: "work-title" }, link),
        el("td", { textContent: w.year ?? "–" }),
        el("td", { className: "work-venue", textContent: w.source || "–" }),
        el("td", { textContent: fmt(w.cited_by_count) }),
        el("td", { textContent: w.fwci == null ? "–" : w.fwci.toFixed(1) })));
    });
  }

  function render(d) {
    const inst = d.institution;
    document.getElementById("inst-name").textContent = inst.name || inst.id;
    document.title = `${inst.name || inst.id} · uni-analytics`;
    const meta = document.getElementById("inst-meta");
    meta.replaceChildren(
      [inst.type, inst.country_code].filter(Boolean).join(" · "),
      " · ",
      el("a", { href: `https://openalex.org/institutions/${inst.id}`, target: "_blank", rel: "noopener", textContent: "OpenAlex record" }),
    );
    if (inst.homepage_url) meta.append(" · ", el("a", { href: inst.homepage_url, target: "_blank", rel: "noopener", textContent: "website" }));
    meta.append(" · ", el("a", { href: `compare.html?ids=${inst.id}`, textContent: "Compare with peers" }),
      " · ", el("a", { href: `compare.html?ids=${inst.id}#funding`, textContent: "EU funding" }));
    renderKpis(d.metrics, d.impact);
    renderAllTime(inst);
    output.hidden = false;
    renderYears(d.per_year);
    renderFacets(d);
    renderTopWorks(d.top_works);
  }

  async function load() {
    const seq = ++requestSeq;
    statusEl.classList.remove("is-error");
    statusEl.textContent = "Loading data from OpenAlex…";
    output.classList.add("is-loading");
    const api = client();
    const start = api.requests;
    const ticker = setInterval(() => {
      if (seq === requestSeq && api.requests > start) {
        statusEl.textContent = `Loading data from OpenAlex… ${api.requests - start} requests so far`;
      }
    }, 400);
    try {
      if (!INSTITUTION) throw new Error("That is not an OpenAlex institution id. Search for one on the home page.");
      const data = await profileWithLabels(api, parseFilters(params(), INSTITUTION));
      if (seq !== requestSeq) return;  // a newer request is on its way
      lastData = data;
      labels = data.filter_labels || {};
      renderChips();
      statusEl.textContent = data.metrics.works ? "" : "No works match these filters.";
      render(data);
    } catch (err) {
      if (seq !== requestSeq) return;
      statusEl.replaceChildren(errorNode(err));
      statusEl.classList.add("is-error");
    } finally {
      clearInterval(ticker);
      if (seq === requestSeq) output.classList.remove("is-loading");
    }
  }

  // Charts read colours from CSS, so redraw when the colour scheme flips.
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (lastData) render(lastData); });

  syncControls();
  load();
}
