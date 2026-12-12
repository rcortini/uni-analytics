import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../../web/js/benchmark-data.js";
import { Table } from "./fake.mjs";

// Response shapes copied from live OpenAlex answers (Dec 2026).
const ENTITY = {
  id: "https://openalex.org/I40120149", display_name: "University of Oxford", country_code: "GB", type: "education",
  works_count: 566781, cited_by_count: 28031045,
  counts_by_year: [
    { year: 2021, cited_by_count: 1865213 }, { year: 2020, cited_by_count: 1621744 },
    { year: 2012, cited_by_count: 672001 }, { year: 2011, cited_by_count: 0 },
  ],
  summary_stats: { "2yr_mean_citedness": 5.82, h_index: 1466, i10_index: 257116 },
};

const fake = () => new Table((path, params) => {
  if (path.startsWith("institutions/")) return ENTITY;
  const flt = params.filter;
  if (!params.group_by) {
    if (flt.includes("top_10_percent")) return { meta: { count: 28 }, results: [] };
    if (flt.includes("top_1_percent")) return { meta: { count: 3 }, results: [] };
    if (flt.includes("fwci:<") || flt.includes("fwci:0")) return { meta: { count: 0 }, results: [] };
    const rows = [0.5, 1.0, 2.0, 4.5].map((v, i) => ({ id: `W${i}`, fwci: v }));
    return { meta: { count: 4 }, results: (params.page || 1) === 1 ? rows : [] };
  }
  if (params.group_by === "open_access.oa_status") return { group_by: [{ key: "green", count: 30 }, { key: "closed", count: 70 }] };
  if (flt.includes("is_oa:true")) return { group_by: [{ key: "2020", count: 50 }] };
  return { group_by: [{ key: "2020", count: 100 }, { key: "2011", count: 40 }] };
});

test("compare builds series", async () => {
  const out = await compare(fake(), ["I40120149"], { yearFrom: 2010, yearTo: 2021 });
  const inst = out.institutions[0];
  const at = (field, y) => inst[field][inst.years.indexOf(y)];
  assert.deepEqual(inst.years, Array.from({ length: 12 }, (_, i) => 2010 + i));
  assert.equal(at("publications", 2020), 100);
  assert.equal(at("publications", 2015), 0);
  assert.equal(at("oa_share", 2020), 0.5);
  assert.equal(at("oa_share", 2015), null);
  assert.equal(at("citations_received", 2011), null); // zeros before the first reported year mean no data
  assert.equal(at("citations_received", 2012), 672001);
  assert.equal(at("citations_received", 2015), null);
  assert.equal(inst.totals.publications_in_range, 140);
  assert.equal(inst.totals.h_index, 1466);
  assert.deepEqual(inst.oa_status, { green: 30, closed: 70 });
  assert.equal(inst.totals.top10_share, 0.2);
  assert.equal(inst.totals.top1_share, Math.round((3 / 140) * 1e4) / 1e4);
  assert.equal(inst.totals.fwci_mean, 2.0);
  assert.equal(inst.totals.fwci_median, 1.5);
  assert.ok(inst.impact.exact);
});

test("compare swaps reversed years", async () => {
  const out = await compare(fake(), ["I1"], { yearFrom: 2020, yearTo: 2018 });
  assert.deepEqual([out.year_from, out.year_to], [2018, 2020]);
});
