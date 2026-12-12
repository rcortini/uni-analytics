// OpenAlex client for the browser: the visitor's own API key, a response
// cache, request pacing and retries. Port of the former openalex.py.
//
// The key lives in this browser's localStorage and is sent only to
// api.openalex.org, as the api_key query parameter. Without a key OpenAlex
// still answers, with a small daily budget shared by the visitor's IP address.
//
// Responses are cached for a day in the browser's Cache Storage (a memory map
// where that is not available), because OpenAlex data changes slowly and every
// call costs budget. The cache key leaves out the API key.

export const BASE_URL = "https://api.openalex.org";
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_STORAGE = "uni-analytics:openalex-api-key";
const CACHE_NAME = "uni-analytics-openalex-v1";
const MAX_RPS = 8; // OpenAlex allows 10 requests per second

export class OpenAlexError extends Error {
  /** ``hint`` is a short, user-facing explanation; ``message`` keeps the detail. */
  constructor(message, { hint, status } = {}) {
    super(message);
    this.name = "OpenAlexError";
    this.hint = hint || "OpenAlex could not be reached right now. Try again in a minute.";
    this.status = status ?? null;
  }
}

const INSTITUTION_ID_RE = /^(?:https?:\/\/openalex\.org\/)?(I\d+)$/i;

/** ``I123`` from ``I123`` or ``https://openalex.org/I123``; null if invalid. */
export function normalizeInstitutionId(value) {
  if (!value) return null;
  const m = String(value).trim().match(INSTITUTION_ID_RE);
  return m ? m[1].toUpperCase() : null;
}

// -- the visitor's key ----------------------------------------------------------

function storage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function getApiKey() {
  return (storage()?.getItem(KEY_STORAGE) || "").trim();
}

export function setApiKey(key) {
  const s = storage();
  if (!s) return;
  if (key && key.trim()) s.setItem(KEY_STORAGE, key.trim());
  else s.removeItem(KEY_STORAGE);
}

// -- errors -----------------------------------------------------------------------

function errorMessage(body) {
  try {
    const data = JSON.parse(body);
    const parts = ["error", "message"].filter((k) => data[k]).map((k) => String(data[k]));
    if (parts.length) return parts.join(" ").slice(0, 300);
  } catch { /* not JSON */ }
  return (body || "").trim().slice(0, 300);
}

function statusHint(status, body, hasKey) {
  if (status === 429) {
    return hasKey
      ? "OpenAlex's request limit for your API key was reached. Try again later (budgets reset daily)."
      : "OpenAlex's request limit was reached. Without an API key the daily budget is shared by everyone " +
        "on your network; add a free key under Settings (top right) or try again later.";
  }
  if (status === 401 || status === 403) {
    return `OpenAlex refused the request (${status}): ${errorMessage(body)} ` +
      (hasKey ? "Check the API key under Settings." : "An API key (Settings, top right) may be needed.");
  }
  if (status >= 400 && status < 500) return `OpenAlex rejected the request (${status}): ${errorMessage(body)}`;
  return `OpenAlex is having trouble (${status}). Try again in a few minutes.`;
}

const NETWORK_HINT =
  "Your browser could not connect to api.openalex.org. Check that you are online; " +
  "an ad blocker, firewall or company proxy may also be blocking it.";

// -- cache ------------------------------------------------------------------------

/** Cache Storage when the page runs in a secure context, otherwise a Map. */
class ResponseCache {
  constructor(ttlMs) {
    this.ttlMs = ttlMs;
    this.memory = new Map();
    this.store = null;
    if (ttlMs > 0 && globalThis.caches && globalThis.isSecureContext !== false) {
      this.store = globalThis.caches.open(CACHE_NAME).catch(() => null);
    }
  }

  async read(key) {
    if (this.ttlMs <= 0) return null;
    const hit = this.memory.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.data;
    const store = await this.store;
    if (!store) return null;
    try {
      const res = await store.match(key);
      if (!res) return null;
      const at = Number(res.headers.get("x-cached-at") || 0);
      if (Date.now() - at > this.ttlMs) { store.delete(key); return null; }
      const data = await res.json();
      this.memory.set(key, { at, data });
      return data;
    } catch {
      return null;
    }
  }

  async write(key, data) {
    if (this.ttlMs <= 0) return;
    const at = Date.now();
    this.memory.set(key, { at, data });
    const store = await this.store;
    if (!store) return;
    try {
      await store.put(key, new Response(JSON.stringify(data), {
        headers: { "content-type": "application/json", "x-cached-at": String(at) },
      }));
    } catch { /* quota or private mode: the memory copy is enough */ }
  }

  /** Drop expired entries (or all of them). Returns how many were removed. */
  async prune(all = false) {
    let removed = 0;
    if (all) { removed += this.memory.size; this.memory.clear(); }
    const store = await this.store;
    if (!store) return removed;
    for (const req of await store.keys()) {
      const res = all ? null : await store.match(req);
      const at = Number(res?.headers.get("x-cached-at") || 0);
      if (all || Date.now() - at > this.ttlMs) { await store.delete(req); removed++; }
    }
    return removed;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class OpenAlexClient {
  /**
   * ``apiKey``: a string, or a function returning one (default: the key saved
   * in Settings). ``fetch`` can be swapped for tests.
   */
  constructor({ apiKey = getApiKey, ttlMs = DEFAULT_TTL_MS, fetch = globalThis.fetch?.bind(globalThis),
                maxRetries = 3, maxRps = MAX_RPS } = {}) {
    this._apiKey = apiKey;
    this.fetch = fetch;
    this.maxRetries = maxRetries;
    this.minInterval = 1000 / maxRps;
    this.nextSlot = 0;
    this.cache = new ResponseCache(ttlMs);
    this.inflight = new Map();
    this.requests = 0; // network requests made (for the status line)
    this.lastRateLimit = null; // {remainingUsd, limitUsd} from the last answer
  }

  get apiKey() {
    return typeof this._apiKey === "function" ? this._apiKey() : this._apiKey || "";
  }

  async waitForSlot() {
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot);
    this.nextSlot = slot + this.minInterval;
    if (slot > now) await sleep(slot - now);
  }

  /** GET ``BASE_URL/path`` with ``params`` (an object), using the cache when fresh. */
  get(path, params = {}) {
    const clean = Object.entries(params)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => [k, String(v)])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const query = new URLSearchParams(clean).toString();
    const url = `${BASE_URL}/${path.replace(/^\/+/, "")}${query ? "?" + query : ""}`;
    // Identical requests made at the same time (pages fan out) share one fetch.
    if (!this.inflight.has(url)) {
      const p = this._get(url).finally(() => this.inflight.delete(url));
      this.inflight.set(url, p);
    }
    return this.inflight.get(url);
  }

  async _get(url) {
    const cached = await this.cache.read(url);
    if (cached !== null) return cached;

    const key = this.apiKey;
    const requestUrl = key ? `${url}${url.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(key)}` : url;
    const path = url.slice(BASE_URL.length);
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let res;
      try {
        await this.waitForSlot();
        this.requests++;
        res = await this.fetch(requestUrl);
      } catch (exc) {
        if (attempt < this.maxRetries) { await sleep(1000 * 2 ** attempt); continue; }
        throw new OpenAlexError(`Could not reach OpenAlex: ${exc}`, { hint: NETWORK_HINT });
      }
      const remaining = res.headers?.get?.("x-ratelimit-remaining-usd");
      if (remaining != null) {
        this.lastRateLimit = { remainingUsd: Number(remaining), limitUsd: Number(res.headers.get("x-ratelimit-limit-usd")) };
      }
      // 429 is mostly the per-second limit: retrying after a pause is free.
      if ([429, 500, 502, 503, 504].includes(res.status) && attempt < this.maxRetries) {
        const retryAfter = res.headers?.get?.("retry-after");
        await sleep(retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      const text = await res.text();
      if (res.status !== 200) {
        throw new OpenAlexError(`OpenAlex answered ${res.status} for ${path}: ${text.slice(0, 200)}`, {
          hint: statusHint(res.status, text, Boolean(key)), status: res.status,
        });
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new OpenAlexError(`OpenAlex sent non-JSON for ${path}`, {
          hint: "OpenAlex sent an unexpected answer. A proxy or captive portal may be in the way.",
        });
      }
      await this.cache.write(url, data);
      return data;
    }
    throw new OpenAlexError(`OpenAlex request for ${path} failed after retries`);
  }

  clearCache() {
    return this.cache.prune(true);
  }

  /** Best match for a typed name: ``{id, display_name}`` or null. */
  async findInstitution(name) {
    const data = await this.get("institutions", { search: name, per_page: 1, select: "id,display_name" });
    const top = (data.results || [])[0];
    return top ? { id: normalizeInstitutionId(top.id), display_name: top.display_name } : null;
  }
}

/** Run ``fn`` over ``items`` with at most ``limit`` at a time; results keep their order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Await every value of an object of promises: ``{a: p1, b: p2}`` -> ``{a: v1, b: v2}``. */
export async function allObject(jobs) {
  const keys = Object.keys(jobs);
  const values = await Promise.all(keys.map((k) => jobs[k]));
  return Object.fromEntries(keys.map((k, i) => [k, values[i]]));
}

let shared = null;
/** The page-wide client (one cache, one rate limiter). */
export function client() {
  if (!shared) {
    shared = new OpenAlexClient();
    // Once a day, drop expired cache entries so the cache does not grow forever.
    const s = storage();
    const last = Number(s?.getItem("uni-analytics:cache-pruned") || 0);
    if (Date.now() - last > DEFAULT_TTL_MS) {
      s?.setItem("uni-analytics:cache-pruned", String(Date.now()));
      setTimeout(() => shared.cache.prune().catch(() => {}), 3000);
    }
  }
  return shared;
}
