import test from "node:test";
import assert from "node:assert/strict";
import * as pub from "../../web/js/publications-data.js";
import { Table } from "./fake.mjs";

const parse = (args = {}) => pub.parseFilters(new URLSearchParams(args), "I1");

test("defaults use scholarly types and the full range", () => {
  const p = parse();
  assert.deepEqual(p.types, pub.DEFAULT_TYPES);
  assert.equal(pub.filterString(p),
    `institutions.id:I1,publication_year:${pub.FIRST_YEAR}-${pub.lastYear()},type:article|review|book|book-chapter`);
});

test("filter string covers every kind", () => {
  const flt = pub.filterString(parse({
    from: "2015", to: "2020", types: "all", oa: "gold,diamond", source_type: "ebook platform",
    field: "27", country: "us,-CN", partner: "I9", lang: "en", sdg: "-3", keyword: "covid-19",
    impact: "top10", intl: "1", industry: "1", lead: "1", children: "1", noretracted: "1",
  }));
  assert.ok(flt.startsWith("authorships.institutions.lineage:I1,publication_year:2015-2020,"));
  const parts = flt.split(",");
  assert.ok(!parts.some((x) => x.startsWith("type:")));
  for (const part of ["open_access.oa_status:gold|diamond", "primary_location.source.type:ebook platform",
    "primary_topic.field.id:27", "authorships.countries:US", "authorships.countries:!CN",
    "authorships.institutions.id:I9", "language:en", "sustainable_development_goals.id:!3",
    "keywords.id:covid-19", "citation_normalized_percentile.is_in_top_10_percent:true",
    "countries_distinct_count:>1", "authorships.institutions.type:company",
    "corresponding_institution_ids:I1", "is_retracted:false"]) {
    assert.ok(parts.includes(part), part);
  }
});

for (const args of [{ field: "27,x:1" }, { partner: "I1|I2" }, { types: "dataset,bogus" }, { oa: "free" },
  { impact: "top5" }, { from: "2020", to: "2010" }, { from: "soon" }, { keyword: "a,b:c" }]) {
  test(`rejects values that could inject filters: ${JSON.stringify(args)}`, () => {
    assert.throws(() => parse(args), pub.FilterError);
  });
}

test("rejects a bad institution id", () => {
  assert.throws(() => pub.parseFilters(new URLSearchParams(), "W1"), pub.FilterError);
});

test("topic level drills down", () => {
  assert.equal(pub.topicLevel(parse()), "field");
  assert.equal(pub.topicLevel(parse({ domain: "1" })), "field");
  assert.equal(pub.topicLevel(parse({ field: "27" })), "subfield");
  assert.equal(pub.topicLevel(parse({ field: "27", subfield: "2739" })), "topic");
  assert.equal(pub.topicLevel(parse({ topic: "T1" })), null);
  assert.equal(pub.topicLevel(parse({ field: "-27" })), "field");
});

test("median needs an unbroken histogram", () => {
  const groups = [[0, 2], [1, 3], [2, 1], [9, 4]].map(([k, c]) => ({ key: String(k), count: c }));
  assert.equal(pub.medianFromHistogram(groups, 10), 1);
  assert.equal(pub.medianFromHistogram(groups, 30), null);
  assert.equal(pub.medianFromHistogram([{ key: "1", count: 5 }], 5), 1);
  assert.equal(pub.medianFromHistogram([{ key: "4", count: 1 }, { key: "5", count: 5 }], 10, 3), 5);
  assert.equal(pub.medianFromHistogram([{ key: "4", count: 1 }], 10, 6), null);
});

function profileHandler(path, params) {
  const flt = params.filter || "";
  if (path.startsWith("institutions/")) {
    return { display_name: "Alpha", country_code: "GB", type: "education", works_count: 50, cited_by_count: 900,
      summary_stats: { h_index: 12, i10_index: 30, "2yr_mean_citedness": 2.5 } };
  }
  if (path === "fields/27") return { display_name: "Medicine" };
  const gb = params.group_by;
  if (gb === "publication_year") {
    if (flt.includes("is_oa:true")) return { meta: { count: 6 }, group_by: [{ key: "2020", count: 6 }] };
    if (flt.includes("top_10_percent")) return { meta: { count: 2 }, group_by: [{ key: "2021", count: 2 }] };
    return { meta: { count: 10 }, group_by: [{ key: "2020", count: 7 }, { key: "2021", count: 3 }] };
  }
  const groups = {
    cited_by_count: [["0", 2], ["1", 2], ["2", 3], ["5", 3]],
    countries_distinct_count: [["1", 4], ["2", 6]],
    "authorships.institutions.type": [["https://openalex.org/institution-types/education", 10],
      ["https://openalex.org/institution-types/company", 1]],
    "citation_normalized_percentile.is_in_top_1_percent": [["false", 9], ["true", 1]],
    "authorships.countries": [["https://openalex.org/countries/GB", 10], ["https://openalex.org/countries/US", 4]],
    "authorships.institutions.id": [["https://openalex.org/I1", 10], ["https://openalex.org/I2", 3]],
    "primary_topic.field.id": [["https://openalex.org/fields/27", 8]],
  }[gb];
  if (gb) {
    return { meta: { count: 10 }, group_by: (groups || []).map(([k, c]) => ({ key: k, key_display_name: k.split("/").pop(), count: c })) };
  }
  if (params.sort === "cited_by_count:desc") {
    return { results: [{ id: "https://openalex.org/W1", display_name: "Paper", publication_year: 2020,
      cited_by_count: 5, fwci: 1.5, primary_location: { source: { display_name: "J" } } }] };
  }
  if (params.sort === "fwci:desc" || params.sample) return { meta: { count: 0 }, results: [] };
  return { meta: { count: flt.includes("fwci") ? 5 : 4 } };
}

test("profile metrics and labels", async () => {
  const c = new Table(profileHandler);
  const r = await pub.profileWithLabels(c, parse({ from: "2020", to: "2021", field: "27" }));
  const m = r.metrics;
  assert.equal(m.works, 10);
  assert.equal(m.oa_share, 0.6); assert.equal(m.top10_share, 0.2); assert.equal(m.top1_share, 0.1);
  assert.equal(m.fwci_above_1_share, 0.5); assert.equal(m.corresponding_share, 0.4);
  assert.equal(m.cited_share, 0.8); assert.equal(m.median_citations, 2);
  assert.equal(m.international_share, 0.6); assert.equal(m.industry_share, 0.1);
  assert.deepEqual(r.per_year.works, [7, 3]);
  assert.deepEqual(r.per_year.oa_share, [Math.round((6 / 7) * 1e4) / 1e4, 0]);
  assert.deepEqual(r.breakdowns.countries.map((x) => x.id), ["US"]);
  assert.deepEqual(r.breakdowns.partners.map((x) => x.id), ["I2"]);
  assert.equal(r.breakdowns.topics.level, "subfield");
  assert.equal(r.institution.all_time.h_index, 12);
  assert.equal(r.top_works[0].source, "J");
  assert.deepEqual(r.filter_labels, { field: { 27: "Medicine" } });
});

test("autocomplete maps ids and needs two letters", async () => {
  const c = new Table((path) => {
    assert.equal(path, "autocomplete/topics");
    return { results: [{ id: "https://openalex.org/T5", display_name: "Stars", hint: "astro" }] };
  });
  assert.deepEqual(await pub.autocomplete(c, "topic", "st"), [{ id: "T5", name: "Stars", hint: "astro" }]);
  assert.deepEqual(await pub.autocomplete(c, "topic", "s"), []);
  assert.deepEqual(await pub.autocomplete(c, "country", "it"), []);
});
