"""Side-by-side institution benchmarking built on OpenAlex.

All numbers come from the public OpenAlex API (https://docs.openalex.org).
Per institution we make four requests:
  * the institution entity (names, totals, h-index, citations received per year)
  * works grouped by publication_year            -> publications per year
  * open-access works grouped by publication_year -> OA share per year
  * works grouped by open_access.oa_status       -> OA type breakdown
"""
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import requests

OPENALEX = "https://api.openalex.org"
MAX_INSTITUTIONS = 6
_ID_RE = re.compile(r"^I\d+$")

# OpenAlex now meters keyless traffic against a small budget shared per IP.
# Set OPENALEX_API_KEY to use your own (free) key.
API_KEY = os.environ.get("OPENALEX_API_KEY")

_session = requests.Session()


def normalize_id(raw):
    """Accept 'I123' or 'https://openalex.org/I123'; return 'I123' or None."""
    if not raw:
        return None
    short = raw.strip().rstrip("/").split("/")[-1].upper()
    return short if _ID_RE.match(short) else None


def _get(path, **params):
    if API_KEY:
        params["api_key"] = API_KEY
    resp = _session.get(f"{OPENALEX}{path}", params=params, timeout=30)
    resp.raise_for_status()
    return resp.json()


def _group_counts(filter_str, group_by):
    data = _get("/works", filter=filter_str, group_by=group_by)
    return {g["key"]: g["count"] for g in data.get("group_by", [])}


def institution_stats(inst_id, year_from, year_to):
    years = f"publication_year:{year_from}-{year_to}"
    base = f"institutions.id:{inst_id},{years}"

    entity = _get(
        f"/institutions/{inst_id}",
        select="id,display_name,country_code,type,works_count,cited_by_count,"
               "counts_by_year,summary_stats",
    )
    pubs = _group_counts(base, "publication_year")
    oa = _group_counts(f"{base},is_oa:true", "publication_year")
    oa_status = _group_counts(base, "open_access.oa_status")

    year_list = list(range(year_from, year_to + 1))
    pubs_series = [pubs.get(str(y), 0) for y in year_list]
    oa_series = [oa.get(str(y), 0) for y in year_list]
    oa_share = [round(o / p, 4) if p else None for o, p in zip(oa_series, pubs_series)]

    # counts_by_year.cited_by_count = citations *received* in that calendar year
    # (to any of the institution's works). OpenAlex only reports roughly the
    # last ~15 years and returns 0 for older years, so treat 0s before the
    # first non-zero year as "no data".
    cites_by_year = {c["year"]: c.get("cited_by_count", 0)
                     for c in entity.get("counts_by_year", [])}
    nonzero = [y for y, v in cites_by_year.items() if v]
    first_cite_year = min(nonzero) if nonzero else None
    cites_series = [
        cites_by_year.get(y) if first_cite_year and y >= first_cite_year else None
        for y in year_list
    ]

    total_pubs = sum(pubs_series)
    total_oa = sum(oa_series)
    summary = entity.get("summary_stats") or {}
    return {
        "id": inst_id,
        "name": entity.get("display_name"),
        "country": entity.get("country_code"),
        "type": entity.get("type"),
        "years": year_list,
        "publications": pubs_series,
        "oa_publications": oa_series,
        "oa_share": oa_share,
        "citations_received": cites_series,
        "oa_status": oa_status,
        "totals": {
            "publications_in_range": total_pubs,
            "oa_share_in_range": round(total_oa / total_pubs, 4) if total_pubs else None,
            "works_count_all_time": entity.get("works_count"),
            "cited_by_count_all_time": entity.get("cited_by_count"),
            "h_index": summary.get("h_index"),
            "i10_index": summary.get("i10_index"),
            "two_year_mean_citedness": summary.get("2yr_mean_citedness"),
        },
    }


def compare(ids, year_from=None, year_to=None):
    # Default to the last complete year: the current year is always partial.
    year_to = year_to or date.today().year - 1
    year_from = year_from or 2000
    if year_from > year_to:
        year_from, year_to = year_to, year_from
    with ThreadPoolExecutor(max_workers=MAX_INSTITUTIONS) as pool:
        results = list(pool.map(lambda i: institution_stats(i, year_from, year_to), ids))
    return {"year_from": year_from, "year_to": year_to, "institutions": results}
