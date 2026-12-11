// Draws publications-per-year charts from the app's own JSON API.
// OpenAlex is called by the server (API key + cache), never from here.
if (window.Chart) Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;

function cssVar(el, name) {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

function fillTable(figure, years, counts) {
  const tbody = figure.querySelector(".chart-table tbody");
  tbody.replaceChildren();
  years.forEach((year, i) => {
    const row = document.createElement("tr");
    const yearCell = document.createElement("td");
    yearCell.textContent = year;
    const countCell = document.createElement("td");
    countCell.textContent = counts[i].toLocaleString();
    row.append(yearCell, countCell);
    tbody.append(row);
  });
  figure.querySelector(".chart-table").hidden = false;
}

function drawLineChart(figure, label, years, counts) {
  const text = cssVar(figure, "--text-secondary");
  const grid = cssVar(figure, "--grid");
  const color = cssVar(figure, "--series-1");
  const surface = cssVar(figure, "--surface-1");

  return new Chart(figure.querySelector("canvas"), {
    type: "line",
    data: {
      labels: years,
      datasets: [{
        label: label,
        data: counts,
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBorderColor: surface,
        pointHoverBorderWidth: 2,
        tension: 0,
      }],
    },
    options: {
      maintainAspectRatio: false,
      animation: false,
      // Hovering anywhere over a year shows its value.
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },  // one series: the title names it
        tooltip: {
          displayColors: false,
          callbacks: {
            label: (ctx) => `${ctx.parsed.y.toLocaleString()} publications`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { color: grid },
          ticks: { color: text, maxRotation: 0, autoSkipPadding: 12 },
        },
        y: {
          beginAtZero: true,
          grid: { color: grid },
          border: { display: false },
          ticks: { color: text, callback: (v) => Number(v).toLocaleString() },
        },
      },
    },
  });
}

async function loadPublications(figure) {
  const status = figure.querySelector(".chart-status");
  try {
    const response = await fetch(figure.dataset.src);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    if (!data.counts.some((c) => c > 0)) {
      status.textContent = "OpenAlex has no publications for this institution in this period.";
      return;
    }
    status.hidden = true;
    figure.querySelector(".chart-box").hidden = false;
    drawLineChart(figure, figure.dataset.label, data.years, data.counts);
    fillTable(figure, data.years, data.counts);
  } catch (err) {
    status.textContent = `Could not load the data: ${err.message}`;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll("figure[data-src]").forEach(loadPublications);
});
