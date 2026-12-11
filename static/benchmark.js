// Benchmark institutions: pick up to MAX institutions, ask /api/benchmark,
// draw a summary table and four Chart.js charts. Colours come from the CSS
// tokens in style.css, so light and dark mode match the rest of the app.
if (window.Chart) Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
document.addEventListener("DOMContentLoaded", () => {
  const MAX = parseInt(document.getElementById("max-n").textContent, 10);
  const OA_ORDER = ["diamond", "gold", "hybrid", "green", "bronze", "closed"];

  const input = document.getElementById("compare-search");
  const box = document.getElementById("compare-suggestions");
  const list = document.getElementById("selected-list");
  const btn = document.getElementById("compare-btn");
  const statusEl = document.getElementById("status");
  const yearFrom = document.getElementById("year-from");
  const yearTo = document.getElementById("year-to");
  yearTo.value = new Date().getFullYear() - 1;

  const selected = []; // {id, name}
  const charts = {};
  let lastData = null;
  let debounce;

  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const seriesColor = (i) => cssVar(`--series-${(i % 8) + 1}`);
  const shortId = (url) => url.split("/").pop();

  function setStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.classList.toggle("is-error", isError && Boolean(text));
  }

  function renderSelected() {
    list.innerHTML = "";
    selected.forEach((inst, i) => {
      const li = document.createElement("li");
      li.style.setProperty("--chip-color", seriesColor(i));
      li.append(inst.name);
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.setAttribute("aria-label", `Remove ${inst.name}`);
      x.addEventListener("click", () => { selected.splice(i, 1); renderSelected(); });
      li.appendChild(x);
      list.appendChild(li);
    });
    btn.disabled = selected.length === 0;
    input.disabled = selected.length >= MAX;
    input.placeholder = selected.length >= MAX ? `Maximum of ${MAX} reached` : "Add an institution (type 3+ letters)";
  }

  input.addEventListener("input", () => {
    clearTimeout(debounce);
    const q = input.value.trim();
    if (q.length < 3) { box.style.display = "none"; return; }
    debounce = setTimeout(async () => {
      let data;
      try {
        const resp = await fetch(`https://api.openalex.org/autocomplete/institutions?q=${encodeURIComponent(q)}`);
        data = await resp.json();
      } catch (err) {
        setStatus("Could not load suggestions from OpenAlex in this browser.", true);
        return;
      }
      box.innerHTML = "";
      if (!data.results || !data.results.length) { box.style.display = "none"; return; }
      data.results.forEach((item) => {
        const div = document.createElement("div");
        div.className = "suggestion-item";
        div.textContent = item.hint ? `${item.display_name} (${item.hint})` : item.display_name;
        div.addEventListener("click", () => {
          const id = shortId(item.id);
          if (!selected.some((s) => s.id === id) && selected.length < MAX) {
            selected.push({ id, name: item.display_name });
            renderSelected();
          }
          input.value = "";
          box.style.display = "none";
        });
        box.appendChild(div);
      });
      box.style.display = "block";
    }, 250);
  });

  document.addEventListener("click", (e) => { if (e.target !== input) box.style.display = "none"; });

  function baseOptions() {
    const text = cssVar("--text-secondary");
    const grid = cssVar("--grid");
    return {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: "bottom", labels: { color: text, boxWidth: 10, boxHeight: 10, usePointStyle: false } },
        tooltip: {
          backgroundColor: cssVar("--surface-1"),
          titleColor: cssVar("--text-primary"),
          bodyColor: cssVar("--text-primary"),
          borderColor: cssVar("--border"),
          borderWidth: 1,
        },
      },
      scales: {
        x: { grid: { display: false }, border: { color: grid }, ticks: { color: text, maxRotation: 0, autoSkipPadding: 12 } },
        y: { grid: { color: grid }, border: { display: false }, ticks: { color: text } },
      },
    };
  }

  function lineChart(key, canvasId, data, field, opts = {}) {
    if (charts[key]) charts[key].destroy();
    const options = baseOptions();
    options.interaction = { mode: "index", intersect: false };
    options.scales.y.beginAtZero = true;
    if (opts.percent) options.scales.y.max = 100;
    options.scales.y.ticks.callback = (v) => (opts.percent ? v + "%" : Number(v).toLocaleString());
    options.plugins.tooltip.callbacks = {
      label: (c) => ` ${c.dataset.label}: ${opts.percent ? c.parsed.y.toFixed(1) + "%" : c.parsed.y.toLocaleString()}`,
    };
    charts[key] = new Chart(document.getElementById(canvasId), {
      type: "line",
      data: {
        labels: data.year_list,
        datasets: data.institutions.map((inst, i) => ({
          label: inst.name,
          data: inst[field].map((v) => (v === null ? null : opts.percent ? v * 100 : v)),
          borderColor: seriesColor(i),
          backgroundColor: seriesColor(i),
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          spanGaps: false,
        })),
      },
      options,
    });
  }

  function oaStatusChart(data) {
    if (charts.oaStatus) charts.oaStatus.destroy();
    const keys = new Set();
    data.institutions.forEach((inst) => Object.keys(inst.oa_status).forEach((k) => keys.add(k)));
    const ordered = OA_ORDER.filter((k) => keys.has(k)).concat([...keys].filter((k) => !OA_ORDER.includes(k)));
    const options = baseOptions();
    options.indexAxis = "y";
    options.scales = {
      x: { stacked: true, max: 100, grid: { color: cssVar("--grid") }, border: { display: false },
           ticks: { color: cssVar("--text-secondary"), callback: (v) => v + "%" } },
      y: { stacked: true, grid: { display: false }, border: { color: cssVar("--grid") }, ticks: { color: cssVar("--text-secondary") } },
    };
    options.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${c.parsed.x.toFixed(1)}%` };
    charts.oaStatus = new Chart(document.getElementById("chart-oa-status"), {
      type: "bar",
      data: {
        labels: data.institutions.map((i) => i.name),
        datasets: ordered.map((k) => ({
          label: k,
          backgroundColor: cssVar(`--oa-${k}`) || cssVar("--oa-closed"),
          borderColor: cssVar("--surface-1"),
          borderWidth: { left: 1, right: 1 },
          barPercentage: 0.7,
          data: data.institutions.map((inst) => {
            const total = Object.values(inst.oa_status).reduce((a, b) => a + b, 0);
            return total ? ((inst.oa_status[k] || 0) / total) * 100 : 0;
          }),
        })),
      },
      options,
    });
  }

  // FWCI bands: greys below the world average, deepening blues above it.
  function bandColor(i, n) {
    const hex = cssVar("--series-1").replace("#", "");
    const [r, g, b] = [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16));
    if (i < 3) return `rgba(128, 128, 128, ${0.25 + 0.2 * i})`;
    return `rgba(${r}, ${g}, ${b}, ${0.35 + (0.65 * (i - 3)) / Math.max(1, n - 4)})`;
  }

  function fwciChart(data) {
    if (charts.fwci) charts.fwci.destroy();
    const bands = data.institutions[0]?.impact?.bands || [];
    const options = baseOptions();
    options.indexAxis = "y";
    options.scales = {
      x: { stacked: true, max: 100, grid: { color: cssVar("--grid") }, border: { display: false },
           ticks: { color: cssVar("--text-secondary"), callback: (v) => v + "%" } },
      y: { stacked: true, grid: { display: false }, border: { color: cssVar("--grid") }, ticks: { color: cssVar("--text-secondary") } },
    };
    options.plugins.tooltip.callbacks = { label: (c) => ` FWCI ${c.dataset.label}: ${c.parsed.x.toFixed(1)}%` };
    charts.fwci = new Chart(document.getElementById("chart-fwci"), {
      type: "bar",
      data: {
        labels: data.institutions.map((i) => i.name),
        datasets: bands.map((b, k) => ({
          label: b.name,
          backgroundColor: bandColor(k, bands.length),
          borderColor: cssVar("--surface-1"),
          borderWidth: { left: 1, right: 1 },
          barPercentage: 0.7,
          data: data.institutions.map((inst) => ((inst.impact.bands[k] || {}).share || 0) * 100),
        })),
      },
      options,
    });
  }

  const fmt = (v, digits = 0) => (v === null || v === undefined ? "–" : Number(v).toLocaleString(undefined, { maximumFractionDigits: digits }));
  const pct = (v) => (v === null || v === undefined ? "–" : (v * 100).toFixed(1) + "%");

  const withCi = (v, pair, exact) => {
    if (v === null || v === undefined) return "–";
    if (exact || !pair) return v.toFixed(2);
    return `${v.toFixed(2)} (${pair[0].toFixed(2)}–${pair[1].toFixed(2)})`;
  };

  function renderTable(data) {
    const rows = [
      ["Country", (t, i) => i.country || "–"],
      [`Publications ${data.year_from}–${data.year_to}`, (t) => fmt(t.publications_in_range)],
      [`Open-access share ${data.year_from}–${data.year_to}`, (t) => pct(t.oa_share_in_range)],
      ["Mean FWCI (95% CI)", (t, i) => withCi(t.fwci_mean, t.fwci_mean_ci, i.impact.exact)],
      ["Median FWCI (95% CI)", (t, i) => withCi(t.fwci_median, t.fwci_median_ci, i.impact.exact)],
      ["FWCI 1 or above", (t) => pct(t.fwci_above_1_share)],
      ["Top 10% cited", (t) => pct(t.top10_share)],
      ["Top 1% cited", (t) => pct(t.top1_share)],
      ["Works (all time)", (t) => fmt(t.works_count_all_time)],
      ["Citations (all time)", (t) => fmt(t.cited_by_count_all_time)],
      ["h-index", (t) => fmt(t.h_index)],
      ["i10-index", (t) => fmt(t.i10_index)],
      ["2-year mean citedness", (t) => fmt(t.two_year_mean_citedness, 2)],
    ];
    const table = document.getElementById("summary-table");
    table.innerHTML = "";
    const head = table.createTHead().insertRow();
    head.appendChild(document.createElement("th"));
    data.institutions.forEach((inst, i) => {
      const th = document.createElement("th");
      th.scope = "col";
      const key = document.createElement("span");
      key.className = "inst-key";
      key.style.background = seriesColor(i);
      th.append(key, inst.name);
      head.appendChild(th);
    });
    const body = table.createTBody();
    rows.forEach(([label, fn]) => {
      const tr = body.insertRow();
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = label;
      tr.appendChild(th);
      data.institutions.forEach((inst) => { tr.insertCell().textContent = fn(inst.totals, inst); });
    });
  }

  function draw(data) {
    renderTable(data);
    lineChart("pubs", "chart-pubs", data, "publications");
    lineChart("oa", "chart-oa", data, "oa_share", { percent: true });
    lineChart("cites", "chart-cites", data, "citations_received");
    oaStatusChart(data);
    fwciChart(data);
  }

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    setStatus("Loading from OpenAlex…");
    const params = new URLSearchParams({ ids: selected.map((s) => s.id).join(","), from: yearFrom.value, to: yearTo.value });
    try {
      const resp = await fetch(`/api/benchmark?${params}`);
      let data;
      try {
        data = await resp.json();
      } catch (e) {
        throw new Error(`The server answered ${resp.status} ${resp.statusText} without details. Check the terminal running the app.`);
      }
      if (!resp.ok) throw new Error(data.error || resp.statusText);
      data.year_list = data.institutions.length ? data.institutions[0].years : [];
      lastData = data;
      document.getElementById("results").hidden = false;
      draw(data);
      setStatus("");
    } catch (err) {
      setStatus(err.message, true);
    } finally {
      btn.disabled = selected.length === 0;
    }
  });

  // Redraw with the other palette when the system switches between light and dark.
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    renderSelected();
    if (lastData) draw(lastData);
  });

  renderSelected();
});
