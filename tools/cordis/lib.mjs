// Pure helpers for the CORDIS fill-in build (build-fill.mjs). No network.
//
// OpenAlex's awards already carry every CORDIS participant of a project, and
// link most of them to an OpenAlex institution. Where it could not, the row
// keeps the CORDIS legal name and has no id. These helpers line up CORDIS's
// own participant rows (which carry the PIC) with OpenAlex's recipients of the
// same project, learn PIC -> OpenAlex institution from the rows OpenAlex did
// link, and collect the rows it did not.

/** Parse delimited text (RFC 4180 quoting, any delimiter) into arrays of fields. */
export function parseDelimited(text, delimiter = ";") {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], field = "", i = 0, quoted = false;
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === "") { quoted = true; i++; continue; }
    if (c === delimiter) { row.push(field); field = ""; i++; continue; }
    if (c === "\n" || c === "\r") {
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      i += c === "\r" && text[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Rows as objects keyed by the header row. Guesses ; or , from the header. */
export function parseTable(text) {
  const firstLine = text.slice(0, text.indexOf("\n") + 1 || undefined);
  const delimiter = (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ";" : ",";
  const [header, ...rows] = parseDelimited(text, delimiter);
  const keys = header.map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

/** Upper case, no accents, punctuation as spaces: for comparing legal names. */
export function normName(name) {
  return String(name || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

// CORDIS uses EL for Greece and UK for the United Kingdom; OpenAlex uses ISO codes.
const COUNTRY_FIX = { EL: "GR", UK: "GB" };
export const isoCountry = (c) => { const u = String(c || "").trim().toUpperCase(); return COUNTRY_FIX[u] || u; };

const num = (v) => { const x = Number(String(v ?? "").replace(",", ".")); return Number.isFinite(x) ? x : 0; };

/** CORDIS organization.csv rows -> {projectId, pic, name, country, ec}. */
export function cordisParticipants(rows) {
  return rows
    .filter((r) => r.projectID && r.organisationID)
    .map((r) => ({
      projectId: String(r.projectID).trim(),
      pic: String(r.organisationID).trim(),
      name: r.name || "",
      country: isoCountry(r.country),
      ec: num(r.ecContribution),
    }));
}

const SHARE_TOLERANCE = 0.002;
const shortId = (id) => (id ? String(id).split("/").pop() : null);

/**
 * Line up one project's CORDIS rows with its OpenAlex recipients.
 * Returns one entry per CORDIS row: {pic, openalex: "I…"|null, key} where
 * ``key`` is how the browser finds the row again among the award's recipients
 * (the CORDIS legal name when OpenAlex left it unlinked), or null when the row
 * could not be told apart from another one.
 */
export function alignProject(cordisRows, recipients) {
  const out = cordisRows.map((r) => ({ pic: r.pic, openalex: null, key: null, unlinked: false }));
  const totalEc = cordisRows.reduce((a, r) => a + r.ec, 0);
  const free = recipients.map((r, i) => ({ ...r, i, id: shortId(r.id), country: isoCountry(r.country_code) }));
  const used = new Set();

  // 1. OpenAlex keeps the CORDIS legal name on rows it could not link.
  const unlinked = new Map();
  for (const r of free) if (!r.id) {
    const k = normName(r.display_name);
    if (!unlinked.has(k)) unlinked.set(k, []);
    unlinked.get(k).push(r);
  }
  cordisRows.forEach((row, j) => {
    const cands = (unlinked.get(normName(row.name)) || []).filter((r) => !used.has(r.i));
    if (!cands.length) return;
    used.add(cands[0].i);
    Object.assign(out[j], { key: cands[0].display_name, unlinked: true });
  });

  // 2. Linked rows: same country and the same share of the EC contribution,
  //    when exactly one CORDIS row and one recipient fit.
  const linked = free.filter((r) => r.id && !used.has(r.i));
  const open = cordisRows.map((row, j) => ({ row, j })).filter(({ j }) => !out[j].unlinked);
  const share = (row) => (totalEc > 0 ? row.ec / totalEc : null);
  const fits = (row, rec) => rec.country === row.country &&
    (rec.share == null || share(row) == null ? rec.share == null && !row.ec : Math.abs(rec.share - share(row)) <= SHARE_TOLERANCE);
  for (const { row, j } of open) {
    const recs = linked.filter((rec) => fits(row, rec));
    if (recs.length !== 1) continue;
    const rivals = open.filter((o) => fits(o.row, recs[0]));
    if (rivals.length !== 1) continue;
    out[j].openalex = recs[0].id;
  }
  // A project with one participant on each side is unambiguous whatever the shares.
  if (cordisRows.length === 1 && recipients.length === 1 && free[0].id) out[0].openalex = free[0].id;
  return out;
}

/**
 * PIC -> OpenAlex id from votes: the most common id, if it has at least two
 * thirds of the PIC's linked rows. ``votes`` is Map(pic -> Map(id -> n)).
 */
export function resolveVotes(votes) {
  const out = new Map();
  for (const [pic, ids] of votes) {
    const total = [...ids.values()].reduce((a, b) => a + b, 0);
    const [best, n] = [...ids].sort((a, b) => b[1] - a[1])[0] || [];
    if (best && n / total >= 2 / 3) out.set(pic, { id: best, source: "openalex", votes: n, of: total });
  }
  return out;
}
