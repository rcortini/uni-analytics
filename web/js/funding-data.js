// EU research funding (CORDIS) per institution, from OpenAlex awards.
//
// OpenAlex imports every FP7, Horizon 2020 and Horizon Europe project from
// CORDIS (provenance "cordis") and every ERC grant ("erc"), with all
// participants, their role and their share of the EC contribution. Most
// participants are linked to an OpenAlex institution, so recipients.id:I…
// finds an institution's projects directly.
//
// Some institutions are never linked (OpenAlex does not recognise their CORDIS
// legal name, e.g. "STICHTING VU"). For those, a GitHub Action
// (tools/cordis/build-fill.mjs) maps CORDIS PICs to OpenAlex institutions and
// writes data/cordis-fill/<id>.json: the projects where the institution
// appears unlinked, and the name it appears under. Those awards are fetched by
// project number and added here.

import { mapLimit } from "./openalex.js";

export const MAX_INSTITUTIONS = 6;
export const FIRST_YEAR = 2007;
export const PROVENANCE = "cordis|erc";
const SELECT = "id,display_name,funder_award_id,funder_scheme,start_year,end_year,amount,currency,recipients";
const PER_PAGE = 200;
const IDS_PER_CALL = 50;

export const PROGRAMMES = ["FP7", "Horizon 2020", "Horizon Europe"];
export const ACTIONS = ["ERC", "Marie Skłodowska-Curie", "Collaborative research", "Coordination and support", "EIC and SME", "Other"];

/** Framework programme from CORDIS's funding scheme (and the project number for ERC). */
export function programmeOf(scheme, projectId) {
  const s = String(scheme || "").toUpperCase();
  if (s.startsWith("FP7")) return "FP7";
  if (s.startsWith("H2020")) return "Horizon 2020";
  if (s.startsWith("HORIZON")) return "Horizon Europe";
  // ERC schemes ("ERC-STG", …) do not name the programme; FP7 numbers are below 600000.
  const n = Number(projectId);
  if (Number.isFinite(n) && n > 0) return n < 600000 ? "FP7" : "Horizon 2020";
  return null;
}

/** Broad type of action from the funding scheme ("H2020 - MSCA-IF", "HORIZON-ERC", "FP7 - CP", …). */
export function actionOf(scheme) {
  const s = String(scheme || "").toUpperCase().split(" - ").pop().trim();
  if (!s) return "Other";
  if (/ERC/.test(s)) return "ERC";
  if (/MSCA|^MC-/.test(s)) return "Marie Skłodowska-Curie";
  if (/EIC|SME|^BSG/.test(s)) return "EIC and SME";
  if (/(^|-)CSA\b/.test(s) && !/^CP/.test(s)) return "Coordination and support";
  return "Collaborative research";
}

const shortId = (id) => (id ? String(id).split("/").pop() : null);
export const normName = (name) => String(name || "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

/** Fetch every award for ``filter`` (pages of 200, at most 10,000). */
async function allAwards(client, filter) {
  const first = await client.get("awards", { filter, per_page: PER_PAGE, page: 1, select: SELECT });
  const pages = Math.min(50, Math.ceil((first.meta?.count || 0) / PER_PAGE));
  const rest = await mapLimit(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2), 4,
    (page) => client.get("awards", { filter, per_page: PER_PAGE, page, select: SELECT }));
  return [first, ...rest].flatMap((d) => d.results || []);
}

/**
 * The fill-in file for ``instId``, or null. ``loader(path)`` returns parsed
 * JSON or null (default: fetch relative to the page).
 */
export async function loadFill(instId, loader = defaultLoader) {
  const index = await loader("data/cordis-fill/index.json");
  if (!index?.institutions?.[instId]) return { generated: index?.generated || null, data: null };
  return { generated: index.generated, data: await loader(`data/cordis-fill/${instId}.json`) };
}

const fillCache = new Map();
function defaultLoader(path) {
  if (!fillCache.has(path)) {
    fillCache.set(path, globalThis.fetch(path).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  }
  return fillCache.get(path);
}

/** One institution's participation in one award, or null if it is not there. */
function participation(award, rows, source) {
  if (!rows.length) return null;
  const projectId = String(award.funder_award_id || "");
  const share = rows.reduce((a, r) => a + (Number(r.share) || 0), 0);
  const roles = new Set(rows.flatMap((r) => r.roles || []));
  const amount = Number(award.amount) || 0;
  return {
    award: shortId(award.id),
    project_id: projectId,
    title: award.display_name || "",
    scheme: award.funder_scheme || "",
    programme: programmeOf(award.funder_scheme, projectId),
    action: actionOf(award.funder_scheme),
    start_year: award.start_year ?? null,
    end_year: award.end_year ?? null,
    project_amount: amount,
    share,
    contribution: amount * share,
    coordinator: roles.has("lead"),
    role: roles.has("lead") ? "lead" : [...roles][0] || "",
    participants: (award.recipients || []).length,
    source,
  };
}

/**
 * Funding profile of one institution: every participation with the EC
 * contribution (project EC funding x the institution's share), plus totals by
 * programme, action and start year. Years filter on the project start year.
 */
export async function fundingProfile(client, instId, { yearFrom = FIRST_YEAR, yearTo = null, loader } = {}) {
  yearTo = yearTo || new Date().getFullYear() + 1;
  if (yearFrom > yearTo) [yearFrom, yearTo] = [yearTo, yearFrom];
  const inRange = (y) => y != null && y >= yearFrom && y <= yearTo;

  const [entity, linked, fill] = await Promise.all([
    client.get(`institutions/${instId}`, { select: "id,display_name,country_code,ror" }),
    allAwards(client, `provenance:${PROVENANCE},recipients.id:${instId},start_year:${yearFrom}-${yearTo}`),
    loadFill(instId, loader),
  ]);

  const byAward = new Map();
  for (const aw of linked) {
    const p = participation(aw, (aw.recipients || []).filter((r) => shortId(r.id) === instId), "openalex");
    if (p) byAward.set(p.award, p);
  }

  // Fill-in: projects where CORDIS lists the institution but OpenAlex left the row unlinked.
  let filled = 0;
  const fillProjects = fill.data?.projects || [];
  if (fillProjects.length) {
    const keysByProject = new Map();
    for (const [pid, key] of fillProjects) {
      if (!keysByProject.has(pid)) keysByProject.set(pid, new Set());
      keysByProject.get(pid).add(normName(key));
    }
    const ids = [...keysByProject.keys()];
    const chunks = [];
    for (let i = 0; i < ids.length; i += IDS_PER_CALL) chunks.push(ids.slice(i, i + IDS_PER_CALL));
    const results = await mapLimit(chunks, 4, (chunk) =>
      allAwards(client, `provenance:${PROVENANCE},funder_award_id:${chunk.join("|")}`));
    for (const aw of results.flat()) {
      if (!inRange(aw.start_year)) continue;
      const keys = keysByProject.get(String(aw.funder_award_id));
      if (!keys) continue;
      const rows = (aw.recipients || []).filter((r) => !r.id && keys.has(normName(r.display_name)));
      const p = participation(aw, rows, "cordis-map");
      if (!p) continue;
      const known = byAward.get(p.award);
      if (known) { // linked under one name, unlinked under another: add the shares
        known.share += p.share;
        known.contribution += p.contribution;
        known.coordinator ||= p.coordinator;
      } else {
        byAward.set(p.award, p);
        filled++;
      }
    }
  }

  const projects = [...byAward.values()].sort((a, b) => b.contribution - a.contribution);
  const years = [];
  for (let y = yearFrom; y <= yearTo; y++) years.push(y);
  const sum = (list, f) => list.reduce((a, p) => a + f(p), 0);
  const group = (keys, keyOf) => Object.fromEntries(keys.map((k) => {
    const list = projects.filter((p) => keyOf(p) === k);
    return [k, { projects: list.length, contribution: sum(list, (p) => p.contribution), coordinated: list.filter((p) => p.coordinator).length }];
  }));

  return {
    id: instId,
    name: entity.display_name,
    country: entity.country_code,
    years,
    projects,
    per_year: {
      projects: years.map((y) => projects.filter((p) => p.start_year === y).length),
      contribution: years.map((y) => sum(projects.filter((p) => p.start_year === y), (p) => p.contribution)),
    },
    by_programme: group(PROGRAMMES, (p) => p.programme),
    by_action: group(ACTIONS, (p) => p.action),
    totals: {
      projects: projects.length,
      coordinated: projects.filter((p) => p.coordinator).length,
      contribution: sum(projects, (p) => p.contribution),
      erc_grants: projects.filter((p) => p.action === "ERC").length,
      median_partners: median(projects.map((p) => p.participants)),
    },
    coverage: {
      openalex: projects.length - filled,
      filled,
      pics: fill.data?.pics || [],
      fill_generated: fill.generated,
    },
  };
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export async function compareFunding(client, ids, opts = {}) {
  return { institutions: await Promise.all(ids.map((id) => fundingProfile(client, id, opts))) };
}
