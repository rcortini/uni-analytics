"""Field-weighted citation impact (FWCI) for any OpenAlex works filter.

OpenAlex cannot average a number over a filter (``group_by=fwci`` is refused),
and paging through every work of a large university takes hundreds of calls.
This module gets a mean and median from about a dozen calls instead:

* **Bands, exact.** Counts of works below a few FWCI thresholds (``fwci:<0.5``
  and so on; OpenAlex's ``<`` is strict). Differences give the exact number of
  works in each band, which the page shows as the FWCI distribution.
* **The top works, exact.** FWCI has a very long tail (a handful of works reach
  FWCI 100+), and a random sample of 1,000 either misses or over-weights them,
  which makes a sampled mean jump around. So the ``TOP_N`` works with the
  highest FWCI are fetched in full (``sort=fwci:desc``, five pages) and enter
  the mean exactly.
* **A random sample of the rest.** OpenAlex's ``sample`` with a fixed ``seed``
  returns the same random works every time. It is drawn from the works below
  the top group, inside which the bands act as strata: the mean is the sample's
  mean in each band weighted by the band's exact size (post-stratification).

The 95% interval of the mean uses the stratified standard error with a
finite-population correction; only the sampled part contributes to it. The
median comes from the sample with a distribution-free 95% interval from order
statistics, taken inside the band that the exact counts say holds the median.
When a filter matches few enough works, everything is fetched and
the figures are exact.

Only works that have an FWCI are counted (``fwci:!null``); OpenAlex leaves it
out for a small number of works, mostly the newest.
"""

import math
from concurrent.futures import ThreadPoolExecutor

SAMPLE_SIZE = 1000
TOP_N = 1000
SEED = 20261211
PER_PAGE = 200
Z = 1.96

# Thresholds counted exactly. They split the sampled works into strata; the
# display bands below use the first five ("0" is exactly 0, the others are
# [low, high)). The extra tail thresholds cost one call each and tighten the
# mean's interval for large institutions.
THRESHOLDS = (0.5, 1, 2, 4, 8, 16, 32)
BAND_EDGES = (0.5, 1, 2, 4, 8)
BANDS = (
    {"id": "0", "name": "0 (not cited yet)"},
    {"id": "0-0.5", "name": "above 0, below 0.5"},
    {"id": "0.5-1", "name": "0.5 to 1"},
    {"id": "1-2", "name": "1 to 2"},
    {"id": "2-4", "name": "2 to 4"},
    {"id": "4-8", "name": "4 to 8"},
    {"id": "8+", "name": "8 and above"},
)


def _count(client, flt):
    data = client.get("works", filter=flt, per_page=1, select="id")
    return data.get("meta", {}).get("count") or 0


def _pages(client, flt, size, **params):
    """Fetch ``size`` works in pages of 200 (in parallel), keeping id and FWCI."""
    pages = math.ceil(size / PER_PAGE)

    def page(n):
        data = client.get("works", filter=flt, per_page=PER_PAGE, page=n, select="id,fwci", **params)
        return data.get("results", [])

    if not pages:
        return []
    with ThreadPoolExecutor(max_workers=min(pages, 5)) as pool:
        results = [w for rows in pool.map(page, range(1, pages + 1)) for w in rows]
    seen, values = set(), []
    for w in results:
        if w.get("id") in seen or w.get("fwci") is None:
            continue
        seen.add(w["id"])
        values.append(float(w["fwci"]))
    return values[:size]


def _mean_var(values):
    n = len(values)
    mean = sum(values) / n
    var = sum((v - mean) ** 2 for v in values) / (n - 1) if n > 1 else 0.0
    return mean, var


def _stratum(value, edges):
    if value == 0:
        return 0
    for i, e in enumerate(edges):
        if value < e:
            return i + 1
    return len(edges) + 1


def _quantile(ordered, q):
    pos = q * (len(ordered) - 1)
    lo, hi = math.floor(pos), math.ceil(pos)
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (pos - lo)


def estimate(population, top_values, n_top, cutoff, rest, rest_sample, edges, strata_counts):
    """Combine the exact top group with a stratified sample of the rest.

    ``population``: works with an FWCI. ``top_values``: FWCIs fetched from the
    top; ``n_top`` works have FWCI >= ``cutoff`` (more than fetched if there are
    ties at the cutoff). ``rest`` works lie below the cutoff, ``rest_sample``
    is a random sample of them. ``edges`` are the band thresholds below the
    cutoff and ``strata_counts`` the exact size of each stratum (zero, then one
    per edge interval).
    """
    out = {"mean": None, "mean_ci": None, "median": None, "median_ci": None,
           "method": None, "exact": False}
    if not population or (rest and not rest_sample):
        return out
    top_sum = sum(top_values) + max(0, n_top - len(top_values)) * (cutoff or 0)
    n = len(rest_sample)
    exact = n >= rest
    out["exact"] = exact

    rest_mean, rest_var_of_mean = 0.0, 0.0
    if rest and n:
        strata = [[] for _ in strata_counts]
        for v in rest_sample:
            strata[_stratum(v, edges)].append(v)
        weights = [c / rest for c in strata_counts]
        # Post-stratify only when each non-empty stratum has two or more sampled
        # works; otherwise its spread is unknown and the plain mean is safer.
        if sum(strata_counts) == rest and all(len(s) >= 2 or not w for s, w in zip(strata, weights)):
            for s, w in zip(strata, weights):
                if w:
                    m, v = _mean_var(s)
                    rest_mean += w * m
                    rest_var_of_mean += w * w * v / len(s)
            out["method"] = "top works in full + post-stratified sample"
        else:
            rest_mean, var = _mean_var(rest_sample)
            rest_var_of_mean = var / n
            out["method"] = "top works in full + random sample"
    elif not rest:
        out["method"] = "all works"
    if exact:
        out["method"] = "all works"
    fpc = 0.0 if exact else max(0.0, 1 - n / rest)

    mean = (top_sum + rest * rest_mean) / population
    se = rest / population * math.sqrt(rest_var_of_mean * fpc)
    out["mean"] = round(mean, 3)
    out["mean_ci"] = [round(max(0.0, mean - Z * se), 3), round(mean + Z * se, 3)]

    # Median: the rank population/2 almost always falls among the sampled rest.
    if exact or not rest:
        ties = [cutoff] * max(0, n_top - len(top_values))  # works tied at the cutoff, not fetched
        ordered = sorted(list(rest_sample) + list(top_values) + ties)
        if ordered:
            med = round(_quantile(ordered, 0.5), 3)
            out["median"], out["median_ci"] = med, [med, med]
        return out
    # The exact band counts say which stratum holds the median and at what rank,
    # so only the sampled works of that stratum are needed to place it.
    target = population / 2
    ordered, q = sorted(rest_sample), min(1.0, target / rest)
    if out["method"] and "post-stratified" in out["method"]:
        before = 0
        for i, count in enumerate(strata_counts):
            if before + count >= target:
                if i == 0:  # more than half the works have FWCI 0
                    out["median"], out["median_ci"] = 0.0, [0.0, 0.0]
                    return out
                ordered = sorted(v for v in rest_sample if _stratum(v, edges) == i)
                q = (target - before) / count
                break
            before += count
    m = len(ordered)
    out["median"] = round(_quantile(ordered, q), 3)
    half = Z * math.sqrt(m * q * (1 - q))
    lo = max(0, math.floor(m * q - half) - 1)
    hi = min(m - 1, math.ceil(m * q + half) - 1)
    out["median_ci"] = [round(ordered[lo], 3), round(ordered[hi], 3)]
    return out


def fwci_impact(client, flt, sample_size=SAMPLE_SIZE, top_n=TOP_N, seed=SEED):
    """FWCI summary for the works matching ``flt`` (an OpenAlex ``filter=`` string).

    About 15 calls for a large institution (9 counts, ``top_n / 200`` sorted
    pages, one more count, ``sample_size / 200`` sample pages), all cached.
    """
    base = f"{flt},fwci:!null"
    jobs = {"with_fwci": base, "zero": f"{base},fwci:0"}
    jobs.update({t: f"{base},fwci:<{t}" for t in THRESHOLDS})
    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        futures = {k: pool.submit(_count, client, f) for k, f in jobs.items()}
        counts = {k: f.result() for k, f in futures.items()}
    population = counts["with_fwci"]
    below = [counts["zero"]] + [counts[t] for t in BAND_EDGES] + [population]
    band_counts = [below[0]] + [max(0, below[i] - below[i - 1]) for i in range(1, len(below))]

    result = {
        "works_with_fwci": population,
        "seed": seed,
        "above_1_share": round(sum(band_counts[3:]) / population, 4) if population else None,
        "bands": [
            {"id": b["id"], "name": b["name"], "count": c,
             "share": round(c / population, 4) if population else None}
            for b, c in zip(BANDS, band_counts)
        ],
    }
    if not population:
        result.update(estimate(0, [], 0, None, 0, [], [], []))
        result.update(sample_size=0, top_works_in_full=0)
        return result

    top_values = _pages(client, base, min(top_n, population, 10_000), sort="fwci:desc")
    if population <= len(top_values):
        cutoff, rest, n_top = None, 0, len(top_values)
    else:
        cutoff = min(top_values)
        rest = _count(client, f"{base},fwci:<{cutoff}")
        n_top = population - rest

    edges = [t for t in THRESHOLDS if cutoff is None or t < cutoff]
    rest_sample, strata_counts = [], []
    if rest:
        cum = [counts["zero"]] + [counts[t] for t in edges] + [rest]
        strata_counts = [cum[0]] + [max(0, cum[i] - cum[i - 1]) for i in range(1, len(cum))]
        size = min(sample_size, rest, 10_000)
        if size >= rest:  # few enough to fetch them all
            rest_sample = _pages(client, f"{base},fwci:<{cutoff}", rest)
        else:
            rest_sample = _pages(client, f"{base},fwci:<{cutoff}", size, sample=size, seed=seed)

    result.update(estimate(population, top_values, n_top, cutoff, rest, rest_sample, edges, strata_counts))
    result.update(sample_size=len(rest_sample), top_works_in_full=n_top, top_cutoff=cutoff)
    return result
