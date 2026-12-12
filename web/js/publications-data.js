// Publication profile of one institution: headline metrics, breakdowns,
// filters. Port of the former publications.py (choices documented there and
// in the README): full counting, shares out of all matching works, impact as
// shares plus an FWCI mean and median from impact.js, the median citation
// count read off the cited_by_count histogram (200 most common values only),
// primary-topic filters, all-time figures from the institution entity.
//
// Filters arrive as URL parameters (see FILTERS) and are validated before
// they become an OpenAlex filter string, so a URL cannot inject filters.

import { allObject, normalizeInstitutionId } from "./openalex.js";
import { fwciImpact } from "./impact.js";
import { DEFAULT_TYPES } from "./topics-data.js";

export { DEFAULT_TYPES };
export const FIRST_YEAR = 2000;
export const lastYear = () => new Date().getFullYear() - 1;

export const WORK_TYPES = [
  "article", "review", "book", "book-chapter", "preprint", "dissertation",
  "dataset", "letter", "editorial", "erratum", "report", "paratext",
  "reference-entry", "libguides", "peer-review", "standard", "other",
  "supplementary-materials", "retraction",
];
export const OA_STATUSES = ["diamond", "gold", "hybrid", "green", "bronze", "closed"];
export const SOURCE_TYPES = ["journal", "repository", "conference", "ebook platform", "book series", "other"];
const IMPACT = {
  fwci: "fwci:>1",
  top10: "citation_normalized_percentile.is_in_top_10_percent:true",
  top1: "citation_normalized_percentile.is_in_top_1_percent:true",
};

// URL parameter -> [OpenAlex filter key, value pattern, entity path for names].
// "-" in front of a value excludes it. Values of one parameter are ORed.
export const FILTERS = {
  domain: ["primary_topic.domain.id", /^\d{1,2}$/, "domains"],
  field: ["primary_topic.field.id", /^\d{2}$/, "fields"],
  subfield: ["primary_topic.subfield.id", /^\d{4}$/, "subfields"],
  topic: ["primary_topic.id", /^T\d+$/, "topics"],
  lang: ["language", /^[a-z]{2,3}$/, "languages"],
  country: ["authorships.countries", /^[A-Z]{2}$/, "countries"],
  partner: ["authorships.institutions.id", /^I\d+$/, "institutions"],
  source: ["primary_location.source.id", /^S\d+$/, "sources"],
  funder: ["funders.id", /^F\d+$/, "funders"],
  sdg: ["sustainable_development_goals.id", /^\d{1,2}$/, "sdgs"],
  keyword: ["keywords.id", /^[a-z0-9][a-z0-9-]{0,80}$/, "keywords"],
  license: ["primary_location.license", /^[a-z0-9-]{2,40}$/, "licenses"],
};
const LIST_PARAMS = {
  types: ["type", WORK_TYPES],
  oa: ["open_access.oa_status", OA_STATUSES],
  source_type: ["primary_location.source.type", SOURCE_TYPES],
};
export const FLAGS = ["children", "intl", "industry", "lead", "noretracted"];
const TOP_N = 15;

export class FilterError extends Error {}

/** ``https://openalex.org/fields/17`` -> ``17``; ``.../I123`` -> ``I123``. */
export const shortKey = (key) => String(key).replace(/\/+$/, "").split("/").pop().replaceAll("%20", " ");

const split = (v) => (v || "").split(",").map((s) => s.trim()).filter(Boolean);

function checkedList(raw, allowed, label) {
  const values = split(raw);
  for (const v of values) if (!allowed.includes(v)) throw new FilterError(`Unknown ${label}: ${v}`);
  return values;
}

/** Validate URL parameters (URLSearchParams or a plain object) into a normalised object. */
export function parseFilters(args, institutionId) {
  const get = (k) => (typeof args.get === "function" ? args.get(k) : args[k]) ?? null;
  const thisYear = new Date().getFullYear();
  const yearFrom = Number(get("from") || FIRST_YEAR);
  const yearTo = Number(get("to") || lastYear());
  if (!Number.isInteger(yearFrom) || !Number.isInteger(yearTo)) throw new FilterError("Years must be whole numbers.");
  if (!(yearFrom >= 1800 && yearFrom <= yearTo && yearTo <= thisYear)) {
    throw new FilterError("Pick a year range with 'from' no later than 'to'.");
  }
  const parsed = { from: yearFrom, to: yearTo };

  const rawTypes = get("types");
  if (rawTypes === "all") parsed.types = [];
  else if (rawTypes) parsed.types = checkedList(rawTypes, WORK_TYPES, "work type");
  else parsed.types = [...DEFAULT_TYPES];
  parsed.oa = checkedList(get("oa"), OA_STATUSES, "open access status");
  parsed.source_type = checkedList(get("source_type"), SOURCE_TYPES, "source type");

  const impact = get("impact") || "";
  if (impact && !IMPACT[impact]) throw new FilterError(`Unknown impact filter: ${impact}`);
  parsed.impact = impact;
  for (const f of FLAGS) parsed[f] = ["1", "true", "on"].includes(get(f));

  for (const [name, [, pattern]] of Object.entries(FILTERS)) {
    const values = [];
    for (const raw of split(get(name))) {
      const exclude = raw.startsWith("-");
      let value = exclude ? raw.slice(1) : raw;
      if (name === "country") value = value.toUpperCase();
      if (!pattern.test(value)) throw new FilterError(`Not a valid ${name} id: ${raw}`);
      if (!values.some((v) => v.id === value)) values.push({ id: value, exclude });
    }
    parsed[name] = values;
  }
  parsed.institution = normalizeInstitutionId(institutionId);
  if (!parsed.institution) throw new FilterError("That is not an OpenAlex institution id.");
  return parsed;
}

/** The OpenAlex filter= value for parseFilters output. */
export function filterString(parsed, extra = []) {
  const inst = parsed.institution;
  const key = parsed.children ? "authorships.institutions.lineage" : "institutions.id";
  const parts = [`${key}:${inst}`, `publication_year:${parsed.from}-${parsed.to}`];
  for (const [name, [oaKey]] of Object.entries(LIST_PARAMS)) {
    if (parsed[name].length) parts.push(`${oaKey}:` + parsed[name].join("|"));
  }
  for (const [name, [oaKey]] of Object.entries(FILTERS)) {
    const include = parsed[name].filter((v) => !v.exclude).map((v) => v.id);
    const exclude = parsed[name].filter((v) => v.exclude).map((v) => v.id);
    if (include.length) parts.push(`${oaKey}:` + include.join("|"));
    for (const v of exclude) parts.push(`${oaKey}:!${v}`);
  }
  if (parsed.impact) parts.push(IMPACT[parsed.impact]);
  if (parsed.intl) parts.push("countries_distinct_count:>1");
  if (parsed.industry) parts.push("authorships.institutions.type:company");
  if (parsed.lead) parts.push(`corresponding_institution_ids:${inst}`);
  if (parsed.noretracted) parts.push("is_retracted:false");
  parts.push(...extra);
  return parts.join(",");
}

// -- fetching -------------------------------------------------------------------

async function groups(client, flt, groupBy) {
  const data = await client.get("works", { filter: flt, group_by: groupBy });
  return [data.group_by || [], data.meta?.count || 0];
}

async function count(client, flt) {
  const data = await client.get("works", { filter: flt, per_page: 1, select: "id" });
  return data.meta?.count || 0;
}

function top(gs, n = TOP_N, skip = new Set()) {
  const rows = [];
  for (const g of gs) {
    const key = shortKey(g.key);
    if (skip.has(key) || key === "unknown" || key === "null") continue;
    rows.push({ id: key, name: g.key_display_name || key, count: g.count });
    if (rows.length >= n) break;
  }
  return rows;
}

/** Median of a cited_by_count histogram, or null if the returned values do not reach it. */
export function medianFromHistogram(gs, total, below = 0) {
  if (!total) return null;
  const counts = new Map(gs.filter((g) => /^\d+$/.test(String(g.key))).map((g) => [Number(g.key), g.count]));
  if (!counts.size) return null;
  let value = Math.min(...counts.keys());
  let running = below;
  if (running >= total / 2) return null;
  while (counts.has(value)) {
    running += counts.get(value);
    if (running >= total / 2) return value;
    value++;
  }
  return null;
}

const share = (part, total) => (total ? Math.round((part / total) * 1e4) / 1e4 : null);

/** Topic level to break down by: one below the deepest active include filter. */
export function topicLevel(parsed) {
  for (const [name, child] of [["topic", null], ["subfield", "topic"], ["field", "subfield"], ["domain", "field"]]) {
    if (parsed[name].some((v) => !v.exclude)) return child;
  }
  return "field";
}

const TOPIC_GROUP = { field: "primary_topic.field.id", subfield: "primary_topic.subfield.id", topic: "primary_topic.id" };

export async function institutionProfile(client, parsed) {
  const inst = parsed.institution;
  const flt = filterString(parsed);
  const level = topicLevel(parsed);

  const r = await allObject({
    entity: client.get(`institutions/${inst}`, {
      select: "id,display_name,country_code,type,works_count,cited_by_count,summary_stats,homepage_url",
    }),
    years: groups(client, flt, "publication_year"),
    years_oa: groups(client, flt + ",is_oa:true", "publication_year"),
    years_top10: groups(client, flt + ",citation_normalized_percentile.is_in_top_10_percent:true", "publication_year"),
    top1: groups(client, flt, "citation_normalized_percentile.is_in_top_1_percent"),
    fwci: count(client, flt + ",fwci:>1"),
    citations: groups(client, flt, "cited_by_count"),
    ncountries: groups(client, flt, "countries_distinct_count"),
    partner_types: groups(client, flt, "authorships.institutions.type"),
    corresponding: count(client, flt + `,corresponding_institution_ids:${inst}`),
    types: groups(client, flt, "type"),
    oa: groups(client, flt, "open_access.oa_status"),
    topics: level ? groups(client, flt, TOPIC_GROUP[level]) : Promise.resolve([[], 0]),
    sdgs: groups(client, flt, "sustainable_development_goals.id"),
    languages: groups(client, flt, "language"),
    countries: groups(client, flt, "authorships.countries"),
    partners: groups(client, flt, "authorships.institutions.id"),
    sources: groups(client, flt, "primary_location.source.id"),
    source_types: groups(client, flt, "primary_location.source.type"),
    funders: groups(client, flt, "funders.id"),
    keywords: groups(client, flt, "keywords.id"),
    licenses: groups(client, flt, "primary_location.license"),
    impact: fwciImpact(client, flt),
    top_works: client.get("works", {
      filter: flt, sort: "cited_by_count:desc", per_page: 10,
      select: "id,doi,display_name,publication_year,cited_by_count,fwci,type,primary_location",
    }),
  });

  const entity = r.entity;
  const [yearGroups, total] = r.years;
  const years = [];
  for (let y = parsed.from; y <= parsed.to; y++) years.push(y);
  const byYear = (gs) => new Map(gs.map((g) => [Number(g.key), g.count]));
  const all = byYear(yearGroups), oaBy = byYear(r.years_oa[0]), top10By = byYear(r.years_top10[0]);
  const counts = years.map((y) => all.get(y) || 0);
  const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  const boolCount = (gs, value = "true") => gs.find((g) => String(g.key).toLowerCase() === value)?.count || 0;

  const citeGroups = r.citations[0];
  const keys = citeGroups.filter((g) => /^\d+$/.test(String(g.key))).map((g) => Number(g.key));
  // Filters such as "top 10% cited" leave no uncited works, so the histogram
  // starts above 0: count the works below its smallest value.
  const minKey = keys.length ? Math.min(...keys) : 0;
  const below = minKey > 0 ? await count(client, flt + `,cited_by_count:<${minKey}`) : 0;
  const median = medianFromHistogram(citeGroups, total, below);
  const uncited = citeGroups.find((g) => String(g.key) === "0")?.count || 0;
  const singleCountry = r.ncountries[0].find((g) => String(g.key) === "1")?.count || 0;
  const partnerTypes = Object.fromEntries(r.partner_types[0].map((g) => [shortKey(g.key), g.count]));
  const stats = entity.summary_stats || {};
  const home = entity.country_code;

  const metrics = {
    works: total,
    oa_share: share(sum(oaBy), total),
    top10_share: share(sum(top10By), total),
    top1_share: share(boolCount(r.top1[0]), total),
    fwci_above_1_share: share(r.fwci, total),
    cited_share: citeGroups.length ? share(total - uncited, total) : null,
    median_citations: median,
    international_share: r.ncountries[0].length ? share(total - singleCountry, total) : null,
    industry_share: share(partnerTypes.company || 0, total),
    corresponding_share: share(r.corresponding, total),
  };
  const collaboration = [
    ["company", "Company"], ["government", "Government"], ["healthcare", "Healthcare"],
    ["nonprofit", "Nonprofit"], ["facility", "Research facility"], ["funder", "Funder"],
    ["archive", "Archive"], ["other", "Other"],
  ].filter(([t]) => partnerTypes[t])
    .map(([t, label]) => ({ id: t, name: label, count: partnerTypes[t], share: share(partnerTypes[t], total) }));

  const topWorks = (r.top_works.results || []).map((w) => ({
    id: shortKey(w.id),
    title: w.display_name || "(untitled)",
    year: w.publication_year,
    cited_by_count: w.cited_by_count,
    fwci: w.fwci,
    type: w.type,
    doi: w.doi,
    source: w.primary_location?.source?.display_name || null,
  }));

  return {
    institution: {
      id: inst,
      name: entity.display_name,
      country_code: home,
      type: entity.type,
      homepage_url: entity.homepage_url,
      all_time: {
        works_count: entity.works_count,
        cited_by_count: entity.cited_by_count,
        h_index: stats.h_index,
        i10_index: stats.i10_index,
        two_year_mean_citedness: stats["2yr_mean_citedness"],
      },
    },
    openalex_filter: flt,
    metrics,
    impact: r.impact,
    per_year: {
      years,
      works: counts,
      oa_share: years.map((y, i) => share(oaBy.get(y) || 0, counts[i])),
      top10_share: years.map((y, i) => share(top10By.get(y) || 0, counts[i])),
    },
    breakdowns: {
      types: top(r.types[0], 30),
      oa: top(r.oa[0], 10),
      topics: { level, rows: top(r.topics[0], 30) },
      sdgs: top(r.sdgs[0], 17),
      languages: top(r.languages[0], 10),
      countries: top(r.countries[0], TOP_N, new Set(home ? [home] : [])),
      partners: top(r.partners[0], TOP_N, new Set([inst])),
      sources: top(r.sources[0]),
      source_types: top(r.source_types[0], 10),
      funders: top(r.funders[0]),
      keywords: top(r.keywords[0]),
      licenses: top(r.licenses[0], 10),
      collaboration,
    },
    top_works: topWorks,
  };
}

/** Display names for the id filters in ``parsed``: {param: {id: name}}; ``known`` saves requests. */
export async function filterLabels(client, parsed, known = {}) {
  const labels = {};
  const jobs = [];
  for (const [name, [, , entity]] of Object.entries(FILTERS)) {
    for (const v of parsed[name]) {
      labels[name] = labels[name] || {};
      const hit = known[name]?.[v.id];
      if (hit) { labels[name][v.id] = hit; continue; }
      jobs.push(client.get(`${entity}/${v.id}`, { select: "display_name" })
        .then((d) => d.display_name || v.id)
        .catch(() => v.id) // a missing name is not worth failing the page for
        .then((label) => { labels[name][v.id] = label; }));
    }
  }
  await Promise.all(jobs);
  return labels;
}

/** Profile plus filter labels, as the old /api/institutions/<id>/profile returned. */
export async function profileWithLabels(client, parsed) {
  const result = await institutionProfile(client, parsed);
  const b = result.breakdowns;
  const idName = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.name]));
  result.filter_labels = await filterLabels(client, parsed, {
    field: idName(b.topics.rows), country: idName(b.countries), lang: idName(b.languages), sdg: idName(b.sdgs),
  });
  return result;
}

// -- filter suggestions ----------------------------------------------------------------

export const AUTOCOMPLETE = {
  topic: "topics", subfield: "subfields", source: "sources",
  funder: "funders", keyword: "keywords", partner: "institutions",
};
const LISTS = { domain: "domains", field: "fields", sdg: "sdgs", country: "countries", lang: "languages", license: "licenses" };

export async function autocomplete(client, kind, q) {
  q = (q || "").trim();
  if (!AUTOCOMPLETE[kind] || q.length < 2) return [];
  const data = await client.get(`autocomplete/${AUTOCOMPLETE[kind]}`, { q });
  return (data.results || []).slice(0, 10).map((r) => ({ id: shortKey(r.id), name: r.display_name, hint: r.hint }));
}

/** Short fixed lists (domains, fields, SDGs, countries, languages, licences) for filter menus. */
export async function filterOptions(client) {
  const out = {};
  await Promise.all(Object.entries(LISTS).map(async ([kind, entity]) => {
    let rows = [];
    for (let page = 1; ; page++) {
      const data = await client.get(entity, { per_page: 200, page, select: "id,display_name" });
      rows = rows.concat(data.results || []);
      if (rows.length >= (data.meta?.count || 0) || !(data.results || []).length) break;
    }
    out[kind] = rows.map((r) => ({ id: shortKey(r.id), name: r.display_name }))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }));
  return out;
}
