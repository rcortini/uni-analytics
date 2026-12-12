"""Publication profile of one institution: headline metrics, breakdowns, filters.

Every number comes from the OpenAlex works API (https://docs.openalex.org),
mostly ``group_by`` requests on one shared filter. Filters arrive as query
parameters (see ``FILTERS``) and are validated before they are turned into an
OpenAlex ``filter=`` string, so a request can never inject arbitrary filters.

Choices worth knowing (open for discussion):

* Full counting: a work with authors from several institutions counts fully
  for each of them.
* Shares use all works matching the filters as the denominator. A few works
  have no citation percentile yet (mostly the newest ones), so the top-10% and
  top-1% shares are slightly conservative.
* OpenAlex cannot sum or average numbers (it cannot group by FWCI or sum
  citations). Impact is reported as shares (top 10% / top 1% by field-and-year
  normalised citation percentile, FWCI above 1) and as a mean and median FWCI
  estimated by ``impact.fwci_impact`` (exact band counts, the top works in full
  and a seeded random sample of the rest; see that module).
* The median citation count is read off the ``cited_by_count`` histogram,
  which OpenAlex returns for the 200 most common values only. It is exact
  unless half of the works have more citations than every value returned,
  in which case it is reported as missing.
* Topic filters use each work's primary topic, like the topic profiles page.
* All-time figures (h-index, i10-index, 2-year mean citedness, total
  citations) come from the institution entity and ignore the filters.
"""

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import impact
from openalex import normalize_institution_id
from topics import DEFAULT_TYPES

FIRST_YEAR = 2000

WORK_TYPES = (
    "article", "review", "book", "book-chapter", "preprint", "dissertation",
    "dataset", "letter", "editorial", "erratum", "report", "paratext",
    "reference-entry", "libguides", "peer-review", "standard", "other",
    "supplementary-materials", "retraction",
)
OA_STATUSES = ("diamond", "gold", "hybrid", "green", "bronze", "closed")
SOURCE_TYPES = ("journal", "repository", "conference", "ebook platform", "book series", "other")
IMPACT = {
    "fwci": "fwci:>1",
    "top10": "citation_normalized_percentile.is_in_top_10_percent:true",
    "top1": "citation_normalized_percentile.is_in_top_1_percent:true",
}

# Query parameter -> (OpenAlex filter key, value pattern, OpenAlex entity path
# used to look up display names, short-id prefix in OpenAlex keys).
# A value may start with "-" to exclude it. Values of one parameter are ORed;
# exclusions are ANDed.
FILTERS = {
    "domain": ("primary_topic.domain.id", r"\d{1,2}", "domains"),
    "field": ("primary_topic.field.id", r"\d{2}", "fields"),
    "subfield": ("primary_topic.subfield.id", r"\d{4}", "subfields"),
    "topic": ("primary_topic.id", r"T\d+", "topics"),
    "lang": ("language", r"[a-z]{2,3}", "languages"),
    "country": ("authorships.countries", r"[A-Z]{2}", "countries"),
    "partner": ("authorships.institutions.id", r"I\d+", "institutions"),
    "source": ("primary_location.source.id", r"S\d+", "sources"),
    "funder": ("funders.id", r"F\d+", "funders"),
    "sdg": ("sustainable_development_goals.id", r"\d{1,2}", "sdgs"),
    "keyword": ("keywords.id", r"[a-z0-9][a-z0-9-]{0,80}", "keywords"),
    "license": ("primary_location.license", r"[a-z0-9-]{2,40}", "licenses"),
}
LIST_PARAMS = {
    "types": ("type", WORK_TYPES),
    "oa": ("open_access.oa_status", OA_STATUSES),
    "source_type": ("primary_location.source.type", SOURCE_TYPES),
}
FLAGS = ("children", "intl", "industry", "lead", "noretracted")

TOP_N = 15


class FilterError(ValueError):
    """A query parameter that cannot be turned into an OpenAlex filter."""


def short_key(key):
    """``https://openalex.org/fields/17`` -> ``17``; ``.../I123`` -> ``I123``; ``.../types/article`` -> ``article``."""
    return str(key).rstrip("/").rsplit("/", 1)[-1].replace("%20", " ")


def _split(value):
    return [v.strip() for v in (value or "").split(",") if v.strip()]


def parse_filters(args, institution_id):
    """Validate query parameters (a dict of str -> str) into a normalised dict.

    Returns ``{"from", "to", "types", "oa", "source_type", "impact", flags...,
    and FILTERS keys: [{"id", "exclude"}]}``.
    """
    last_year = date.today().year - 1
    try:
        year_from = int(args.get("from") or FIRST_YEAR)
        year_to = int(args.get("to") or last_year)
    except ValueError:
        raise FilterError("Years must be whole numbers.")
    if not 1800 <= year_from <= year_to <= date.today().year:
        raise FilterError("Pick a year range with 'from' no later than 'to'.")

    parsed = {"from": year_from, "to": year_to}

    raw_types = args.get("types")
    if raw_types == "all":
        parsed["types"] = []
    elif raw_types:
        parsed["types"] = _checked_list(raw_types, WORK_TYPES, "work type")
    else:
        parsed["types"] = list(DEFAULT_TYPES)
    parsed["oa"] = _checked_list(args.get("oa"), OA_STATUSES, "open access status")
    parsed["source_type"] = _checked_list(args.get("source_type"), SOURCE_TYPES, "source type")

    impact = args.get("impact") or ""
    if impact and impact not in IMPACT:
        raise FilterError(f"Unknown impact filter: {impact}")
    parsed["impact"] = impact

    for flag in FLAGS:
        parsed[flag] = args.get(flag) in ("1", "true", "on")

    for name, (_, pattern, _) in FILTERS.items():
        values = []
        for raw in _split(args.get(name)):
            exclude = raw.startswith("-")
            value = raw[1:] if exclude else raw
            if name == "country":
                value = value.upper()
            if not re.fullmatch(pattern, value):
                raise FilterError(f"Not a valid {name} id: {raw}")
            if not any(v["id"] == value for v in values):
                values.append({"id": value, "exclude": exclude})
        parsed[name] = values
    parsed["institution"] = normalize_institution_id(institution_id)
    return parsed


def _checked_list(raw, allowed, label):
    values = _split(raw)
    for v in values:
        if v not in allowed:
            raise FilterError(f"Unknown {label}: {v}")
    return values


def filter_string(parsed, extra=()):
    """Build the OpenAlex ``filter=`` value from ``parse_filters`` output."""
    inst = parsed["institution"]
    key = "authorships.institutions.lineage" if parsed["children"] else "institutions.id"
    parts = [f"{key}:{inst}", f"publication_year:{parsed['from']}-{parsed['to']}"]
    for name, (oa_key, _allowed) in LIST_PARAMS.items():
        if parsed[name]:
            parts.append(f"{oa_key}:" + "|".join(parsed[name]))
    for name, (oa_key, _, _) in FILTERS.items():
        include = [v["id"] for v in parsed[name] if not v["exclude"]]
        exclude = [v["id"] for v in parsed[name] if v["exclude"]]
        if include:
            parts.append(f"{oa_key}:" + "|".join(include))
        parts.extend(f"{oa_key}:!{v}" for v in exclude)
    if parsed["impact"]:
        parts.append(IMPACT[parsed["impact"]])
    if parsed["intl"]:
        parts.append("countries_distinct_count:>1")
    if parsed["industry"]:
        parts.append("authorships.institutions.type:company")
    if parsed["lead"]:
        parts.append(f"corresponding_institution_ids:{inst}")
    if parsed["noretracted"]:
        parts.append("is_retracted:false")
    parts.extend(extra)
    return ",".join(parts)


def query_args(parsed):
    """The query-string form of ``parsed`` (for links and the page URL)."""
    out = {}
    if parsed["from"] != FIRST_YEAR:
        out["from"] = str(parsed["from"])
    if parsed["to"] != date.today().year - 1:
        out["to"] = str(parsed["to"])
    if not parsed["types"]:
        out["types"] = "all"
    elif list(parsed["types"]) != list(DEFAULT_TYPES):
        out["types"] = ",".join(parsed["types"])
    for name in ("oa", "source_type"):
        if parsed[name]:
            out[name] = ",".join(parsed[name])
    if parsed["impact"]:
        out["impact"] = parsed["impact"]
    for flag in FLAGS:
        if parsed[flag]:
            out[flag] = "1"
    for name in FILTERS:
        if parsed[name]:
            out[name] = ",".join(("-" if v["exclude"] else "") + v["id"] for v in parsed[name])
    return out


# -- fetching -------------------------------------------------------------------

def _groups(client, flt, group_by):
    data = client.get("works", filter=flt, group_by=group_by)
    return data.get("group_by", []), data.get("meta", {}).get("count") or 0


def _count(client, flt):
    data = client.get("works", filter=flt, per_page=1, select="id")
    return data.get("meta", {}).get("count") or 0


def _top(groups, n=TOP_N, skip=()):
    rows = []
    for g in groups:
        key = short_key(g["key"])
        if key in skip or key in ("unknown", "null"):
            continue
        rows.append({"id": key, "name": g.get("key_display_name") or key, "count": g["count"]})
        if len(rows) >= n:
            break
    return rows


def _median_from_histogram(groups, total, below=0):
    """Median of a ``cited_by_count`` histogram, or None if the values returned do not reach it.

    OpenAlex returns the 200 most common citation counts, not necessarily all
    small ones, so only the unbroken run from the smallest value returned is
    trusted. ``below`` is the number of works under that smallest value
    (0 when the run starts at 0 citations).
    """
    if not total:
        return None
    counts = {int(g["key"]): g["count"] for g in groups if str(g["key"]).isdigit()}
    if not counts:
        return None
    value = min(counts)
    running = below
    if running >= total / 2:
        return None  # the median lies below the values returned
    while value in counts:
        running += counts[value]
        if running >= total / 2:
            return value
        value += 1
    return None


def _share(part, total):
    return round(part / total, 4) if total else None


def topic_level(parsed):
    """Which topic level to break down by: one below the deepest active include filter."""
    for name, child in (("topic", None), ("subfield", "topic"), ("field", "subfield"), ("domain", "field")):
        if any(not v["exclude"] for v in parsed[name]):
            return child
    return "field"


TOPIC_GROUP = {
    "field": "primary_topic.field.id",
    "subfield": "primary_topic.subfield.id",
    "topic": "primary_topic.id",
}


def institution_profile(client, parsed, max_workers=6):
    inst = parsed["institution"]
    flt = filter_string(parsed)
    level = topic_level(parsed)

    jobs = {
        "entity": lambda: client.get(
            f"institutions/{inst}",
            select="id,display_name,country_code,type,works_count,cited_by_count,summary_stats,homepage_url",
        ),
        "years": lambda: _groups(client, flt, "publication_year"),
        "years_oa": lambda: _groups(client, flt + ",is_oa:true", "publication_year"),
        "years_top10": lambda: _groups(
            client, flt + ",citation_normalized_percentile.is_in_top_10_percent:true", "publication_year"),
        "top1": lambda: _groups(client, flt, "citation_normalized_percentile.is_in_top_1_percent"),
        "fwci": lambda: _count(client, flt + ",fwci:>1"),
        "citations": lambda: _groups(client, flt, "cited_by_count"),
        "ncountries": lambda: _groups(client, flt, "countries_distinct_count"),
        "partner_types": lambda: _groups(client, flt, "authorships.institutions.type"),
        "corresponding": lambda: _count(client, flt + f",corresponding_institution_ids:{inst}"),
        "types": lambda: _groups(client, flt, "type"),
        "oa": lambda: _groups(client, flt, "open_access.oa_status"),
        "topics": (lambda: _groups(client, flt, TOPIC_GROUP[level])) if level else (lambda: ([], 0)),
        "sdgs": lambda: _groups(client, flt, "sustainable_development_goals.id"),
        "languages": lambda: _groups(client, flt, "language"),
        "countries": lambda: _groups(client, flt, "authorships.countries"),
        "partners": lambda: _groups(client, flt, "authorships.institutions.id"),
        "sources": lambda: _groups(client, flt, "primary_location.source.id"),
        "source_types": lambda: _groups(client, flt, "primary_location.source.type"),
        "funders": lambda: _groups(client, flt, "funders.id"),
        "keywords": lambda: _groups(client, flt, "keywords.id"),
        "licenses": lambda: _groups(client, flt, "primary_location.license"),
        "impact": lambda: impact.fwci_impact(client, flt),
        "top_works": lambda: client.get(
            "works", filter=flt, sort="cited_by_count:desc", per_page=10,
            select="id,doi,display_name,publication_year,cited_by_count,fwci,type,primary_location",
        ),
    }
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        futures = {name: pool.submit(job) for name, job in jobs.items()}
        r = {name: f.result() for name, f in futures.items()}

    entity = r["entity"]
    year_groups, total = r["years"]
    years = list(range(parsed["from"], parsed["to"] + 1))
    by_year = {int(g["key"]): g["count"] for g in year_groups}
    oa_by_year = {int(g["key"]): g["count"] for g in r["years_oa"][0]}
    top10_by_year = {int(g["key"]): g["count"] for g in r["years_top10"][0]}
    counts = [by_year.get(y, 0) for y in years]

    def bool_count(groups, value="true"):
        return next((g["count"] for g in groups if str(g["key"]).lower() == value), 0)

    cite_groups = r["citations"][0]
    keys = [int(g["key"]) for g in cite_groups if str(g["key"]).isdigit()]
    # Filters such as "top 10% cited" leave no uncited works, so the histogram
    # starts above 0: count the works below its smallest value.
    below = _count(client, flt + f",cited_by_count:<{min(keys)}") if keys and min(keys) > 0 else 0
    median = _median_from_histogram(cite_groups, total, below)
    uncited = next((g["count"] for g in cite_groups if str(g["key"]) == "0"), 0)
    single_country = next((g["count"] for g in r["ncountries"][0] if str(g["key"]) == "1"), 0)
    partner_types = {short_key(g["key"]): g["count"] for g in r["partner_types"][0]}
    stats = entity.get("summary_stats") or {}
    home_country = entity.get("country_code")

    metrics = {
        "works": total,
        "oa_share": _share(sum(oa_by_year.values()), total),
        "top10_share": _share(sum(top10_by_year.values()), total),
        "top1_share": _share(bool_count(r["top1"][0]), total),
        "fwci_above_1_share": _share(r["fwci"], total),
        "cited_share": _share(total - uncited, total) if cite_groups else None,
        "median_citations": median,
        "international_share": _share(total - single_country, total) if r["ncountries"][0] else None,
        "industry_share": _share(partner_types.get("company", 0), total),
        "corresponding_share": _share(r["corresponding"], total),
    }
    collaboration = [
        {"id": t, "name": label, "count": partner_types.get(t, 0), "share": _share(partner_types.get(t, 0), total)}
        for t, label in (("company", "Company"), ("government", "Government"), ("healthcare", "Healthcare"),
                         ("nonprofit", "Nonprofit"), ("facility", "Research facility"), ("funder", "Funder"),
                         ("archive", "Archive"), ("other", "Other"))
        if partner_types.get(t)
    ]

    top_works = []
    for w in r["top_works"].get("results", []):
        source = ((w.get("primary_location") or {}).get("source") or {})
        top_works.append({
            "id": short_key(w["id"]),
            "title": w.get("display_name") or "(untitled)",
            "year": w.get("publication_year"),
            "cited_by_count": w.get("cited_by_count"),
            "fwci": w.get("fwci"),
            "type": w.get("type"),
            "doi": w.get("doi"),
            "source": source.get("display_name"),
        })

    return {
        "institution": {
            "id": inst,
            "name": entity.get("display_name"),
            "country_code": home_country,
            "type": entity.get("type"),
            "homepage_url": entity.get("homepage_url"),
            "all_time": {
                "works_count": entity.get("works_count"),
                "cited_by_count": entity.get("cited_by_count"),
                "h_index": stats.get("h_index"),
                "i10_index": stats.get("i10_index"),
                "two_year_mean_citedness": stats.get("2yr_mean_citedness"),
            },
        },
        "filters": query_args(parsed),
        "openalex_filter": flt,
        "metrics": metrics,
        "impact": r["impact"],
        "per_year": {
            "years": years,
            "works": counts,
            "oa_share": [_share(oa_by_year.get(y, 0), c) for y, c in zip(years, counts)],
            "top10_share": [_share(top10_by_year.get(y, 0), c) for y, c in zip(years, counts)],
        },
        "breakdowns": {
            "types": _top(r["types"][0], n=30),
            "oa": _top(r["oa"][0], n=10),
            "topics": {"level": level, "rows": _top(r["topics"][0], n=30)},
            "sdgs": _top(r["sdgs"][0], n=17),
            "languages": _top(r["languages"][0], n=10),
            "countries": _top(r["countries"][0], skip={home_country} if home_country else ()),
            "partners": _top(r["partners"][0], skip={inst}),
            "sources": _top(r["sources"][0]),
            "source_types": _top(r["source_types"][0], n=10),
            "funders": _top(r["funders"][0]),
            "keywords": _top(r["keywords"][0]),
            "licenses": _top(r["licenses"][0], n=10),
            "collaboration": collaboration,
        },
        "top_works": top_works,
    }


def filter_labels(client, parsed, known=None):
    """Display names for the id filters in ``parsed``, as ``{param: {id: name}}``.

    ``known`` may hold names already seen in breakdowns to save requests.
    """
    known = known or {}
    labels = {}
    for name, (_, _, entity) in FILTERS.items():
        for v in parsed[name]:
            vid = v["id"]
            label = known.get(name, {}).get(vid)
            if label is None:
                try:
                    label = client.get(f"{entity}/{vid}", select="display_name").get("display_name")
                except Exception:  # a missing name is not worth failing the page for
                    label = None
            labels.setdefault(name, {})[vid] = label or vid
    return labels
