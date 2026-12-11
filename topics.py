"""Topic profiles per institution and specialization benchmarking.

A *topic profile* is how an institution's works spread over the OpenAlex
topic hierarchy (domain > field > subfield > topic), using each work's
``primary_topic``.

For each institution and category ``c`` we report:

* ``count``           works of the institution whose primary topic is in ``c``
* ``share``           count / the institution's classified works
* ``baseline_share``  the same share for a reference population: all of
                      OpenAlex (``world``) or the pooled selected institutions
                      (``group``)
* ``specialization``  share / baseline_share, the Activity Index (also called
                      revealed comparative advantage). 1 is average, above 1
                      means the institution is specialised in ``c``.
* ``rsi``             (specialization - 1) / (specialization + 1), the same
                      thing on a symmetric -1..1 scale for colouring.

Choices in this first version (open for discussion):

* Full counting: a work with authors from several institutions counts once
  for each of them.
* Works without a primary topic are left out of the denominators.
* Only the primary topic counts, not secondary topics.
* Only scholarly output types are counted by default (``DEFAULT_TYPES``).
  Without this, bulk deposits swamp the profile: about 435k ENCODE
  *datasets* attributed to the University of Michigan make 70% of its
  2015-2024 "works" look like genomics.
* ``institutions.id`` matches the institution exactly; ``include_children``
  switches to ``authorships.institutions.lineage`` to add child institutions.
"""

import argparse
import csv
import sys

from openalex import OpenAlexClient, normalize_institution_id

LEVELS = {
    "domain": "primary_topic.domain.id",
    "field": "primary_topic.field.id",
    "subfield": "primary_topic.subfield.id",
    "topic": "primary_topic.id",
}
BASELINES = ("world", "group")

# Without an API key OpenAlex returns only the first 200 groups. Levels with
# more groups than that are fetched in chunks, one per parent category.
PARENT = {"subfield": "field", "topic": "subfield"}

# Scholarly output; leaves out datasets, paratext, preprints, etc.
DEFAULT_TYPES = ("article", "review", "book", "book-chapter")

GROUPS_PER_PAGE = 200


class NeedsApiKey(RuntimeError):
    """More than 200 groups and no API key: OpenAlex only pages with a key."""


def category_id(key):
    """``https://openalex.org/fields/17`` -> ``17``; ``https://openalex.org/T10001`` -> ``T10001``."""
    return str(key).rstrip("/").rsplit("/", 1)[-1]


def build_filters(institution_id=None, year_from=None, year_to=None,
                  work_types=DEFAULT_TYPES, include_children=False):
    filters = []
    if institution_id:
        short = normalize_institution_id(institution_id)
        if short is None:
            raise ValueError(f"Not an OpenAlex institution id: {institution_id!r}")
        key = "authorships.institutions.lineage" if include_children else "institutions.id"
        filters.append(f"{key}:{short}")
    if year_from and year_to:
        filters.append(f"publication_year:{int(year_from)}-{int(year_to)}")
    elif year_from:
        filters.append(f"publication_year:>{int(year_from) - 1}")
    elif year_to:
        filters.append(f"publication_year:<{int(year_to) + 1}")
    if work_types:
        filters.append("type:" + "|".join(work_types))
    return filters


def group_works(client, filters, group_by):
    """Every group of ``/works?filter=...&group_by=...``, paging with a cursor.

    Raises NeedsApiKey when there are more than 200 groups and no API key.
    """
    groups, cursor = [], "*"
    while cursor:
        data = client.get("works", filter=",".join(filters) or None, group_by=group_by,
                          per_page=GROUPS_PER_PAGE, cursor=cursor)
        page = data.get("group_by") or []
        groups.extend(page)
        cursor = (data.get("meta") or {}).get("next_cursor")
        if not page:
            break
        if cursor and not client.api_key:
            raise NeedsApiKey(f"More than {GROUPS_PER_PAGE} groups for {group_by}")
    return groups


def _known(groups):
    return [g for g in groups if g.get("key") and str(g["key"]).lower() != "unknown"]


def _group_level(client, filters, level):
    try:
        return _known(group_works(client, filters, LEVELS[level]))
    except NeedsApiKey:
        if level not in PARENT:
            raise
    # No key: one request per parent category (about 27 for subfields, 250
    # for topics, which is slow; an API key makes it a handful of pages).
    parent = PARENT[level]
    groups = []
    for p in _group_level(client, filters, parent):
        chunk = filters + [f"{LEVELS[parent]}:{category_id(p['key'])}"]
        groups.extend(_known(group_works(client, chunk, LEVELS[level])))
    return groups


def topic_profile(client, institution_id=None, level="field", **filter_args):
    """``{category_id: (name, count)}`` for one institution, or all of OpenAlex if None."""
    if level not in LEVELS:
        raise ValueError(f"level must be one of {', '.join(LEVELS)}")
    filters = build_filters(institution_id, **filter_args)
    profile = {}
    for g in _group_level(client, filters, level):
        cid = category_id(g["key"])
        name = g.get("key_display_name") or cid
        profile[cid] = (name, profile.get(cid, (name, 0))[1] + int(g["count"]))
    return profile


def institution_names(client, ids):
    """Map short institution ids to display names (best effort)."""
    data = client.get("institutions", filter="openalex_id:" + "|".join(ids),
                      per_page=50, select="id,display_name")
    return {normalize_institution_id(r["id"]): r["display_name"]
            for r in data.get("results") or []}


def _shares(counts):
    total = sum(counts.values())
    return {k: (v / total if total else 0.0) for k, v in counts.items()}


def compare_institutions(client, institution_ids, level="field", baseline="world",
                         year_from=None, year_to=None, work_types=DEFAULT_TYPES,
                         include_children=False, names=None):
    """Compare topic profiles. Returns a JSON-ready dict::

        {"level", "baseline", "filters",
         "categories": [{"id", "name", "baseline_share"}],   # most works first
         "institutions": [{"id", "name", "total",
                           "counts", "shares", "specialization", "rsi"}]}

    The lists inside each institution are aligned with ``categories``.
    ``specialization`` and ``rsi`` are None where the baseline share is 0.
    """
    if baseline not in BASELINES:
        raise ValueError(f"baseline must be one of {', '.join(BASELINES)}")
    ids = []
    for raw in institution_ids:
        short = normalize_institution_id(raw)
        if short is None:
            raise ValueError(f"Not an OpenAlex institution id: {raw!r}")
        if short not in ids:
            ids.append(short)
    if not ids:
        raise ValueError("Pick at least one institution.")
    names = {normalize_institution_id(k): v for k, v in (names or {}).items() if v}

    filter_args = dict(year_from=year_from, year_to=year_to, work_types=work_types)
    profiles = {i: topic_profile(client, i, level, include_children=include_children,
                                 **filter_args) for i in ids}

    labels = {}
    for prof in profiles.values():
        labels.update({cid: name for cid, (name, _) in prof.items()})
    if baseline == "world":
        world = topic_profile(client, None, level, **filter_args)
        labels.update({cid: name for cid, (name, _) in world.items()})
        base_counts = {cid: n for cid, (_, n) in world.items()}
    else:
        base_counts = {}
        for prof in profiles.values():
            for cid, (_, n) in prof.items():
                base_counts[cid] = base_counts.get(cid, 0) + n
    base_shares = _shares(base_counts)

    # Order: most works across the selected institutions, then baseline size.
    selected_total = {cid: sum(p.get(cid, ("", 0))[1] for p in profiles.values()) for cid in labels}
    order = sorted(labels, key=lambda c: (-selected_total[c], -base_counts.get(c, 0), labels[c]))

    institutions = []
    for inst_id, prof in profiles.items():
        counts = {cid: n for cid, (_, n) in prof.items()}
        shares = _shares(counts)
        row = {"id": inst_id, "name": names.get(inst_id, inst_id), "total": sum(counts.values()),
               "counts": [], "shares": [], "specialization": [], "rsi": []}
        for cid in order:
            share, base = shares.get(cid, 0.0), base_shares.get(cid, 0.0)
            spec = share / base if base else None
            row["counts"].append(counts.get(cid, 0))
            row["shares"].append(share)
            row["specialization"].append(spec)
            row["rsi"].append((spec - 1) / (spec + 1) if spec is not None else None)
        institutions.append(row)

    return {
        "level": level,
        "baseline": baseline,
        "filters": {"year_from": year_from, "year_to": year_to,
                    "work_types": list(work_types) if work_types else None,
                    "include_children": include_children},
        "categories": [{"id": c, "name": labels[c], "baseline_share": base_shares.get(c, 0.0)}
                       for c in order],
        "institutions": institutions,
    }


def long_rows(result):
    """Flatten a comparison into one dict per (institution, category), e.g. for CSV."""
    for inst in result["institutions"]:
        for i, cat in enumerate(result["categories"]):
            yield {"institution_id": inst["id"], "institution": inst["name"],
                   "category_id": cat["id"], "category": cat["name"],
                   "count": inst["counts"][i], "share": inst["shares"][i],
                   "baseline_share": cat["baseline_share"],
                   "specialization": inst["specialization"][i], "rsi": inst["rsi"][i]}


def main(argv=None):
    """Command line: ``python topics.py I27837315 I63966007 --level field --from 2015 --to 2024``"""
    p = argparse.ArgumentParser(description="Compare topic profiles of institutions (OpenAlex).")
    p.add_argument("institutions", nargs="+", help="OpenAlex institution ids (I...) or URLs")
    p.add_argument("--level", choices=list(LEVELS), default="field")
    p.add_argument("--baseline", choices=BASELINES, default="world")
    p.add_argument("--from", dest="year_from", type=int)
    p.add_argument("--to", dest="year_to", type=int)
    p.add_argument("--types", default=",".join(DEFAULT_TYPES),
                   help="comma separated OpenAlex work types, or 'all' (default: %(default)s)")
    p.add_argument("--include-children", action="store_true",
                   help="also count works of child institutions")
    p.add_argument("--value", default="specialization",
                   choices=["counts", "shares", "specialization", "rsi"])
    p.add_argument("--top", type=int, default=30, help="rows to print (0 = all)")
    p.add_argument("--csv", help="write every (institution, category) row to this CSV file")
    a = p.parse_args(argv)

    client = OpenAlexClient()
    ids = [normalize_institution_id(i) or i for i in a.institutions]
    try:
        names = institution_names(client, ids)
    except Exception:  # names are cosmetic
        names = {}
    result = compare_institutions(
        client, ids, a.level, a.baseline, a.year_from, a.year_to,
        None if a.types == "all" else a.types.split(","), a.include_children, names)

    if a.csv:
        rows = list(long_rows(result))
        with open(a.csv, "w", newline="", encoding="utf-8") as fh:
            writer = csv.DictWriter(fh, fieldnames=list(rows[0]) if rows else [])
            writer.writeheader()
            writer.writerows(rows)

    cats = result["categories"][: a.top or None]
    width = max([len(c["name"]) for c in cats] + [8])
    heads = [i["name"][:22] for i in result["institutions"]]
    print(" " * width + "".join(f"  {h:>22}" for h in heads))
    for idx, cat in enumerate(cats):
        cells = []
        for inst in result["institutions"]:
            v = inst[a.value][idx]
            cells.append(f"  {'-' if v is None else (f'{v:.3f}' if isinstance(v, float) else v):>22}")
        print(f"{cat['name']:<{width}}" + "".join(cells))
    return 0


if __name__ == "__main__":
    sys.exit(main())
