import test from "node:test";
import assert from "node:assert/strict";
import { fwciImpact, THRESHOLDS } from "../../web/js/impact.js";
import { Works, lognormal, mean, median, round3 } from "./fake.mjs";

test("small population is exact", async () => {
  const values = lognormal(700);
  const r = await fwciImpact(new Works([...values, null, null]), "institutions.id:I1");
  assert.ok(r.exact);
  assert.equal(r.works_with_fwci, 700);
  assert.equal(r.mean, round3(mean(values)));
  assert.deepEqual(r.mean_ci, [r.mean, r.mean]);
  assert.equal(r.median, round3(median(values)));
  assert.equal(r.bands.reduce((a, b) => a + b.count, 0), 700);
});

test("population just above the top group is exact", async () => {
  const values = lognormal(1500);
  const r = await fwciImpact(new Works(values), "x");
  assert.ok(r.exact);
  assert.equal(r.mean, round3(mean(values)));
  assert.equal(r.median, round3(median(values)));
});

test("large population estimate covers the truth", async () => {
  const values = lognormal(20000, 3);
  const trueMean = mean(values), trueMedian = median(values);
  let hitsMean = 0, hitsMedian = 0;
  for (let seed = 0; seed < 10; seed++) {
    const r = await fwciImpact(new Works(values), "x", { seed });
    assert.ok(!r.exact);
    assert.equal(r.sample_size, 1000);
    assert.equal(r.top_works_in_full, 1000);
    hitsMean += r.mean_ci[0] <= trueMean && trueMean <= r.mean_ci[1];
    hitsMedian += r.median_ci[0] <= trueMedian && trueMedian <= r.median_ci[1];
    assert.ok(Math.abs(r.mean - trueMean) < 0.05 * trueMean);
  }
  assert.ok(hitsMean >= 8 && hitsMedian >= 8, `${hitsMean} ${hitsMedian}`);
});

test("bands are exact and strict", async () => {
  const values = [0, 0, 0.2, 0.5, 0.99, 1, 1.5, 2, 3.9, 4, 7, 8, 100];
  const r = await fwciImpact(new Works(values), "x");
  assert.deepEqual(r.bands.map((b) => b.count), [2, 1, 2, 2, 2, 2, 2]);
  assert.equal(r.above_1_share, Math.round((8 / 13) * 1e4) / 1e4);
});

test("same seed gives the same answer, calls are bounded", async () => {
  const works = new Works(lognormal(30000, 5));
  const a = await fwciImpact(works, "x");
  assert.ok(works.calls.length <= 2 + THRESHOLDS.length + 5 + 1 + 5);
  assert.deepEqual(await fwciImpact(works, "x"), a);
});

test("no works", async () => {
  const r = await fwciImpact(new Works([null]), "x");
  assert.equal(r.works_with_fwci, 0);
  assert.equal(r.mean, null);
  assert.equal(r.median, null);
});

for (const n of [3, 1001, 2500]) {
  test(`mostly uncited median is zero (${n})`, async () => {
    const k = Math.floor(n / 3);
    const values = [...Array(n - k).fill(0), ...Array(k).fill(1)];
    const r = await fwciImpact(new Works(values), "x");
    assert.equal(r.median, 0);
    assert.ok(Math.abs(r.mean - k / n) < 0.01);
  });
}
