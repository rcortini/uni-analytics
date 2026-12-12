// Collaboration section: international, industry and lead-author shares,
// co-publications between the selected institutions, and top partners.
import { compareCollaboration } from "../collab-data.js";
import { el, fmt, pct, swatch, institutionTable, lineConfig, chartSet } from "./ui.js";

const chart = chartSet();
const $ = (id) => document.getElementById(id);

export const id = "collab";
export const loadingText = "Loading collaboration… about 8 requests per institution and one per pair.";

export async function load({ client, ids, from, to }) {
  return compareCollaboration(client, ids, { yearFrom: from, yearTo: to });
}

export const empty = (data) => data.institutions.every((i) => !i.totals.works);

function drawPairs(data) {
  const table = $("pairs-table");
  const insts = data.institutions;
  if (insts.length < 2) {
    table.replaceChildren();
    $("pairs-card").hidden = true;
    return;
  }
  $("pairs-card").hidden = false;
  table.replaceChildren();
  const head = table.createTHead().insertRow();
  head.appendChild(el("th", { textContent: "Works of … with …" }));
  insts.forEach((inst, j) => head.appendChild(el("th", { scope: "col" }, swatch(j), inst.name)));
  const body = table.createTBody();
  insts.forEach((row, i) => {
    const tr = body.insertRow();
    tr.appendChild(el("th", { scope: "row" }, swatch(i), row.name));
    insts.forEach((_, j) => {
      const n = data.pairs[i][j];
      const td = tr.insertCell();
      if (n == null) { td.textContent = "–"; return; }
      const share = row.totals.works ? n / row.totals.works : null;
      td.append(fmt(n), el("small", { className: "muted", textContent: ` ${pct(share)}` }));
      td.title = `${fmt(n)} works list both ${row.name} and ${insts[j].name}: ${pct(share)} of ${row.name}'s works`;
    });
  });
}

function partnerList(items, { link }) {
  const table = el("table", { className: "summary works-table" });
  const head = table.createTHead().insertRow();
  ["", "Works", "Share"].forEach((t) => head.appendChild(el("th", { textContent: t })));
  const body = table.createTBody();
  for (const p of items) {
    const name = link ? el("a", { href: `institution.html?id=${p.id}`, textContent: p.name }) : p.name;
    body.insertRow().append(el("th", { scope: "row", className: "work-title" }, name),
      el("td", { textContent: fmt(p.works) }), el("td", { textContent: pct(p.share) }));
  }
  return table;
}

function drawPartners(data) {
  $("partners").replaceChildren(...data.institutions.map((inst, i) =>
    el("details", { className: "card chart-table", open: i === 0 },
      el("summary", {}, swatch(i), `${inst.name}: top co-author institutions and countries`),
      el("div", { className: "partner-grid" },
        el("div", { className: "table-scroll" }, el("h3", { textContent: "Institutions" }), partnerList(inst.partners, { link: true })),
        el("div", { className: "table-scroll" }, el("h3", { textContent: "Countries (other than its own)" }), partnerList(inst.countries, { link: false })),
      ))));
}

export function draw(data) {
  institutionTable($("collab-table"), data.institutions, [
    ["Works", (i) => fmt(i.totals.works)],
    ["International co-authorship", (i) => pct(i.totals.intl_share)],
    ["With a company co-author", (i) => pct(i.totals.industry_share)],
    ["Corresponding author at the institution", (i) => pct(i.totals.lead_share)],
    ["Co-author countries (other than its own)", (i) => fmt(i.totals.partner_countries)],
    ["Top partner institution", (i) => (i.partners[0] ? `${i.partners[0].name} (${pct(i.partners[0].share)})` : "–"), { text: true }],
    ["Top partner country", (i) => (i.countries[0] ? `${i.countries[0].name} (${pct(i.countries[0].share)})` : "–"), { text: true }],
  ]);
  chart("intl", $("chart-intl"), lineConfig(data.institutions[0]?.years || [], data.institutions,
    (i) => i.intl_share_per_year, { percent: true }));
  drawPairs(data);
  drawPartners(data);
}
