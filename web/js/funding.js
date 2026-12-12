// EU funding page: CORDIS projects per institution (funding-data.js), side by
// side for up to MAX institutions. State in the URL: ?ids=I1,I2&from=2007&to=2027.
import { client, normalizeInstitutionId } from "./openalex.js";
import { initShell, errorNode } from "./shell.js";
import { institutionPicker } from "./picker.js";
import { compareFunding, MAX_INSTITUTIONS, FIRST_YEAR, PROGRAMMES, ACTIONS } from "./funding-data.js";

initShell();
{
  const MAX = MAX_INSTITUTIONS;
  document.getElementById("max-n").textContent = MAX;
  const input = document.getElementById("compare-search");
  const box = document.getElementById("compare-suggestions");
  const list = document.getElementById("selected-list");
  const btn = document.getElementById("compare-btn");
  const statusEl = document.getElementById("status");
  const yearFrom = document.getElementById("year-from");
  const yearTo = document.getElementById("year-to");
  yearTo.value = new Date().getFullYear() + 1;

  const selected = [];
  const charts = {};
  let lastData = null;

  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const seriesColor = (i) => cssVar(`--series-${(i % 8) + 1}`);
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((c) => c != null));
    return node;
  };
  const fmt = (v, digits = 0) => (v == null ? "–" : Number(v).toLocaleString(undefined, { maximumFractionDigits: digits }));
  const meur = (v) => (v == null ? "–" : `€${(v / 1e6).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`);

  function setStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.classList.toggle("is-error", isError && Boolean(text));
  }

  function renderSelected() {
    list.innerHTML = "";
    selected.forEach((inst, i) => {
      const li = el("li", {}, inst.name);
      li.style.setProperty("--chip-color", seriesColor(i));
      const x = el("button", { type: "button", textContent: "×" });
      x.setAttribute("aria-label", `Remove ${inst.name}`);
      x.addEventListener("click", () => { selected.splice(i, 1); renderSelected(); });
      li.appendChild(x);
      list.appendChild(li);
    });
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

  function baseOptions() {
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

  function lineChart(key, canvasId, data, pick, money) {
    charts[key]?.destroy();
    const options = baseOptions();
    options.interaction = { mode: "index", intersect: false };
    options.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${money ? meur(c.parsed.y * 1e6) : fmt(c.parsed.y)}` };
    charts[key] = new Chart(document.getElementById(canvasId), {
      type: "line",
      data: {
        labels: data.institutions[0]?.years || [],
        datasets: data.institutions.map((inst, i) => ({
          label: inst.name, data: pick(inst).map((v) => (money ? v / 1e6 : v)),
          borderColor: seriesColor(i), backgroundColor: seriesColor(i), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4,
        })),
      },
      options,
    });
  }

  function programmeChart(data) {
    charts.programme?.destroy();
    const options = baseOptions();
    options.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${meur(c.parsed.y * 1e6)}` };
    charts.programme = new Chart(document.getElementById("chart-programme"), {
      type: "bar",
      data: {
        labels: PROGRAMMES,
        datasets: data.institutions.map((inst, i) => ({
          label: inst.name, backgroundColor: seriesColor(i), barPercentage: 0.8,
          data: PROGRAMMES.map((p) => inst.by_programme[p].contribution / 1e6),
        })),
      },
      options,
    });
  }

  function actionChart(data) {
    charts.action?.destroy();
    const options = baseOptions();
    options.indexAxis = "y";
    options.scales = {
      x: { stacked: true, max: 100, grid: { color: cssVar("--grid") }, border: { display: false },
           ticks: { color: cssVar("--text-secondary"), callback: (v) => v + "%" } },
      y: { stacked: true, grid: { display: false }, border: { color: cssVar("--grid") }, ticks: { color: cssVar("--text-secondary") } },
    };
    options.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${c.parsed.x.toFixed(1)}%` };
    charts.action = new Chart(document.getElementById("chart-action"), {
      type: "bar",
      data: {
        labels: data.institutions.map((i) => i.name),
        datasets: ACTIONS.map((a, k) => ({
          label: a, backgroundColor: seriesColor(k), borderColor: cssVar("--surface-1"), borderWidth: { left: 1, right: 1 },
          barPercentage: 0.7,
          data: data.institutions.map((inst) => {
            const total = inst.totals.contribution;
            return total ? (inst.by_action[a].contribution / total) * 100 : 0;
          }),
        })),
      },
      options,
    });
  }

  function renderTable(data) {
    const rows = [
      ["Country", (i) => i.country || "–"],
      ["Projects", (i) => fmt(i.totals.projects)],
      ["Coordinated or hosted", (i) => fmt(i.totals.coordinated)],
      ["EC contribution", (i) => meur(i.totals.contribution)],
      ["Mean EC contribution per project", (i) => (i.totals.projects ? meur(i.totals.contribution / i.totals.projects) : "–")],
      ["ERC grants", (i) => fmt(i.totals.erc_grants)],
      ...PROGRAMMES.map((p) => [`${p}: projects (EC contribution)`, (i) => `${fmt(i.by_programme[p].projects)} (${meur(i.by_programme[p].contribution)})`]),
      ...ACTIONS.filter((a) => a !== "Other").map((a) => [`${a}: projects`, (i) => fmt(i.by_action[a].projects)]),
      ["Median participants per project", (i) => fmt(i.totals.median_partners)],
      ["Projects added from the CORDIS map", (i) => fmt(i.coverage.filled)],
    ];
    const table = document.getElementById("summary-table");
    table.innerHTML = "";
    const head = table.createTHead().insertRow();
    head.appendChild(document.createElement("th"));
    data.institutions.forEach((inst, i) => {
      const key = el("span", { className: "inst-key" });
      key.style.background = seriesColor(i);
      head.appendChild(el("th", { scope: "col" }, key, el("a", { href: `institution.html?id=${inst.id}`, textContent: inst.name })));
    });
    const body = table.createTBody();
    rows.forEach(([label, fn]) => {
      const tr = body.insertRow();
      tr.appendChild(el("th", { scope: "row", textContent: label }));
      data.institutions.forEach((inst) => { tr.insertCell().textContent = fn(inst); });
    });
  }

  function renderTopProjects(data) {
    const root = document.getElementById("top-projects");
    root.replaceChildren(...data.institutions.map((inst, i) => {
      const key = el("span", { className: "inst-key" });
      key.style.background = seriesColor(i);
      const table = el("table", { className: "summary works-table" });
      const head = table.createTHead().insertRow();
      ["Project", "Scheme", "Start", "Role", "Participants", "EC contribution"].forEach((t) => head.appendChild(el("th", { textContent: t })));
      const body = table.createTBody();
      for (const p of inst.projects.slice(0, 10)) {
        const tr = body.insertRow();
        tr.append(
          el("th", { className: "work-title", scope: "row" }, el("a", {
            href: `https://cordis.europa.eu/project/id/${encodeURIComponent(p.project_id)}`, target: "_blank", rel: "noopener",
            textContent: p.title || p.project_id,
          })),
          el("td", { className: "work-venue", textContent: p.scheme.replace(/^[A-Z0-9]+ - /, "") || "–" }),
          el("td", { textContent: p.start_year ?? "–" }),
          el("td", { textContent: p.role === "lead" ? (p.action === "ERC" ? "host" : "coordinator") : p.role.replace(/_/g, " ") }),
          el("td", { textContent: fmt(p.participants) }),
          el("td", { textContent: meur(p.contribution) }),
        );
      }
      return el("details", { className: "card chart-table", open: i === 0 },
        el("summary", {}, key, `${inst.name}: ${fmt(inst.totals.projects)} projects`),
        el("div", { className: "table-scroll" }, table));
    }));
  }

  function renderCoverage(data) {
    const note = document.getElementById("coverage-note");
    const parts = data.institutions.map((inst) => {
      const pics = inst.coverage.pics.map((p) => `${p.name} (PIC ${p.pic}, via ${p.source})`).join("; ");
      return inst.coverage.filled
        ? `${inst.name}: ${fmt(inst.coverage.openalex)} projects linked by OpenAlex, ${fmt(inst.coverage.filled)} added from the CORDIS map${pics ? ` for ${pics}` : ""}.`
        : `${inst.name}: ${fmt(inst.coverage.openalex)} projects linked by OpenAlex.`;
    });
    const generated = data.institutions.find((i) => i.coverage.fill_generated)?.coverage.fill_generated;
    note.textContent = parts.join(" ") + (generated ? ` CORDIS map built ${generated.slice(0, 10)}.` : " The CORDIS map is not available here, so only OpenAlex's links are used.");
  }

  function draw(data) {
    renderTable(data);
    lineChart("money", "chart-money", data, (i) => i.per_year.contribution, true);
    lineChart("projects", "chart-projects", data, (i) => i.per_year.projects, false);
    programmeChart(data);
    actionChart(data);
    renderTopProjects(data);
    renderCoverage(data);
  }

  async function run() {
    btn.disabled = true;
    setStatus("Loading projects from OpenAlex… a few requests per institution, more for large ones.");
    const ids = selected.map((s) => s.id);
    const from = parseInt(yearFrom.value, 10) || FIRST_YEAR;
    const to = parseInt(yearTo.value, 10) || null;
    const p = new URLSearchParams({ ids: ids.join(","), from });
    if (to) p.set("to", to);
    history.replaceState(null, "", `?${p}`);
    try {
      const data = await compareFunding(client(), ids, { yearFrom: from, yearTo: to });
      lastData = data;
      document.getElementById("results").hidden = false;
      draw(data);
      setStatus(data.institutions.every((i) => !i.totals.projects) ? "No EU-funded projects found for these institutions and years." : "");
    } catch (err) {
      statusEl.replaceChildren(errorNode(err, ""));
      statusEl.classList.add("is-error");
    } finally {
      btn.disabled = selected.length === 0;
    }
  }
  btn.addEventListener("click", run);

  async function restore() {
    const p = new URLSearchParams(location.search);
    const ids = [...new Set((p.get("ids") || p.get("id") || "").split(",").map(normalizeInstitutionId).filter(Boolean))].slice(0, MAX);
    if (p.get("from")) yearFrom.value = p.get("from");
    if (p.get("to")) yearTo.value = p.get("to");
    if (!ids.length) return;
    let names = {};
    try {
      const data = await client().get("institutions", { filter: "openalex_id:" + ids.join("|"), per_page: 50, select: "id,display_name" });
      names = Object.fromEntries((data.results || []).map((r) => [normalizeInstitutionId(r.id), r.display_name]));
    } catch { /* names are cosmetic */ }
    ids.forEach((id) => selected.push({ id, name: names[id] || id }));
    renderSelected();
    run();
  }

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    renderSelected();
    if (lastData) draw(lastData);
  });

  renderSelected();
  restore();
}
