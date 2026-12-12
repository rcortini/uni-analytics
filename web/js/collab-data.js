// Collaboration profile per institution, and co-publications between the
// selected institutions. All counts are exact OpenAlex counts over the same
// years and work types as the rest of the comparison.
//
// Per institution (8 requests): total works, internationally co-authored works
// (countries_distinct_count:>1), works with a company co-author, works where
// the institution is corresponding, works and international works per year,
// top co-author countries and top co-author institutions. Per pair: works
// listing both institutions (one request each).

import { allObject, normalizeInstitutionId } from "./openalex.js";
import { buildFilters, DEFAULT_TYPES } from "./topics-data.js";

export const TOP_PARTNERS = 10;

async function count(client, flt) {
  const data = await client.get("works", { filter: flt, per_page: 1, select: "id" });
  return data.meta?.count || 0;
}

async function groups(client, flt, groupBy) {
  const data = await client.get("works", { filter: flt, group_by: groupBy });
  return (data.group_by || []).filter((g) => g.key && String(g.key).toLowerCase() !== "unknown");
}

const share = (a, b) => (b ? a / b : null);
const shortId = (key) => String(key).replace(/\/+$/, "").split("/").pop();

function years(yearFrom, yearTo) {
  const out = [];
  for (let y = yearFrom; y <= yearTo; y++) out.push(y);
  return out;
}

export async function collaborationProfile(client, instId, { yearFrom, yearTo, workTypes = DEFAULT_TYPES } = {}) {
  const base = buildFilters({ institutionId: instId, yearFrom, yearTo, workTypes }).join(",");
  const intl = `${base},countries_distinct_count:>1`;
  const r = await allObject({
    entity: client.get(`institutions/${instId}`, { select: "id,display_name,country_code" }),
    total: count(client, base),
    intl: count(client, intl),
    industry: count(client, `${base},authorships.institutions.type:company`),
    lead: count(client, `${base},corresponding_institution_ids:${instId}`),
    perYear: groups(client, base, "publication_year"),
    intlPerYear: groups(client, intl, "publication_year"),
    countries: groups(client, base, "authorships.countries"),
    partners: groups(client, base, "authorships.institutions.id"),
  });
  const home = r.entity.country_code || null;
  const ys = years(yearFrom, yearTo);
  const byYear = (gs) => new Map(gs.map((g) => [Number(g.key), g.count]));
  const all = byYear(r.perYear), int = byYear(r.intlPerYear);

  const countries = r.countries
    .map((g) => ({ code: shortId(g.key).toUpperCase(), name: g.key_display_name || shortId(g.key), works: g.count }))
    .filter((c) => c.code !== home)
    .sort((a, b) => b.works - a.works)
    .slice(0, TOP_PARTNERS)
    .map((c) => ({ ...c, share: share(c.works, r.total) }));
  const partners = r.partners
    .map((g) => ({ id: shortId(g.key), name: g.key_display_name || shortId(g.key), works: g.count }))
    .filter((p) => p.id !== instId)
    .sort((a, b) => b.works - a.works)
    .slice(0, TOP_PARTNERS)
    .map((p) => ({ ...p, share: share(p.works, r.total) }));

  return {
    id: instId,
    name: r.entity.display_name || instId,
    country: home,
    years: ys,
    intl_share_per_year: ys.map((y) => share(int.get(y) || 0, all.get(y) || 0)),
    totals: {
      works: r.total,
      intl: r.intl,
      intl_share: share(r.intl, r.total),
      industry: r.industry,
      industry_share: share(r.industry, r.total),
      lead: r.lead,
      lead_share: share(r.lead, r.total),
      partner_countries: r.countries.filter((g) => shortId(g.key).toUpperCase() !== home).length,
    },
    countries,
    partners,
  };
}

/**
 * Collaboration of each institution, plus ``pairs[i][j]``: works listing both
 * institution i and j (null on the diagonal).
 */
export async function compareCollaboration(client, ids, { yearFrom, yearTo, workTypes = DEFAULT_TYPES } = {}) {
  const list = [...new Set(ids.map(normalizeInstitutionId).filter(Boolean))];
  if (!list.length) throw new Error("Pick at least one institution.");
  const institutions = await Promise.all(list.map((id) => collaborationProfile(client, id, { yearFrom, yearTo, workTypes })));
  const rest = buildFilters({ yearFrom, yearTo, workTypes });
  const pairs = list.map(() => list.map(() => null));
  const jobs = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const flt = [`institutions.id:${list[i]}`, `institutions.id:${list[j]}`, ...rest].join(",");
      jobs.push(count(client, flt).then((n) => { pairs[i][j] = pairs[j][i] = n; }));
    }
  }
  await Promise.all(jobs);
  return { year_from: yearFrom, year_to: yearTo, institutions, pairs };
}
