// Output and impact section: publications, open access, citations and FWCI
// (benchmark-data.js), as a summary table and charts.
import { compare } from "../benchmark-data.js";
import { cssVar, fmt, pct, institutionTable, stackedShareConfig, lineConfig, chartSet } from "./ui.js";

const OA_ORDER = ["diamond", "gold", "hybrid", "green", "bronze", "closed"];
const chart = chartSet();
const $ = (id) => document.getElementById(id);

export const id = "output";
export const loadingText = "Loading output and impact… about 20 requests per institution.";

export async function load({ client, ids, from, to }) {
  const data = await compare(client, ids, { yearFrom: from, yearTo: to });
  data.year_list = data.institutions[0]?.years || [];
  return data;
}

const withCi = (v, pair, exact) => {
  if (v == null) return "–";
  if (exact || !pair) return v.toFixed(2);
  return `${v.toFixed(2)} (${pair[0].toFixed(2)}–${pair[1].toFixed(2)})`;
};

// FWCI bands: greys below the world average, deepening blues above it.
function bandColor(i, n) {
  const hex = cssVar("--series-1").replace("#", "");
  const [r, g, b] = [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16));
  if (i < 3) return `rgba(128, 128, 128, ${0.25 + 0.2 * i})`;
  return `rgba(${r}, ${g}, ${b}, ${0.35 + (0.65 * (i - 3)) / Math.max(1, n - 4)})`;
}

export function draw(data) {
  const range = `${data.year_from}–${data.year_to}`;
  institutionTable($("output-table"), data.institutions, [
    [`Publications ${range}`, (i) => fmt(i.totals.publications_in_range)],
    [`Open-access share ${range}`, (i) => pct(i.totals.oa_share_in_range)],
    ["Mean FWCI (95% CI)", (i) => withCi(i.totals.fwci_mean, i.totals.fwci_mean_ci, i.impact.exact)],
    ["Median FWCI (95% CI)", (i) => withCi(i.totals.fwci_median, i.totals.fwci_median_ci, i.impact.exact)],
    ["FWCI 1 or above", (i) => pct(i.totals.fwci_above_1_share)],
    ["Top 10% cited", (i) => pct(i.totals.top10_share)],
    ["Top 1% cited", (i) => pct(i.totals.top1_share)],
    ["Works (all time)", (i) => fmt(i.totals.works_count_all_time)],
    ["Citations (all time)", (i) => fmt(i.totals.cited_by_count_all_time)],
    ["h-index", (i) => fmt(i.totals.h_index)],
    ["i10-index", (i) => fmt(i.totals.i10_index)],
    ["2-year mean citedness", (i) => fmt(i.totals.two_year_mean_citedness, 2)],
  ]);
  const insts = data.institutions;
  chart("pubs", $("chart-pubs"), lineConfig(data.year_list, insts, (i) => i.publications));
  chart("oa", $("chart-oa"), lineConfig(data.year_list, insts, (i) => i.oa_share, { percent: true }));
  chart("cites", $("chart-cites"), lineConfig(data.year_list, insts, (i) => i.citations_received));

  const keys = new Set();
  insts.forEach((inst) => Object.keys(inst.oa_status).forEach((k) => keys.add(k)));
  const ordered = OA_ORDER.filter((k) => keys.has(k)).concat([...keys].filter((k) => !OA_ORDER.includes(k)));
  chart("oaStatus", $("chart-oa-status"), stackedShareConfig(insts, ordered.map((k) => ({
    label: k,
    color: cssVar(`--oa-${k}`) || cssVar("--oa-closed"),
    data: insts.map((inst) => {
      const total = Object.values(inst.oa_status).reduce((a, b) => a + b, 0);
      return total ? ((inst.oa_status[k] || 0) / total) * 100 : 0;
    }),
  }))));

  const bands = insts[0]?.impact?.bands || [];
  chart("fwci", $("chart-fwci"), stackedShareConfig(insts, bands.map((b, k) => ({
    label: b.name,
    color: bandColor(k, bands.length),
    data: insts.map((inst) => ((inst.impact.bands[k] || {}).share || 0) * 100),
  })), { tooltipPrefix: "FWCI " }));
}

export const empty = (data) => data.institutions.every((i) => !i.totals.publications_in_range);
