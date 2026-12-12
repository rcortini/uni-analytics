// Fakes for the OpenAlex client used by the JS tests (no network).

/** Seeded PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fake works endpoint over FWCI values; understands what impact.js sends. */
export class Works {
  constructor(values) {
    this.works = values.map((v, i) => ({ id: `W${i}`, fwci: v }));
    this.calls = [];
    this.apiKey = "";
  }
  async get(path, params) {
    if (path !== "works") throw new Error(path);
    this.calls.push(params);
    let rows = [...this.works];
    for (const part of params.filter.split(",")) {
      if (part === "fwci:!null") rows = rows.filter((w) => w.fwci !== null);
      else if (part === "fwci:0") rows = rows.filter((w) => w.fwci === 0);
      else if (part.startsWith("fwci:<")) { const t = Number(part.slice(6)); rows = rows.filter((w) => w.fwci !== null && w.fwci < t); }
    }
    if (params.sort === "fwci:desc") rows.sort((a, b) => b.fwci - a.fwci);
    if (params.sample) {
      const r = rng(params.seed);
      for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; }
      rows = rows.slice(0, params.sample);
    }
    const perPage = params.per_page || 25, page = params.page || 1;
    return { meta: { count: rows.length }, results: rows.slice((page - 1) * perPage, page * perPage) };
  }
}

export function lognormal(n, seed = 1) {
  const r = rng(seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const out = [...Array(Math.floor(n / 8)).fill(0),
    ...Array.from({ length: n - Math.floor(n / 8) }, () => Math.round(Math.exp(0.3 + 1.2 * normal()) * 1e4) / 1e4)];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

export const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
export function median(v) {
  const s = [...v].sort((a, b) => a - b), m = s.length / 2;
  return s.length % 2 ? s[Math.floor(m)] : (s[m - 1] + s[m]) / 2;
}
export const round3 = (x) => Math.round(x * 1000) / 1000;

/** Client answering from a {"path?sorted-query": data} table, recording calls. */
export class Table {
  constructor(handler, apiKey = "") { this.handler = handler; this.apiKey = apiKey; this.calls = []; }
  async get(path, params = {}) { this.calls.push([path, params]); return this.handler(path, params); }
}
