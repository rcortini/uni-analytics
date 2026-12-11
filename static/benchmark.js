document.addEventListener("DOMContentLoaded", () => {
  const MAX = parseInt(document.getElementById("max-n").textContent, 10);
  // Okabe-Ito colour-blind-safe palette
  const COLORS = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#56B4E9", "#D55E00"];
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
  let debounce;

  const shortId = (url) => url.split("/").pop();

  function renderSelected() {
    list.innerHTML = "";
    selected.forEach((inst, i) => {
      const li = document.createElement("li");
      li.style.borderColor = COLORS[i % COLORS.length];
      li.textContent = inst.name + " ";
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.title = "Remove";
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
      const resp = await fetch(`https://api.openalex.org/autocomplete/institutions?q=${encodeURIComponent(q)}`);
      const data = await resp.json();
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

  function lineChart(key, canvasId, data, field, opts = {}) {
    if (charts[key]) charts[key].destroy();
    charts[key] = new Chart(document.getElementById(canvasId), {
      type: "line",
      data: {
        labels: data.year_list,
        datasets: data.institutions.map((inst, i) => ({
          label: inst.name,
          data: inst[field].map((v) => (v === null ? null : opts.percent ? v * 100 : v)),
          borderColor: COLORS[i % COLORS.length],
          backgroundColor: COLORS[i % COLORS.length],
          pointRadius: 2,
          spanGaps: false,
        })),
      },
      options: {
        interaction: { mode: "index", intersect: false },
        scales: {
          y: {
            beginAtZero: true,
            max: opts.percent ? 100 : undefined,
            ticks: { callback: (v) => (opts.percent ? v + "%" : Number(v).toLocaleString()) },
          },
        },
        plugins: {
          tooltip: {
            callbacks: {
              label: (c) => `${c.dataset.label}: ${opts.percent ? c.parsed.y.toFixed(1) + "%" : c.parsed.y.toLocaleString()}`,
            },
          },
        },
      },
    });
  }

  function oaStatusChart(data) {
    if (charts.oaStatus) charts.oaStatus.destroy();
    const keys = new Set();
    data.institutions.forEach((inst) => Object.keys(inst.oa_status).forEach((k) => keys.add(k)));
    const ordered = OA_ORDER.filter((k) => keys.has(k)).concat([...keys].filter((k) => !OA_ORDER.includes(k)));
    const statusColors = { diamond: "#56B4E9", gold: "#E69F00", hybrid: "#CC79A7", green: "#009E73", bronze: "#D55E00", closed: "#999999" };
    charts.oaStatus = new Chart(document.getElementById("chart-oa-status"), {
      type: "bar",
      data: {
        labels: data.institutions.map((i) => i.name),
        datasets: ordered.map((k) => ({
          label: k,
          backgroundColor: statusColors[k] || "#777",
          data: data.institutions.map((inst) => {
            const total = Object.values(inst.oa_status).reduce((a, b) => a + b, 0);
            return total ? ((inst.oa_status[k] || 0) / total) * 100 : 0;
          }),
        })),
      },
      options: {
        indexAxis: "y",
        scales: { x: { stacked: true, max: 100, ticks: { callback: (v) => v + "%" } }, y: { stacked: true } },
        plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.x.toFixed(1)}%` } } },
      },
    });
  }

  const fmt = (v, digits = 0) => (v === null || v === undefined ? "–" : Number(v).toLocaleString(undefined, { maximumFractionDigits: digits }));
  const pct = (v) => (v === null || v === undefined ? "–" : (v * 100).toFixed(1) + "%");

  function renderTable(data) {
    const rows = [
      ["Country", (t, i) => i.country || "–"],
      [`Publications ${data.year_from}–${data.year_to}`, (t) => fmt(t.publications_in_range)],
      [`Open-access share ${data.year_from}–${data.year_to}`, (t) => pct(t.oa_share_in_range)],
      ["Works (all time)", (t) => fmt(t.works_count_all_time)],
      ["Citations (all time)", (t) => fmt(t.cited_by_count_all_time)],
      ["h-index", (t) => fmt(t.h_index)],
      ["i10-index", (t) => fmt(t.i10_index)],
      ["2-year mean citedness", (t) => fmt(t.two_year_mean_citedness, 2)],
    ];
    const table = document.getElementById("summary-table");
    table.innerHTML = "";
    const head = table.insertRow();
    head.appendChild(document.createElement("th"));
    data.institutions.forEach((inst, i) => {
      const th = document.createElement("th");
      th.textContent = inst.name;
      th.style.borderBottom = `3px solid ${COLORS[i % COLORS.length]}`;
      head.appendChild(th);
    });
    rows.forEach(([label, fn]) => {
      const tr = table.insertRow();
      const th = document.createElement("th");
      th.textContent = label;
      tr.appendChild(th);
      data.institutions.forEach((inst) => { tr.insertCell().textContent = fn(inst.totals, inst); });
    });
  }

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    statusEl.textContent = "Loading from OpenAlex…";
    const params = new URLSearchParams({ ids: selected.map((s) => s.id).join(","), from: yearFrom.value, to: yearTo.value });
    try {
      const resp = await fetch(`/api/benchmark?${params}`);
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || resp.statusText);
      data.year_list = data.institutions.length ? data.institutions[0].years : [];
      renderTable(data);
      lineChart("pubs", "chart-pubs", data, "publications");
      lineChart("oa", "chart-oa", data, "oa_share", { percent: true });
      lineChart("cites", "chart-cites", data, "citations_received");
      oaStatusChart(data);
      document.getElementById("results").hidden = false;
      statusEl.textContent = "";
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`;
    } finally {
      btn.disabled = selected.length === 0;
    }
  });

  renderSelected();
});
