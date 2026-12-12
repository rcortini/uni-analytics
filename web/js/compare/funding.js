// EU funding section: FP7, Horizon 2020, Horizon Europe and ERC projects from
// CORDIS via OpenAlex awards, plus the weekly CORDIS fill-in (funding-data.js).
import { compareFunding, FIRST_YEAR, PROGRAMMES, ACTIONS } from "../funding-data.js";
import { el, fmt, meur, seriesColor, swatch, baseOptions, institutionTable, stackedShareConfig, lineConfig, chartSet } from "./ui.js";

const chart = chartSet();
const $ = (id) => document.getElementById(id);

export const id = "funding";
export const loadingText = "Loading EU projects… a few requests per institution, more for large ones.";

/** EU framework programmes in CORDIS start in 2007, so earlier years are clamped. */
export const fundingYears = (from, to) => ({ from: Math.max(from || FIRST_YEAR, FIRST_YEAR), to });

export async function load({ client, ids, from, to }) {
  const y = fundingYears(from, to);
  const data = await compareFunding(client, ids, { yearFrom: y.from, yearTo: y.to });
  return { ...data, year_from: y.from, year_to: y.to };
}

function programmeConfig(data) {
  const options = baseOptions();
  options.plugins.tooltip.callbacks = { label: (c) => ` ${c.dataset.label}: ${meur(c.parsed.y * 1e6)}` };
  return {
    type: "bar",
    data: {
      labels: PROGRAMMES,
      datasets: data.institutions.map((inst, i) => ({
        label: inst.name, backgroundColor: seriesColor(i), barPercentage: 0.8,
        data: PROGRAMMES.map((p) => inst.by_programme[p].contribution / 1e6),
      })),
    },
    options,
  };
}

function renderTopProjects(data) {
  $("top-projects").replaceChildren(...data.institutions.map((inst, i) => {
    const table = el("table", { className: "summary works-table" });
    const head = table.createTHead().insertRow();
    ["Project", "Scheme", "Start", "Role", "Participants", "EC contribution"].forEach((t) => head.appendChild(el("th", { textContent: t })));
    const body = table.createTBody();
    for (const p of inst.projects.slice(0, 10)) {
      body.insertRow().append(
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
      el("summary", {}, swatch(i), `${inst.name}: ${fmt(inst.totals.projects)} projects`),
      el("div", { className: "table-scroll" }, table));
  }));
}

function renderCoverage(data) {
  const parts = data.institutions.map((inst) => {
    const pics = inst.coverage.pics.map((p) => `${p.name} (PIC ${p.pic}, via ${p.source})`).join("; ");
    return inst.coverage.filled
      ? `${inst.name}: ${fmt(inst.coverage.openalex)} projects linked by OpenAlex, ${fmt(inst.coverage.filled)} added from the CORDIS map${pics ? ` for ${pics}` : ""}.`
      : `${inst.name}: ${fmt(inst.coverage.openalex)} projects linked by OpenAlex.`;
  });
  const generated = data.institutions.find((i) => i.coverage.fill_generated)?.coverage.fill_generated;
  $("coverage-note").textContent = parts.join(" ") +
    (generated ? ` CORDIS map built ${generated.slice(0, 10)}.` : " The CORDIS map is not available here, so only OpenAlex's links are used.");
}

export function draw(data) {
  $("funding-range").textContent = `${data.year_from}–${data.year_to}`;
  institutionTable($("funding-table"), data.institutions, [
    ["Projects", (i) => fmt(i.totals.projects)],
    ["Coordinated or hosted", (i) => fmt(i.totals.coordinated)],
    ["EC contribution", (i) => meur(i.totals.contribution)],
    ["Mean EC contribution per project", (i) => (i.totals.projects ? meur(i.totals.contribution / i.totals.projects) : "–")],
    ["ERC grants", (i) => fmt(i.totals.erc_grants)],
    ...PROGRAMMES.map((p) => [`${p}: projects (EC contribution)`, (i) => `${fmt(i.by_programme[p].projects)} (${meur(i.by_programme[p].contribution)})`]),
    ...ACTIONS.filter((a) => a !== "Other").map((a) => [`${a}: projects`, (i) => fmt(i.by_action[a].projects)]),
    ["Median participants per project", (i) => fmt(i.totals.median_partners)],
    ["Projects added from the CORDIS map", (i) => fmt(i.coverage.filled)],
  ]);
  const insts = data.institutions;
  const labels = insts[0]?.years || [];
  chart("money", $("chart-money"), lineConfig(labels, insts, (i) => i.per_year.contribution.map((v) => v / 1e6),
    { format: (v) => meur(v * 1e6) }));
  chart("projects", $("chart-projects"), lineConfig(labels, insts, (i) => i.per_year.projects));
  chart("programme", $("chart-programme"), programmeConfig(data));
  chart("action", $("chart-action"), stackedShareConfig(insts, ACTIONS.map((a, k) => ({
    label: a, color: seriesColor(k),
    data: insts.map((inst) => (inst.totals.contribution ? (inst.by_action[a].contribution / inst.totals.contribution) * 100 : 0)),
  }))));
  renderTopProjects(data);
  renderCoverage(data);
}

export const empty = (data) => data.institutions.every((i) => !i.totals.projects);
