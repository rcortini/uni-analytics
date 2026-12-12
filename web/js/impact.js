// Field-weighted citation impact (FWCI) for any OpenAlex works filter.
// Port of the former impact.py; the method is unchanged:
//
// * Bands, exact: counts of works below a few FWCI thresholds (OpenAlex's
//   "<" is strict). Differences give the exact size of each band.
// * The top works, exact: FWCI is very long-tailed, so the TOP_N works with
//   the highest FWCI are fetched in full (sort=fwci:desc, five pages).
// * A seeded random sample of the rest (OpenAlex sample + seed is
//   reproducible), post-stratified by the exact band counts.
//
// The 95% interval of the mean is the stratified standard error with a
// finite-population correction. The median comes from the sample, with a
// distribution-free interval from order statistics, inside the band that the
// exact counts say holds it. Small filters are fetched in full and exact.
// Only works with an FWCI count (fwci:!null).

import { allObject } from "./openalex.js";

export const SAMPLE_SIZE = 1000;
export const TOP_N = 1000;
export const SEED = 20261211;
const PER_PAGE = 200;
const Z = 1.96;

export const THRESHOLDS = [0.5, 1, 2, 4, 8, 16, 32];
const BAND_EDGES = [0.5, 1, 2, 4, 8];
export const BANDS = [
  { id: "0", name: "0 (not cited yet)" },
  { id: "0-0.5", name: "above 0, below 0.5" },
  { id: "0.5-1", name: "0.5 to 1" },
  { id: "1-2", name: "1 to 2" },
  { id: "2-4", name: "2 to 4" },
  { id: "4-8", name: "4 to 8" },
  { id: "8+", name: "8 and above" },
];

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

async function count(client, flt) {
  const data = await client.get("works", { filter: flt, per_page: 1, select: "id" });
  return data.meta?.count || 0;
}

/** Fetch ``size`` works in pages of 200, keeping FWCI values (deduplicated by id). */
async function pages(client, flt, size, params = {}) {
  const n = Math.ceil(size / PER_PAGE);
  if (!n) return [];
  const rows = await Promise.all(Array.from({ length: n }, (_, i) =>
    client.get("works", { filter: flt, per_page: PER_PAGE, page: i + 1, select: "id,fwci", ...params })
      .then((d) => d.results || [])));
  const seen = new Set();
  const values = [];
  for (const w of rows.flat()) {
    if (seen.has(w.id) || w.fwci === null || w.fwci === undefined) continue;
    seen.add(w.id);
    values.push(Number(w.fwci));
  }
  return values.slice(0, size);
}

function meanVar(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const v = n > 1 ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return [mean, v];
}

function stratum(value, edges) {
  if (value === 0) return 0;
  for (let i = 0; i < edges.length; i++) if (value < edges[i]) return i + 1;
  return edges.length + 1;
}

function quantile(ordered, q) {
  const pos = q * (ordered.length - 1);
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return ordered[lo] + (ordered[hi] - ordered[lo]) * (pos - lo);
}

const asc = (a, b) => a - b;

/** Combine the exact top group with a stratified sample of the rest (see impact.py docs). */
export function estimate(population, topValues, nTop, cutoff, rest, restSample, edges, strataCounts) {
  const out = { mean: null, mean_ci: null, median: null, median_ci: null, method: null, exact: false };
  if (!population || (rest && !restSample.length)) return out;
  const topSum = topValues.reduce((a, b) => a + b, 0) + Math.max(0, nTop - topValues.length) * (cutoff || 0);
  const n = restSample.length;
  const exact = n >= rest;
  out.exact = exact;

  let restMean = 0, restVarOfMean = 0;
  if (rest && n) {
    const strata = strataCounts.map(() => []);
    for (const v of restSample) strata[stratum(v, edges)].push(v);
    const weights = strataCounts.map((c) => c / rest);
    const total = strataCounts.reduce((a, b) => a + b, 0);
    if (total === rest && strata.every((s, i) => s.length >= 2 || !weights[i])) {
      strata.forEach((s, i) => {
        if (!weights[i]) return;
        const [m, v] = meanVar(s);
        restMean += weights[i] * m;
        restVarOfMean += (weights[i] * weights[i] * v) / s.length;
      });
      out.method = "top works in full + post-stratified sample";
    } else {
      const [m, v] = meanVar(restSample);
      restMean = m;
      restVarOfMean = v / n;
      out.method = "top works in full + random sample";
    }
  } else if (!rest) {
    out.method = "all works";
  }
  if (exact) out.method = "all works";
  const fpc = exact ? 0 : Math.max(0, 1 - n / rest);

  const mean = (topSum + rest * restMean) / population;
  const se = (rest / population) * Math.sqrt(restVarOfMean * fpc);
  out.mean = round(mean, 3);
  out.mean_ci = [round(Math.max(0, mean - Z * se), 3), round(mean + Z * se, 3)];

  if (exact || !rest) {
    const ties = new Array(Math.max(0, nTop - topValues.length)).fill(cutoff);
    const ordered = [...restSample, ...topValues, ...ties].sort(asc);
    if (ordered.length) {
      const med = round(quantile(ordered, 0.5), 3);
      out.median = med;
      out.median_ci = [med, med];
    }
    return out;
  }
  const target = population / 2;
  let ordered = [...restSample].sort(asc);
  let q = Math.min(1, target / rest);
  if (out.method && out.method.includes("post-stratified")) {
    let before = 0;
    for (let i = 0; i < strataCounts.length; i++) {
      const c = strataCounts[i];
      if (before + c >= target) {
        if (i === 0) { // more than half the works have FWCI 0
          out.median = 0;
          out.median_ci = [0, 0];
          return out;
        }
        ordered = restSample.filter((v) => stratum(v, edges) === i).sort(asc);
        q = (target - before) / c;
        break;
      }
      before += c;
    }
  }
  const m = ordered.length;
  out.median = round(quantile(ordered, q), 3);
  const half = Z * Math.sqrt(m * q * (1 - q));
  const lo = Math.max(0, Math.floor(m * q - half) - 1);
  const hi = Math.min(m - 1, Math.ceil(m * q + half) - 1);
  out.median_ci = [round(ordered[lo], 3), round(ordered[hi], 3)];
  return out;
}

/** FWCI summary for the works matching ``flt`` (an OpenAlex filter string). About 15 calls. */
export async function fwciImpact(client, flt, { sampleSize = SAMPLE_SIZE, topN = TOP_N, seed = SEED } = {}) {
  const base = `${flt},fwci:!null`;
  const jobs = { with_fwci: count(client, base), zero: count(client, `${base},fwci:0`) };
  for (const t of THRESHOLDS) jobs[t] = count(client, `${base},fwci:<${t}`);
  const counts = await allObject(jobs);
  const population = counts.with_fwci;
  const below = [counts.zero, ...BAND_EDGES.map((t) => counts[t]), population];
  const bandCounts = [below[0], ...below.slice(1).map((b, i) => Math.max(0, b - below[i]))];

  const result = {
    works_with_fwci: population,
    seed,
    above_1_share: population ? round(bandCounts.slice(3).reduce((a, b) => a + b, 0) / population, 4) : null,
    bands: BANDS.map((b, i) => ({
      id: b.id, name: b.name, count: bandCounts[i],
      share: population ? round(bandCounts[i] / population, 4) : null,
    })),
  };
  if (!population) {
    return { ...result, ...estimate(0, [], 0, null, 0, [], [], []), sample_size: 0, top_works_in_full: 0 };
  }

  const topValues = await pages(client, base, Math.min(topN, population, 10000), { sort: "fwci:desc" });
  let cutoff, rest, nTop;
  if (population <= topValues.length) {
    cutoff = null; rest = 0; nTop = topValues.length;
  } else {
    cutoff = Math.min(...topValues);
    rest = await count(client, `${base},fwci:<${cutoff}`);
    nTop = population - rest;
  }

  const edges = THRESHOLDS.filter((t) => cutoff === null || t < cutoff);
  let restSample = [], strataCounts = [];
  if (rest) {
    const cum = [counts.zero, ...edges.map((t) => counts[t]), rest];
    strataCounts = [cum[0], ...cum.slice(1).map((c, i) => Math.max(0, c - cum[i]))];
    const size = Math.min(sampleSize, rest, 10000);
    restSample = size >= rest
      ? await pages(client, `${base},fwci:<${cutoff}`, rest)
      : await pages(client, `${base},fwci:<${cutoff}`, size, { sample: size, seed });
  }
  return {
    ...result,
    ...estimate(population, topValues, nTop, cutoff, rest, restSample, edges, strataCounts),
    sample_size: restSample.length,
    top_works_in_full: nTop,
    top_cutoff: cutoff,
  };
}
