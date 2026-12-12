#!/usr/bin/env node
// Build the CORDIS fill-in files the funding page reads (web/data/cordis-fill/).
//
//   node tools/cordis/build-fill.mjs --cordis <dir> --out web/data/cordis-fill [--report report.md]
//
// <dir> holds CORDIS's organization CSV files (from the FP7, H2020 and Horizon
// Europe bulk downloads; any file whose name contains "organization").
//
// 1. Every CORDIS-sourced OpenAlex award (provenance cordis or erc) is fetched
//    with its recipients, and lined up with CORDIS's own participant rows.
// 2. PIC -> OpenAlex institution comes from, in order: tools/cordis/overrides.json,
//    the rows OpenAlex already linked (majority vote), Wikidata (P5785 EU
//    Research participant ID -> P6782 ROR -> OpenAlex).
// 3. For each institution, the participations OpenAlex left unlinked are
//    written out, so the browser can add them to what recipients.id returns.
// Set OPENALEX_API_KEY for a larger budget (about 450 requests are needed).
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { OpenAlexClient } from "../../web/js/openalex.js";
import { parseTable, cordisParticipants, alignProject, resolveVotes, normName } from "./lib.mjs";

const { values: a } = parseArgs({ options: {
  cordis: { type: "string" }, out: { type: "string", default: "web/data/cordis-fill" },
  overrides: { type: "string", default: path.join(path.dirname(new URL(import.meta.url).pathname), "overrides.json") },
  report: { type: "string" }, "no-wikidata": { type: "boolean", default: false },
} });
if (!a.cordis) { console.error("usage: build-fill.mjs --cordis <dir> [--out dir] [--report file]"); process.exit(2); }

const log = (...m) => console.error(...m);
const client = new OpenAlexClient({ apiKey: process.env.OPENALEX_API_KEY || "", ttlMs: 0, maxRps: 5, maxRetries: 5 });

// -- CORDIS --------------------------------------------------------------------
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]);
}
const orgFiles = walk(a.cordis).filter((f) => /organi[sz]ation/i.test(path.basename(f)) && /\.csv$/i.test(f));
if (!orgFiles.length) { log(`no organization CSV under ${a.cordis}`); process.exit(1); }
const byProject = new Map();
const picNames = new Map(); // pic -> {name, country}
for (const f of orgFiles) {
  const rows = cordisParticipants(parseTable(fs.readFileSync(f, "utf8")));
  log(`${f}: ${rows.length} participations`);
  for (const r of rows) {
    if (!byProject.has(r.projectId)) byProject.set(r.projectId, []);
    byProject.get(r.projectId).push(r);
    picNames.set(r.pic, { name: r.name, country: r.country });
  }
}
log(`CORDIS: ${byProject.size} projects, ${picNames.size} PICs`);

// -- OpenAlex awards ---------------------------------------------------------------
const SELECT = "id,funder_award_id,recipients";
async function slice(filter) {
  const first = await client.get("awards", { filter, per_page: 200, page: 1, select: SELECT });
  const n = Math.ceil((first.meta?.count || 0) / 200);
  if (n > 50) throw new Error(`slice ${filter} has more than 10,000 awards`);
  const rest = await Promise.all(Array.from({ length: Math.max(0, n - 1) }, (_, i) =>
    client.get("awards", { filter, per_page: 200, page: i + 2, select: SELECT })));
  return [first, ...rest].flatMap((d) => d.results || []);
}
const awards = new Map();
for (const prov of ["cordis", "erc"]) {
  const years = await client.get("awards", { filter: `provenance:${prov}`, group_by: "start_year" });
  const filters = (years.group_by || []).map((g) => `provenance:${prov},start_year:${g.key}`);
  filters.push(`provenance:${prov},start_year:null`);
  for (const flt of filters) for (const aw of await slice(flt)) awards.set(String(aw.funder_award_id), aw);
  log(`OpenAlex: ${awards.size} awards after provenance ${prov} (${client.requests} requests)`);
}

// -- line up, vote -------------------------------------------------------------------
const votes = new Map();     // pic -> Map(id -> n)
const unlinked = new Map();  // pic -> [[awardId, key]]
let rows = 0, rowsLinked = 0, rowsUnlinked = 0, rowsUnknown = 0, projectsMissing = 0;
for (const [pid, cordisRows] of byProject) {
  const aw = awards.get(pid);
  if (!aw) { projectsMissing++; continue; }
  alignProject(cordisRows, aw.recipients || []).forEach((m) => {
    rows++;
    if (m.openalex) {
      rowsLinked++;
      if (!votes.has(m.pic)) votes.set(m.pic, new Map());
      votes.get(m.pic).set(m.openalex, (votes.get(m.pic).get(m.openalex) || 0) + 1);
    } else if (m.unlinked) {
      rowsUnlinked++;
      if (!unlinked.has(m.pic)) unlinked.set(m.pic, []);
      unlinked.get(m.pic).push([pid, m.key]);
    } else rowsUnknown++;
  });
}
log(`rows: ${rows} lined up (${rowsLinked} linked, ${rowsUnlinked} unlinked, ${rowsUnknown} ambiguous); ` +
  `${projectsMissing} CORDIS projects not in OpenAlex`);

const resolved = resolveVotes(votes);
const overrides = fs.existsSync(a.overrides) ? JSON.parse(fs.readFileSync(a.overrides, "utf8")) : {};
for (const [pic, v] of Object.entries(overrides.pics || {})) {
  if (/^I\d+$/.test(v)) resolved.set(pic, { id: v, source: "override" });
  else if (v === null) resolved.delete(pic); // explicitly not an OpenAlex institution
}

// -- Wikidata for PICs with unlinked rows and no answer yet ----------------------------
async function wikidataPics() {
  const query = "SELECT ?pic ?ror WHERE { ?item wdt:P5785 ?pic . ?item wdt:P6782 ?ror . }";
  const res = await fetch("https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(query), {
    headers: { "user-agent": "uni-analytics-cordis-map/1.0 (https://github.com/rcortini/uni-analytics)", accept: "application/sparql-results+json" },
  });
  if (!res.ok) throw new Error(`Wikidata answered ${res.status}`);
  const data = await res.json();
  const map = new Map();
  for (const b of data.results.bindings) {
    const pic = b.pic.value.trim();
    if (!map.has(pic)) map.set(pic, new Set());
    map.get(pic).add(b.ror.value.trim());
  }
  return map;
}
let wikidataStats = "skipped";
if (!a["no-wikidata"]) {
  try {
    const wd = await wikidataPics();
    const wanted = [...unlinked.keys()].filter((p) => !resolved.has(p) && wd.get(p)?.size === 1);
    const rors = [...new Set(wanted.map((p) => [...wd.get(p)][0]))];
    const rorToId = new Map();
    for (let i = 0; i < rors.length; i += 50) {
      const d = await client.get("institutions", { filter: "ror:" + rors.slice(i, i + 50).join("|"), per_page: 50, select: "id,ror" });
      for (const inst of d.results || []) rorToId.set(inst.ror.split("/").pop(), inst.id.split("/").pop());
    }
    let n = 0;
    for (const p of wanted) {
      const id = rorToId.get([...wd.get(p)][0]);
      if (id) { resolved.set(p, { id, source: "wikidata" }); n++; }
    }
    wikidataStats = `${wd.size} PICs with a ROR on Wikidata; ${wanted.length} wanted, ${n} resolved`;
  } catch (err) {
    wikidataStats = `failed: ${err.message}`;
  }
}
log(`Wikidata: ${wikidataStats}`);

// -- write ------------------------------------------------------------------------------
const perInst = new Map();
for (const [pic, list] of unlinked) {
  const r = resolved.get(pic);
  if (!r) continue;
  if (!perInst.has(r.id)) perInst.set(r.id, { id: r.id, pics: [], projects: [] });
  const inst = perInst.get(r.id);
  inst.pics.push({ pic, name: picNames.get(pic)?.name || "", country: picNames.get(pic)?.country || "", source: r.source });
  inst.projects.push(...list);
}
fs.rmSync(a.out, { recursive: true, force: true });
fs.mkdirSync(a.out, { recursive: true });
const index = {};
for (const inst of perInst.values()) {
  const seen = new Set();
  inst.projects = inst.projects.filter(([pid, key]) => { const k = pid + "|" + normName(key); if (seen.has(k)) return false; seen.add(k); return true; });
  inst.projects.sort((x, y) => (x[0] < y[0] ? -1 : 1));
  index[inst.id] = inst.projects.length;
  fs.writeFileSync(path.join(a.out, `${inst.id}.json`), JSON.stringify(inst));
}
const generated = new Date().toISOString();
fs.writeFileSync(path.join(a.out, "index.json"), JSON.stringify({ generated, institutions: index }));
const filled = [...perInst.values()].reduce((s, i) => s + i.projects.length, 0);
log(`wrote ${perInst.size} institutions, ${filled} participations, to ${a.out}`);

// -- report ----------------------------------------------------------------------------------
if (a.report) {
  const unresolved = [...unlinked].filter(([p]) => !resolved.has(p)).sort((x, y) => y[1].length - x[1].length).slice(0, 60);
  const topFilled = [...perInst.values()].sort((x, y) => y.projects.length - x.projects.length).slice(0, 40);
  const src = {}; for (const r of resolved.values()) src[r.source] = (src[r.source] || 0) + 1;
  const md = [
    `# CORDIS fill-in build (${generated})`, "",
    `- CORDIS: ${byProject.size} projects, ${picNames.size} PICs, ${orgFiles.length} files`,
    `- OpenAlex: ${awards.size} awards, ${client.requests} requests; ${projectsMissing} CORDIS projects not in OpenAlex`,
    `- Participations lined up: ${rows} (linked ${rowsLinked}, unlinked ${rowsUnlinked}, ambiguous ${rowsUnknown})`,
    `- PICs resolved: ${JSON.stringify(src)}`, `- Wikidata: ${wikidataStats}`,
    `- Fill-in: ${perInst.size} institutions, ${filled} participations`, "",
    "## Most filled-in institutions", "", "| OpenAlex | participations | PICs |", "|---|---|---|",
    ...topFilled.map((i) => `| ${i.id} | ${i.projects.length} | ${i.pics.map((p) => `${p.pic} ${p.name} (${p.source})`).join("; ")} |`), "",
    "## Unresolved PICs with the most unlinked participations", "", "| PIC | name | country | participations |", "|---|---|---|---|",
    ...unresolved.map(([p, l]) => `| ${p} | ${picNames.get(p)?.name} | ${picNames.get(p)?.country} | ${l.length} |`),
  ].join("\n");
  fs.writeFileSync(a.report, md + "\n");
}
