import test from "node:test";
import assert from "node:assert/strict";
import { fundingProfile, programmeOf, actionOf } from "../../web/js/funding-data.js";
import { parseTable, cordisParticipants, alignProject, resolveVotes } from "../../tools/cordis/lib.mjs";
import { Table } from "./fake.mjs";

// Award shapes copied from live OpenAlex answers (Dec 2026), trimmed.
const AWARDS = [
  {
    id: "https://openalex.org/G1", display_name: "PlantClim", funder_award_id: "101340736",
    funder_scheme: "HORIZON - HORIZON-WIDERA", start_year: 2026, amount: 1_000_000, currency: "EUR",
    recipients: [
      { id: null, display_name: "BOTANICKY USTAV AV CR, V.V.I.", country_code: "CZ", roles: ["lead"], share: 0.5 },
      { id: null, display_name: "UNIVERSITAET INNSBRUCK", country_code: "AT", roles: ["partner"], share: 0.2 },
      { id: "https://openalex.org/I8204097", display_name: "Ludwig-Maximilians-Universität München", country_code: "DE", roles: ["partner"], share: 0.3 },
    ],
  },
  {
    id: "https://openalex.org/G2", display_name: "An ERC grant", funder_award_id: "772000",
    funder_scheme: "ERC-COG", start_year: 2018, amount: 2_000_000, currency: "EUR",
    recipients: [{ id: "https://openalex.org/I8204097", display_name: "LMU", country_code: "DE", roles: ["lead"], share: 1 }],
  },
  {
    id: "https://openalex.org/G3", display_name: "FP7 network", funder_award_id: "250000",
    funder_scheme: "FP7 - MC-ITN", start_year: 2010, amount: 3_000_000, currency: "EUR",
    recipients: [
      { id: null, display_name: "Universität Innsbruck", country_code: "AT", roles: ["lead"], share: 0.4 },
      { id: "https://openalex.org/I8204097", display_name: "LMU", country_code: "DE", roles: ["partner"], share: 0.6 },
    ],
  },
];

function fakeClient() {
  return new Table((path, params) => {
    if (path.startsWith("institutions/")) return { id: `https://openalex.org/${path.split("/")[1]}`, display_name: "Test U", country_code: "AT" };
    assert.equal(path, "awards");
    const f = params.filter;
    let rows = AWARDS;
    const rid = f.match(/recipients\.id:(I\d+)/);
    if (rid) rows = rows.filter((a) => a.recipients.some((r) => r.id?.endsWith("/" + rid[1])));
    const ids = f.match(/funder_award_id:([\d|]+)/);
    if (ids) rows = rows.filter((a) => ids[1].split("|").includes(a.funder_award_id));
    const yr = f.match(/start_year:(\d+)-(\d+)/);
    if (yr) rows = rows.filter((a) => a.start_year >= +yr[1] && a.start_year <= +yr[2]);
    return { meta: { count: rows.length }, results: (params.page || 1) === 1 ? rows : [] };
  });
}

test("programme and action from CORDIS schemes", () => {
  assert.equal(programmeOf("FP7 - CP", "250000"), "FP7");
  assert.equal(programmeOf("H2020 - MSCA-IF", "800000"), "Horizon 2020");
  assert.equal(programmeOf("HORIZON-ERC", "101076260"), "Horizon Europe");
  assert.equal(programmeOf("ERC-STG", "306000"), "FP7");
  assert.equal(programmeOf("ERC-STG", "715000"), "Horizon 2020");
  assert.equal(actionOf("H2020 - MSCA-IF"), "Marie Skłodowska-Curie");
  assert.equal(actionOf("FP7 - MC-IEF"), "Marie Skłodowska-Curie");
  assert.equal(actionOf("ERC-COG"), "ERC");
  assert.equal(actionOf("H2020 - SME-1"), "EIC and SME");
  assert.equal(actionOf("HORIZON - HORIZON-JU-CSA"), "Coordination and support");
  assert.equal(actionOf("FP7 - CP-CSA-Infra"), "Collaborative research");
  assert.equal(actionOf("H2020 - RIA"), "Collaborative research");
  assert.equal(actionOf("H2020 - "), "Other");
});

test("linked institution: shares, contribution, roles, groups", async () => {
  const out = await fundingProfile(fakeClient(), "I8204097", { yearFrom: 2007, yearTo: 2027, loader: async () => null });
  assert.equal(out.totals.projects, 3);
  assert.equal(out.totals.contribution, 300_000 + 2_000_000 + 1_800_000);
  assert.equal(out.totals.coordinated, 1);
  assert.equal(out.totals.erc_grants, 1);
  assert.equal(out.by_programme["FP7"].projects, 1);
  assert.equal(out.by_programme["Horizon 2020"].contribution, 2_000_000);
  assert.equal(out.per_year.projects[out.years.indexOf(2018)], 1);
  assert.equal(out.projects[0].award, "G2"); // largest first
  assert.equal(out.coverage.filled, 0);
});

test("fill-in adds unlinked participations found by legal name", async () => {
  const files = {
    "data/cordis-fill/index.json": { generated: "2026-12-12T00:00:00Z", institutions: { I190249584: 2 } },
    "data/cordis-fill/I190249584.json": {
      id: "I190249584", pics: [{ pic: "999", name: "UNIVERSITAET INNSBRUCK", source: "wikidata" }],
      projects: [["101340736", "UNIVERSITAET INNSBRUCK"], ["250000", "Universität Innsbruck"]],
    },
  };
  const out = await fundingProfile(fakeClient(), "I190249584", { yearFrom: 2007, yearTo: 2027, loader: async (p) => files[p] || null });
  assert.equal(out.totals.projects, 2);
  assert.equal(out.coverage.filled, 2);
  assert.equal(out.totals.coordinated, 1);
  assert.equal(Math.round(out.totals.contribution), 200_000 + 1_200_000);
  assert.ok(out.projects.every((p) => p.source === "cordis-map"));
  // Year filter applies to filled projects too.
  const recent = await fundingProfile(fakeClient(), "I190249584", { yearFrom: 2020, yearTo: 2027, loader: async (p) => files[p] || null });
  assert.equal(recent.totals.projects, 1);
});

test("no fill file: only OpenAlex links", async () => {
  const out = await fundingProfile(fakeClient(), "I190249584", { loader: async () => null });
  assert.equal(out.totals.projects, 0);
  assert.equal(out.coverage.fill_generated, null);
});

test("CORDIS CSV parsing", () => {
  const csv = '﻿projectID;organisationID;name;country;ecContribution\n' +
    '101340736;999;"UNIVERSITAET; INNSBRUCK";AT;200000\n' +
    '101340736;888;"LUDWIG-MAXIMILIANS-UNIVERSITAET ""LMU""";DE;300000,5\r\n' +
    '250000;777;"Line\nbreak";EL;\n';
  const rows = cordisParticipants(parseTable(csv));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].name, "UNIVERSITAET; INNSBRUCK");
  assert.equal(rows[1].name, 'LUDWIG-MAXIMILIANS-UNIVERSITAET "LMU"');
  assert.equal(rows[1].ec, 300000.5);
  assert.equal(rows[2].country, "GR");
  assert.equal(rows[2].ec, 0);
});

test("aligning CORDIS rows with OpenAlex recipients", () => {
  const cordis = [
    { pic: "1", name: "BOTANICKY USTAV AV CR, V.V.I.", country: "CZ", ec: 500 },
    { pic: "2", name: "UNIVERSITAET INNSBRUCK", country: "AT", ec: 200 },
    { pic: "3", name: "LUDWIG-MAXIMILIANS-UNIVERSITAET MUENCHEN", country: "DE", ec: 150 },
    { pic: "4", name: "TECHNISCHE UNIVERSITAET MUENCHEN", country: "DE", ec: 150 },
  ];
  const recipients = [
    { id: null, display_name: "BOTANICKY USTAV AV CR, V.V.I.", country_code: "CZ", share: 0.5 },
    { id: null, display_name: "UNIVERSITAET INNSBRUCK", country_code: "AT", share: 0.2 },
    { id: "https://openalex.org/I8204097", display_name: "LMU", country_code: "DE", share: 0.15 },
    { id: "https://openalex.org/I62916508", display_name: "TUM", country_code: "DE", share: 0.15 },
  ];
  const m = alignProject(cordis, recipients);
  assert.deepEqual(m.map((x) => x.unlinked), [true, true, false, false]);
  assert.equal(m[1].key, "UNIVERSITAET INNSBRUCK");
  // Two German rows with the same share cannot be told apart.
  assert.deepEqual([m[2].openalex, m[3].openalex], [null, null]);

  cordis[3].ec = 100; cordis[0].ec = 550;
  recipients[3].share = 0.1; recipients[0].share = 0.55;
  const m2 = alignProject(cordis, recipients);
  assert.deepEqual([m2[2].openalex, m2[3].openalex], ["I8204097", "I62916508"]);
});

test("votes need a two-thirds majority", () => {
  const votes = new Map([
    ["1", new Map([["I1", 9], ["I2", 1]])],
    ["2", new Map([["I1", 1], ["I2", 1]])],
    ["3", new Map([["I3", 1]])],
  ]);
  const r = resolveVotes(votes);
  assert.equal(r.get("1").id, "I1");
  assert.equal(r.has("2"), false);
  assert.equal(r.get("3").id, "I3");
});
