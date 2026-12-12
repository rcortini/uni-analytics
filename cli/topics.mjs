#!/usr/bin/env node
// Compare topic profiles from the command line (same code as the web page).
//   node cli/topics.mjs I27837315 I63966007 --level field --from 2015 --to 2024 [--csv out.csv]
// Set OPENALEX_API_KEY for a larger budget and fewer requests at subfield/topic level.
import fs from "node:fs";
import { parseArgs } from "node:util";
import { OpenAlexClient, normalizeInstitutionId } from "../web/js/openalex.js";
import { compareInstitutions, DEFAULT_TYPES, LEVELS } from "../web/js/topics-data.js";

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    level: { type: "string", default: "field" }, baseline: { type: "string", default: "world" },
    from: { type: "string" }, to: { type: "string" }, types: { type: "string", default: DEFAULT_TYPES.join(",") },
    "include-children": { type: "boolean", default: false },
    value: { type: "string", default: "specialization" }, top: { type: "string", default: "30" }, csv: { type: "string" },
  },
});
if (!positionals.length || !LEVELS[a.level]) {
  console.error("usage: node cli/topics.mjs I123 [I456 ...] [--level domain|field|subfield|topic] [--baseline world|group] " +
    "[--from Y] [--to Y] [--types a,b|all] [--include-children] [--value counts|shares|specialization|rsi] [--top N] [--csv file]");
  process.exit(2);
}
const client = new OpenAlexClient({ apiKey: process.env.OPENALEX_API_KEY || "" });
const ids = positionals.map((i) => normalizeInstitutionId(i) || i);
let names = {};
try {
  const d = await client.get("institutions", { filter: "openalex_id:" + ids.join("|"), per_page: 50, select: "id,display_name" });
  names = Object.fromEntries((d.results || []).map((r) => [normalizeInstitutionId(r.id), r.display_name]));
} catch { /* cosmetic */ }
const result = await compareInstitutions(client, ids, {
  level: a.level, baseline: a.baseline, yearFrom: a.from ? Number(a.from) : null, yearTo: a.to ? Number(a.to) : null,
  workTypes: a.types === "all" ? null : a.types.split(","), includeChildren: a["include-children"], names,
});

if (a.csv) {
  const esc = (v) => (v === null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const lines = ["institution_id,institution,category_id,category,count,share,baseline_share,specialization,rsi"];
  for (const inst of result.institutions) {
    result.categories.forEach((c, i) => lines.push([inst.id, inst.name, c.id, c.name, inst.counts[i], inst.shares[i],
      c.baseline_share, inst.specialization[i], inst.rsi[i]].map(esc).join(",")));
  }
  fs.writeFileSync(a.csv, lines.join("\n") + "\n");
}
const top = Number(a.top) || result.categories.length;
const cats = result.categories.slice(0, top);
const width = Math.max(8, ...cats.map((c) => c.name.length));
console.log(" ".repeat(width) + result.institutions.map((i) => "  " + i.name.slice(0, 22).padStart(22)).join(""));
cats.forEach((c, idx) => {
  const cells = result.institutions.map((inst) => {
    const v = inst[a.value][idx];
    return "  " + String(v === null ? "-" : Number.isInteger(v) ? v : v.toFixed(3)).padStart(22);
  });
  console.log(c.name.padEnd(width) + cells.join(""));
});
