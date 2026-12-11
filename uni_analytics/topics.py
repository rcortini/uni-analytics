"""Topic profiles per institution and specialization benchmarking.

A *topic profile* is the distribution of an institution's works over the
OpenAlex topic hierarchy (domain > field > subfield > topic), using each
work's ``primary_topic``.

For a set of institutions we report, per category ``c``:

* ``count``          works of the institution whose primary topic falls in ``c``
* ``share``          count / total classified works of the institution
* ``baseline_share`` the same share for a reference population (all of
  OpenAlex by default, or the pooled peer group)
* ``specialization`` share / baseline_share. This is the Activity Index
  (a.k.a. revealed comparative advantage): 1 = average, >1 = specialised.
* ``rsi``            (specialization - 1) / (specialization + 1), a symmetric
  version in [-1, 1] that is easier to put on a diverging colour scale.

Methodological choices (first version, open for discussion):

* Full counting: a work with authors from several institutions counts once
  for each of them.
* Works with no primary topic are left out of the denominator.
* Only the primary topic is used, not the secondary topics.
* By default only scholarly output types are counted (``DEFAULT_TYPES``).
  Without this, bulk deposits swamp the profile: e.g. ~435k ENCODE
  *datasets* attributed to the University of Michigan make 70% of its
  2015-2024 "works" look like genomics.
* ``institutions.id`` matches the institution exactly; pass
  ``include_children=True`` to also count child institutions (lineage).
"""
from __future__ import annotations

from typing import Iterable, Sequence

import pandas as pd

from .openalex import NeedsApiKey, OpenAlexClient, short_id

LEVELS = {
    "domain": "primary_topic.domain.id",
    "field": "primary_topic.field.id",
    "subfield": "primary_topic.subfield.id",
    "topic": "primary_topic.id",
}

BASELINES = ("world", "group")

# Scholarly output; excludes datasets, paratext, preprints, etc.
# Parent level used to split a group_by into chunks of <= 200 groups when
# there is no API key (OpenAlex refuses to page group_by without one).
PARENT = {"subfield": "field", "topic": "subfield"}

DEFAULT_TYPES = ("article", "review", "book", "book-chapter")


def _filters(institution_id: str | None, year_from: int | None,
             year_to: int | None, work_types: Sequence[str] | None,
             include_children: bool = False) -> list[str]:
    filters = []
    if institution_id:
        key = "authorships.institutions.lineage" if include_children else "institutions.id"
        filters.append(f"{key}:{short_id(institution_id)}")
    if year_from and year_to:
        filters.append(f"publication_year:{int(year_from)}-{int(year_to)}")
    elif year_from:
        filters.append(f"publication_year:>{int(year_from) - 1}")
    elif year_to:
        filters.append(f"publication_year:<{int(year_to) + 1}")
    if work_types:
        filters.append("type:" + "|".join(work_types))
    return filters


def _groups_to_frame(groups: list[dict]) -> pd.DataFrame:
    rows = [
        {"category_id": short_id(g["key"]),
         "category": g.get("key_display_name") or g["key"],
         "count": int(g["count"])}
        for g in groups
        if g.get("key") and str(g["key"]).lower() != "unknown"
    ]
    df = pd.DataFrame(rows, columns=["category_id", "category", "count"])
    total = df["count"].sum()
    df["share"] = df["count"] / total if total else 0.0
    return df.sort_values("count", ascending=False, ignore_index=True)


def topic_profile(institution_id: str | None, level: str = "field", *,
                  year_from: int | None = None, year_to: int | None = None,
                  work_types: Sequence[str] | None = DEFAULT_TYPES,
                  include_children: bool = False,
                  client: OpenAlexClient | None = None) -> pd.DataFrame:
    """Profile of one institution (or of all of OpenAlex if ``institution_id`` is None).

    Returns columns ``category_id, category, count, share`` sorted by count.
    """
    if level not in LEVELS:
        raise ValueError(f"level must be one of {sorted(LEVELS)}")
    client = client or OpenAlexClient()
    filters = _filters(institution_id, year_from, year_to, work_types,
                       include_children=include_children)
    return _groups_to_frame(_group_all(client, filters, level))


def _group_all(client, filters: list[str], level: str) -> list[dict]:
    try:
        return client.group_works(filters, LEVELS[level])
    except NeedsApiKey:
        if level not in PARENT:
            raise
    # No key: split by the parent level (subfield by field: ~27 requests;
    # topic by subfield: ~250+ requests, slow but works).
    parent = PARENT[level]
    groups: list[dict] = []
    for p in _group_all(client, filters, parent):
        if not p.get("key") or str(p["key"]).lower() == "unknown":
            continue
        groups.extend(client.group_works(
            filters + [f"{LEVELS[parent]}:{short_id(p['key'])}"], LEVELS[level]))
    return groups


def compare_institutions(institution_ids: Iterable[str], level: str = "field", *,
                         baseline: str = "world",
                         year_from: int | None = None, year_to: int | None = None,
                         work_types: Sequence[str] | None = DEFAULT_TYPES,
                         include_children: bool = False,
                         names: dict[str, str] | None = None,
                         client: OpenAlexClient | None = None) -> pd.DataFrame:
    """Long table with one row per (institution, category).

    Columns: ``institution_id, institution, category_id, category, count,
    share, baseline_share, specialization, rsi``. Every institution gets a
    row for every category seen in the baseline, with zeros where it has
    no works, so tables pivot cleanly.
    """
    if baseline not in BASELINES:
        raise ValueError(f"baseline must be one of {BASELINES}")
    client = client or OpenAlexClient()
    names = {short_id(k): v for k, v in (names or {}).items()}
    ids = list(dict.fromkeys(short_id(i) for i in institution_ids))
    if not ids:
        raise ValueError("Need at least one institution")

    kw = dict(level=level, year_from=year_from, year_to=year_to,
              work_types=work_types, client=client)
    profiles = {i: topic_profile(i, include_children=include_children, **kw) for i in ids}

    if baseline == "world":
        base = topic_profile(None, **kw)
    else:
        pooled = pd.concat(profiles.values())
        base = (pooled.groupby(["category_id", "category"], as_index=False)["count"].sum())
        base["share"] = base["count"] / base["count"].sum()
    base = base[["category_id", "category", "share"]].rename(columns={"share": "baseline_share"})

    frames = []
    for inst_id, prof in profiles.items():
        merged = base.merge(prof[["category_id", "count", "share"]], on="category_id", how="outer")
        # categories an institution has but the baseline lacks (should not happen with world)
        merged["category"] = merged["category"].fillna(
            merged["category_id"].map(prof.set_index("category_id")["category"]))
        merged[["count", "share", "baseline_share"]] = merged[["count", "share", "baseline_share"]].fillna(0)
        merged.insert(0, "institution", names.get(inst_id, inst_id))
        merged.insert(0, "institution_id", inst_id)
        frames.append(merged)

    out = pd.concat(frames, ignore_index=True)
    out["count"] = out["count"].astype(int)
    bs = out["baseline_share"].where(out["baseline_share"] > 0)
    out["specialization"] = out["share"] / bs
    out["rsi"] = (out["specialization"] - 1) / (out["specialization"] + 1)
    return out.sort_values(["institution_id", "count"], ascending=[True, False], ignore_index=True)


def pivot(comparison: pd.DataFrame, value: str = "share", top: int | None = None) -> pd.DataFrame:
    """Categories x institutions table of ``value``.

    ``top`` keeps the categories with the most works across the compared
    institutions (useful at subfield/topic level).
    """
    table = comparison.pivot_table(index="category", columns="institution",
                                   values=value, aggfunc="first")
    order = comparison.groupby("category")["count"].sum().sort_values(ascending=False)
    return table.loc[order.index[:top] if top else order.index]
