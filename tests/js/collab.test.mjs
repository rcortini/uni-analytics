import test from "node:test";
import assert from "node:assert/strict";
import { collaborationProfile, compareCollaboration } from "../../web/js/collab-data.js";
import { Table } from "./fake.mjs";

// Answers shaped like live OpenAlex (Dec 2026), for institution I1 (NL) and I2.
function fakeClient() {
  return new Table((path, params) => {
    if (path.startsWith("institutions/")) {
      const id = path.split("/")[1];
      return { id: `https://openalex.org/${id}`, display_name: `Uni ${id}`, country_code: id === "I1" ? "NL" : "DE" };
    }
    assert.equal(path, "works");
    const f = params.filter;
    if (params.group_by === "publication_year") {
      return { group_by: f.includes("countries_distinct_count") ? [{ key: "2020", count: 40 }, { key: "2021", count: 60 }]
        : [{ key: "2020", count: 100 }, { key: "2021", count: 100 }] };
    }
    if (params.group_by === "authorships.countries") {
      return { group_by: [
        { key: "https://openalex.org/countries/NL", key_display_name: "Netherlands", count: 200 },
        { key: "https://openalex.org/countries/DE", key_display_name: "Germany", count: 50 },
        { key: "https://openalex.org/countries/US", key_display_name: "United States", count: 30 },
        { key: "unknown", key_display_name: "unknown", count: 5 },
      ] };
    }
    if (params.group_by === "authorships.institutions.id") {
      return { group_by: [
        { key: "https://openalex.org/I1", key_display_name: "Uni I1", count: 200 },
        { key: "https://openalex.org/I9", key_display_name: "Partner", count: 20 },
      ] };
    }
    const ids = [...f.matchAll(/institutions\.id:(I\d+)/g)].map((m) => m[1]);
    let n = 200;
    if (ids.length === 2) n = 7;
    else if (f.includes("countries_distinct_count:>1")) n = 100;
    else if (f.includes("type:company")) n = 10;
    else if (f.includes("corresponding_institution_ids")) n = 50;
    return { meta: { count: n }, results: [] };
  });
}

test("collaboration profile: shares, partners without itself or its own country", async () => {
  const c = fakeClient();
  const p = await collaborationProfile(c, "I1", { yearFrom: 2020, yearTo: 2021 });
  assert.equal(p.country, "NL");
  assert.deepEqual(p.years, [2020, 2021]);
  assert.deepEqual(p.intl_share_per_year, [0.4, 0.6]);
  assert.equal(p.totals.intl_share, 0.5);
  assert.equal(p.totals.industry_share, 0.05);
  assert.equal(p.totals.lead_share, 0.25);
  assert.equal(p.totals.partner_countries, 2);
  assert.deepEqual(p.countries.map((x) => x.code), ["DE", "US"]);
  assert.equal(p.countries[0].share, 0.25);
  assert.deepEqual(p.partners.map((x) => x.id), ["I9"]);
  const base = c.calls.find(([path, q]) => path === "works" && !q.group_by)[1].filter;
  assert.match(base, /institutions\.id:I1/);
  assert.match(base, /publication_year:2020-2021/);
  assert.match(base, /type:article\|review\|book\|book-chapter/);
});

test("compareCollaboration: symmetric pair counts, one request per pair", async () => {
  const c = fakeClient();
  const d = await compareCollaboration(c, ["I1", "https://openalex.org/I2", "I1"], { yearFrom: 2020, yearTo: 2021 });
  assert.equal(d.institutions.length, 2);
  assert.deepEqual(d.pairs, [[null, 7], [7, null]]);
  const pairCalls = c.calls.filter(([, q]) => (q.filter || "").match(/institutions\.id:I\d+.*institutions\.id:I\d+/));
  assert.equal(pairCalls.length, 1);
});
