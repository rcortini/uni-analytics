import test from "node:test";
import assert from "node:assert/strict";
import { buildFilters, categoryId, compareInstitutions, topicProfile } from "../../web/js/topics-data.js";
import { Table } from "./fake.mjs";

const F = "https://openalex.org/fields/";
const WORLD = [
  { key: F + "17", key_display_name: "Computer Science", count: 500 },
  { key: F + "27", key_display_name: "Medicine", count: 400 },
  { key: F + "31", key_display_name: "Physics and Astronomy", count: 100 },
  { key: "unknown", key_display_name: "unknown", count: 999 },
];
const INST = {
  I1: [{ key: F + "17", key_display_name: "Computer Science", count: 30 },
       { key: F + "31", key_display_name: "Physics and Astronomy", count: 70 }],
  I2: [{ key: F + "27", key_display_name: "Medicine", count: 80 },
       { key: F + "17", key_display_name: "Computer Science", count: 20 }],
};
const fake = (apiKey = "") => new Table((path, params) => {
  const inst = (params.filter || "").split(",")
    .filter((f) => f.startsWith("institutions.id:") || f.startsWith("authorships.institutions.lineage:"))
    .map((f) => f.split(":")[1]);
  return { meta: { next_cursor: null }, group_by: inst.length ? INST[inst[0]] : WORLD };
}, apiKey);

const byName = (result, inst, cat) => {
  const i = result.institutions.find((x) => x.name === inst);
  const idx = result.categories.map((c) => c.name).indexOf(cat);
  return Object.fromEntries(["counts", "shares", "specialization", "rsi"].map((k) => [k, i[k][idx]]));
};

test("category id", () => {
  assert.equal(categoryId(F + "17"), "17");
  assert.equal(categoryId("https://openalex.org/T10001"), "T10001");
});

test("build filters", () => {
  assert.deepEqual(buildFilters({ institutionId: "https://openalex.org/I1", yearFrom: 2015, yearTo: 2024, workTypes: ["article", "review"] }),
    ["institutions.id:I1", "publication_year:2015-2024", "type:article|review"]);
  assert.deepEqual(buildFilters({ yearFrom: 2015, workTypes: null }), ["publication_year:>2014"]);
  assert.deepEqual(buildFilters({ yearTo: 2020, workTypes: null }), ["publication_year:<2021"]);
  assert.equal(buildFilters({ institutionId: "I1", includeChildren: true })[0], "authorships.institutions.lineage:I1");
  assert.equal(buildFilters().at(-1), "type:article|review|book|book-chapter");
  assert.throws(() => buildFilters({ institutionId: "W123" }));
});

test("profile drops unknown", async () => {
  const prof = await topicProfile(fake(), null, "field", { workTypes: null });
  assert.deepEqual([...prof], [["17", ["Computer Science", 500]], ["27", ["Medicine", 400]], ["31", ["Physics and Astronomy", 100]]]);
});

test("world baseline specialization", async () => {
  const r = await compareInstitutions(fake(), ["I1", "https://openalex.org/I2"], {
    level: "field", yearFrom: 2015, yearTo: 2024, names: { I1: "Alpha", I2: "Beta" } });
  assert.ok(Math.abs(byName(r, "Alpha", "Physics and Astronomy").specialization - 7) < 1e-9);
  assert.ok(Math.abs(byName(r, "Alpha", "Computer Science").specialization - 0.6) < 1e-9);
  const med = byName(r, "Alpha", "Medicine");
  assert.equal(med.counts, 0); assert.equal(med.specialization, 0); assert.equal(med.rsi, -1);
  assert.deepEqual(r.categories.map((c) => c.id), ["27", "31", "17"]); // most works across the selection first
});

test("group baseline pools the selection", async () => {
  const r = await compareInstitutions(fake(), ["I1", "I2"], { level: "field", baseline: "group" });
  const cs = r.categories.find((c) => c.id === "17");
  assert.ok(Math.abs(cs.baseline_share - 0.25) < 1e-9);
});

test("keyless subfields fall back to one request per field", async () => {
  const calls = [];
  const c = new Table((path, params) => {
    calls.push(params);
    if (params.group_by === "primary_topic.field.id") {
      return { meta: { next_cursor: null }, group_by: [{ key: F + "17", key_display_name: "CS", count: 3 }, { key: F + "27", key_display_name: "Med", count: 2 }] };
    }
    if (params.filter.includes("primary_topic.field.id:")) {
      const f = params.filter.split("primary_topic.field.id:")[1];
      return { meta: { next_cursor: null }, group_by: [{ key: `https://openalex.org/subfields/${f}01`, key_display_name: `S${f}`, count: 1 }] };
    }
    return { meta: { next_cursor: "more" }, group_by: [{ key: "https://openalex.org/subfields/1701", count: 1 }] };
  });
  const prof = await topicProfile(c, "I1", "subfield");
  assert.deepEqual([...prof.keys()].sort(), ["1701", "2701"]);
});
