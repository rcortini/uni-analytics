// Topic profiles per institution and specialization. Port of the former topics.py.
//
// For each institution and category c (primary topic of each work):
//   count, share (of the institution's classified works), baseline_share (all
//   of OpenAlex, or the pooled selection), specialization = share / baseline
//   (Activity Index), rsi = (SI - 1) / (SI + 1).
// Full counting; works without a primary topic are left out; scholarly types
// only by default (bulk datasets such as ~435k ENCODE records at U. Michigan
// would otherwise swamp a profile).

import { normalizeInstitutionId } from "./openalex.js";

export const LEVELS = {
  domain: "primary_topic.domain.id",
  field: "primary_topic.field.id",
  subfield: "primary_topic.subfield.id",
  topic: "primary_topic.id",
};
export const BASELINES = ["world", "group"];
// Without an API key OpenAlex returns only the first 200 groups; larger levels
// are fetched one parent category at a time.
const PARENT = { subfield: "field", topic: "subfield" };
export const DEFAULT_TYPES = ["article", "review", "book", "book-chapter"];
const GROUPS_PER_PAGE = 200;

export class NeedsApiKey extends Error {}

export const categoryId = (key) => String(key).replace(/\/+$/, "").split("/").pop();

export function buildFilters({ institutionId = null, yearFrom = null, yearTo = null,
                               workTypes = DEFAULT_TYPES, includeChildren = false } = {}) {
  const filters = [];
  if (institutionId) {
    const short = normalizeInstitutionId(institutionId);
    if (!short) throw new Error(`Not an OpenAlex institution id: ${institutionId}`);
    filters.push(`${includeChildren ? "authorships.institutions.lineage" : "institutions.id"}:${short}`);
  }
  if (yearFrom && yearTo) filters.push(`publication_year:${yearFrom}-${yearTo}`);
  else if (yearFrom) filters.push(`publication_year:>${yearFrom - 1}`);
  else if (yearTo) filters.push(`publication_year:<${yearTo + 1}`);
  if (workTypes && workTypes.length) filters.push("type:" + workTypes.join("|"));
  return filters;
}

/** Every group of /works?filter=..&group_by=.., paging with a cursor (needs a key past 200). */
export async function groupWorks(client, filters, groupBy) {
  const groups = [];
  let cursor = "*";
  while (cursor) {
    const data = await client.get("works", {
      filter: filters.join(",") || null, group_by: groupBy, per_page: GROUPS_PER_PAGE, cursor,
    });
    const page = data.group_by || [];
    groups.push(...page);
    cursor = data.meta?.next_cursor || null;
    if (!page.length) break;
    if (cursor && !client.apiKey) throw new NeedsApiKey(`More than ${GROUPS_PER_PAGE} groups for ${groupBy}`);
  }
  return groups;
}

const known = (groups) => groups.filter((g) => g.key && String(g.key).toLowerCase() !== "unknown");

async function groupLevel(client, filters, level, onProgress) {
  try {
    return known(await groupWorks(client, filters, LEVELS[level]));
  } catch (err) {
    if (!(err instanceof NeedsApiKey) || !PARENT[level]) throw err;
  }
  // No key: one request per parent category (about 27 for subfields, 250 for topics).
  const parent = PARENT[level];
  const parents = await groupLevel(client, filters, parent, onProgress);
  let done = 0;
  const chunks = await Promise.all(parents.map(async (p) => {
    const rows = known(await groupWorks(client, [...filters, `${LEVELS[parent]}:${categoryId(p.key)}`], LEVELS[level]));
    onProgress?.(++done, parents.length);
    return rows;
  }));
  return chunks.flat();
}

/** ``Map(categoryId -> [name, count])`` for one institution, or all of OpenAlex if null. */
export async function topicProfile(client, institutionId, level = "field", filterArgs = {}, onProgress) {
  if (!LEVELS[level]) throw new Error(`level must be one of ${Object.keys(LEVELS).join(", ")}`);
  const filters = buildFilters({ institutionId, ...filterArgs });
  const profile = new Map();
  for (const g of await groupLevel(client, filters, level, onProgress)) {
    const cid = categoryId(g.key);
    const name = g.key_display_name || cid;
    profile.set(cid, [name, (profile.get(cid)?.[1] || 0) + Number(g.count)]);
  }
  return profile;
}

function shares(counts) {
  let total = 0;
  for (const v of counts.values()) total += v;
  return new Map([...counts].map(([k, v]) => [k, total ? v / total : 0]));
}

/**
 * Compare topic profiles. Returns {level, baseline, filters, categories:
 * [{id, name, baseline_share}], institutions: [{id, name, total, counts,
 * shares, specialization, rsi}]}; per-institution lists align with categories.
 */
export async function compareInstitutions(client, institutionIds, {
  level = "field", baseline = "world", yearFrom = null, yearTo = null, workTypes = DEFAULT_TYPES,
  includeChildren = false, names = {}, onProgress,
} = {}) {
  if (!BASELINES.includes(baseline)) throw new Error(`baseline must be one of ${BASELINES.join(", ")}`);
  const ids = [];
  for (const raw of institutionIds) {
    const short = normalizeInstitutionId(raw);
    if (!short) throw new Error(`Not an OpenAlex institution id: ${raw}`);
    if (!ids.includes(short)) ids.push(short);
  }
  if (!ids.length) throw new Error("Pick at least one institution.");

  const filterArgs = { yearFrom, yearTo, workTypes };
  const profileList = await Promise.all(ids.map((i) =>
    topicProfile(client, i, level, { ...filterArgs, includeChildren }, onProgress)));
  const profiles = new Map(ids.map((id, k) => [id, profileList[k]]));

  const labels = new Map();
  for (const prof of profiles.values()) for (const [cid, [name]] of prof) labels.set(cid, name);
  let baseCounts = new Map();
  if (baseline === "world") {
    const world = await topicProfile(client, null, level, filterArgs, onProgress);
    for (const [cid, [name, n]] of world) { labels.set(cid, name); baseCounts.set(cid, n); }
  } else {
    for (const prof of profiles.values()) {
      for (const [cid, [, n]] of prof) baseCounts.set(cid, (baseCounts.get(cid) || 0) + n);
    }
  }
  const baseShares = shares(baseCounts);

  const selectedTotal = new Map([...labels.keys()].map((cid) => [cid,
    [...profiles.values()].reduce((a, p) => a + (p.get(cid)?.[1] || 0), 0)]));
  const order = [...labels.keys()].sort((a, b) =>
    selectedTotal.get(b) - selectedTotal.get(a) ||
    (baseCounts.get(b) || 0) - (baseCounts.get(a) || 0) ||
    (labels.get(a) < labels.get(b) ? -1 : labels.get(a) > labels.get(b) ? 1 : 0));

  const institutions = [];
  for (const [instId, prof] of profiles) {
    const counts = new Map([...prof].map(([cid, [, n]]) => [cid, n]));
    const sh = shares(counts);
    const row = { id: instId, name: names[instId] || instId, total: [...counts.values()].reduce((a, b) => a + b, 0),
                  counts: [], shares: [], specialization: [], rsi: [] };
    for (const cid of order) {
      const share = sh.get(cid) || 0, base = baseShares.get(cid) || 0;
      const spec = base ? share / base : null;
      row.counts.push(counts.get(cid) || 0);
      row.shares.push(share);
      row.specialization.push(spec);
      row.rsi.push(spec === null ? null : (spec - 1) / (spec + 1));
    }
    institutions.push(row);
  }
  return {
    level, baseline,
    filters: { year_from: yearFrom, year_to: yearTo, work_types: workTypes && workTypes.length ? [...workTypes] : null,
               include_children: includeChildren },
    categories: order.map((c) => ({ id: c, name: labels.get(c), baseline_share: baseShares.get(c) || 0 })),
    institutions,
  };
}
