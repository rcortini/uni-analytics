import test from "node:test";
import assert from "node:assert/strict";
import { OpenAlexClient, OpenAlexError, normalizeInstitutionId } from "../../web/js/openalex.js";

const response = (status, body, headers = {}) => ({
  status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
});

test("normalize institution id", () => {
  assert.equal(normalizeInstitutionId("i123"), "I123");
  assert.equal(normalizeInstitutionId("https://openalex.org/I5"), "I5");
  assert.equal(normalizeInstitutionId("W5"), null);
  assert.equal(normalizeInstitutionId(""), null);
});

test("sends the key, caches without it, shares identical requests", async () => {
  const urls = [];
  const c = new OpenAlexClient({ apiKey: "k&1", maxRps: 1000, fetch: async (u) => { urls.push(u); return response(200, { ok: 1 }); } });
  const [a, b] = await Promise.all([c.get("works", { filter: "x", page: 1 }), c.get("works", { page: 1, filter: "x" })]);
  assert.deepEqual(a, { ok: 1 }); assert.deepEqual(b, { ok: 1 });
  assert.equal(urls.length, 1);
  assert.equal(urls[0], "https://api.openalex.org/works?filter=x&page=1&api_key=k%261");
  await c.get("works", { filter: "x", page: 1 });
  assert.equal(urls.length, 1, "second call comes from the cache");
});

test("no key, no api_key parameter; null params dropped", async () => {
  const urls = [];
  const c = new OpenAlexClient({ apiKey: "", ttlMs: 0, maxRps: 1000, fetch: async (u) => { urls.push(u); return response(200, {}); } });
  await c.get("/institutions", { search: "a b", per_page: null });
  assert.equal(urls[0], "https://api.openalex.org/institutions?search=a+b");
});

test("retries 429 then succeeds", async () => {
  let n = 0;
  const c = new OpenAlexClient({ ttlMs: 0, maxRps: 1000, apiKey: "",
    fetch: async () => (++n < 2 ? response(429, "slow down", { "retry-after": "0" }) : response(200, { ok: true })) });
  assert.deepEqual(await c.get("works"), { ok: true });
  assert.equal(n, 2);
});

test("errors carry a user-facing hint", async () => {
  const c = new OpenAlexClient({ ttlMs: 0, maxRps: 1000, maxRetries: 0, apiKey: "bad",
    fetch: async () => response(401, { error: "Invalid key" }) });
  await assert.rejects(c.get("works"), (err) => err instanceof OpenAlexError && err.status === 401 &&
    err.hint.includes("Invalid key") && err.hint.includes("Settings"));
  const offline = new OpenAlexClient({ ttlMs: 0, maxRetries: 0, fetch: async () => { throw new TypeError("Failed to fetch"); } });
  await assert.rejects(offline.get("works"), (err) => err.hint.includes("could not connect"));
});
