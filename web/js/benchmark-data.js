// Side-by-side institution benchmarking. Port of the former benchmark.py.
// Per institution: the institution entity, works and OA works per year, OA
// status breakdown, top 10% / top 1% counts and fwciImpact (about 15 calls).

import { allObject } from "./openalex.js";
import { fwciImpact } from "./impact.js";
import { DEFAULT_TYPES } from "./topics-data.js";

export const MAX_INSTITUTIONS = 6;
export const FIRST_YEAR = 2000;

async function groupCounts(client, flt, groupBy) {
  const data = await client.get("works", { filter: flt, group_by: groupBy });
  return Object.fromEntries((data.group_by || []).map((g) => [g.key, g.count]));
}

async function count(client, flt) {
  const data = await client.get("works", { filter: flt, per_page: 1, select: "id" });
  return data.meta?.count || 0;
}

const ratio = (a, b) => (b ? Math.round((a / b) * 1e4) / 1e4 : null);

export async function institutionStats(client, instId, yearFrom, yearTo, workTypes = DEFAULT_TYPES) {
  let base = `institutions.id:${instId},publication_year:${yearFrom}-${yearTo}`;
  if (workTypes && workTypes.length) base += ",type:" + workTypes.join("|");

  const r = await allObject({
    entity: client.get(`institutions/${instId}`, {
      select: "id,display_name,country_code,type,works_count,cited_by_count,counts_by_year,summary_stats",
    }),
    pubs: groupCounts(client, base, "publication_year"),
    oa: groupCounts(client, `${base},is_oa:true`, "publication_year"),
    oaStatus: groupCounts(client, base, "open_access.oa_status"),
    top10: count(client, `${base},citation_normalized_percentile.is_in_top_10_percent:true`),
    top1: count(client, `${base},citation_normalized_percentile.is_in_top_1_percent:true`),
    fwci: fwciImpact(client, base),
  });
  const { entity, fwci } = r;

  const years = [];
  for (let y = yearFrom; y <= yearTo; y++) years.push(y);
  const pubs = years.map((y) => r.pubs[String(y)] || 0);
  const oa = years.map((y) => r.oa[String(y)] || 0);

  // counts_by_year.cited_by_count = citations received in that year. OpenAlex
  // only reports about the last 15 years and returns 0 before, so leading 0s
  // are "no data".
  const cites = new Map((entity.counts_by_year || []).map((c) => [c.year, c.cited_by_count || 0]));
  const nonzero = [...cites].filter(([, v]) => v).map(([y]) => y);
  const firstCiteYear = nonzero.length ? Math.min(...nonzero) : null;
  const citesSeries = years.map((y) => (firstCiteYear && y >= firstCiteYear ? cites.get(y) ?? null : null));

  const totalPubs = pubs.reduce((a, b) => a + b, 0);
  const totalOa = oa.reduce((a, b) => a + b, 0);
  const s = entity.summary_stats || {};
  return {
    id: instId,
    name: entity.display_name,
    country: entity.country_code,
    type: entity.type,
    years,
    publications: pubs,
    oa_publications: oa,
    oa_share: oa.map((o, i) => ratio(o, pubs[i])),
    citations_received: citesSeries,
    oa_status: r.oaStatus,
    impact: fwci,
    totals: {
      publications_in_range: totalPubs,
      oa_share_in_range: ratio(totalOa, totalPubs),
      top10_share: ratio(r.top10, totalPubs),
      top1_share: ratio(r.top1, totalPubs),
      fwci_mean: fwci.mean,
      fwci_mean_ci: fwci.mean_ci,
      fwci_median: fwci.median,
      fwci_median_ci: fwci.median_ci,
      fwci_above_1_share: fwci.above_1_share,
      works_count_all_time: entity.works_count,
      cited_by_count_all_time: entity.cited_by_count,
      h_index: s.h_index,
      i10_index: s.i10_index,
      two_year_mean_citedness: s["2yr_mean_citedness"],
    },
  };
}

export async function compare(client, ids, { yearFrom = null, yearTo = null, workTypes = DEFAULT_TYPES } = {}) {
  // Default to the last complete year: the current year is always partial.
  yearTo = yearTo || new Date().getFullYear() - 1;
  yearFrom = yearFrom || FIRST_YEAR;
  if (yearFrom > yearTo) [yearFrom, yearTo] = [yearTo, yearFrom];
  const institutions = await Promise.all(ids.map((i) => institutionStats(client, i, yearFrom, yearTo, workTypes)));
  return { year_from: yearFrom, year_to: yearTo, work_types: workTypes ? [...workTypes] : null, institutions };
}
