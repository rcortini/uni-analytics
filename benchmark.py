"""Side-by-side institution benchmarking built on OpenAlex.

All numbers come from the public OpenAlex API (https://docs.openalex.org).
Per institution we make four requests:
  * the institution entity (names, totals, h-index, citations received per year)
  * works grouped by publication_year            -> publications per year
  * open-access works grouped by publication_year -> OA share per year
  * works grouped by open_access.oa_status       -> OA type breakdown
  * counts of top 10% / top 1% cited works        -> normalised impact shares
  * ``impact.fwci_impact`` (about 15 cached calls) -> mean and median FWCI with
    95% intervals and the FWCI distribution
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import impact
from topics import DEFAULT_TYPES

MAX_INSTITUTIONS = 6

# DEFAULT_TYPES (shared with topics.py): count scholarly output only. Without
# it, bulk deposits distort counts (e.g. ~435k ENCODE datasets attributed to
# U. Michigan).


def _group_counts(client, filter_str, group_by):
    data = client.get("works", filter=filter_str, group_by=group_by)
    return {g["key"]: g["count"] for g in data.get("group_by", [])}


def _count(client, filter_str):
    data = client.get("works", filter=filter_str, per_page=1, select="id")
    return data.get("meta", {}).get("count") or 0


def institution_stats(client, inst_id, year_from, year_to, work_types=DEFAULT_TYPES):
    years = f"publication_year:{year_from}-{year_to}"
    base = f"institutions.id:{inst_id},{years}"
    if work_types:
        base += ",type:" + "|".join(work_types)

    entity = client.get(
        f"institutions/{inst_id}",
        select="id,display_name,country_code,type,works_count,cited_by_count,"
               "counts_by_year,summary_stats",
    )
    pubs = _group_counts(client, base, "publication_year")
    oa = _group_counts(client, f"{base},is_oa:true", "publication_year")
    oa_status = _group_counts(client, base, "open_access.oa_status")
    top10 = _count(client, f"{base},citation_normalized_percentile.is_in_top_10_percent:true")
    top1 = _count(client, f"{base},citation_normalized_percentile.is_in_top_1_percent:true")
    fwci = impact.fwci_impact(client, base)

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
        "impact": fwci,
        "totals": {
            "publications_in_range": total_pubs,
            "oa_share_in_range": round(total_oa / total_pubs, 4) if total_pubs else None,
            "top10_share": round(top10 / total_pubs, 4) if total_pubs else None,
            "top1_share": round(top1 / total_pubs, 4) if total_pubs else None,
            "fwci_mean": fwci["mean"],
            "fwci_mean_ci": fwci["mean_ci"],
            "fwci_median": fwci["median"],
            "fwci_median_ci": fwci["median_ci"],
            "fwci_above_1_share": fwci["above_1_share"],
            "works_count_all_time": entity.get("works_count"),
            "cited_by_count_all_time": entity.get("cited_by_count"),
            "h_index": summary.get("h_index"),
            "i10_index": summary.get("i10_index"),
            "two_year_mean_citedness": summary.get("2yr_mean_citedness"),
        },
    }


def compare(client, ids, year_from=None, year_to=None, work_types=DEFAULT_TYPES):
    """``client`` is an ``openalex.OpenAlexClient`` (anything with ``get(path, **params)``)."""
    # Default to the last complete year: the current year is always partial.
    year_to = year_to or date.today().year - 1
    year_from = year_from or 2000
    if year_from > year_to:
        year_from, year_to = year_to, year_from
    with ThreadPoolExecutor(max_workers=MAX_INSTITUTIONS) as pool:
        results = list(pool.map(lambda i: institution_stats(client, i, year_from, year_to, work_types), ids))
    return {
        "year_from": year_from,
        "year_to": year_to,
        "work_types": list(work_types) if work_types else None,
        "institutions": results,
    }
