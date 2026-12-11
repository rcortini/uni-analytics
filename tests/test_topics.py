import math

import pandas as pd
import pytest

from uni_analytics.openalex import short_id
from uni_analytics.topics import _filters, compare_institutions, pivot, topic_profile

F = "https://openalex.org/fields/"

WORLD = [
    {"key": F + "17", "key_display_name": "Computer Science", "count": 500},
    {"key": F + "27", "key_display_name": "Medicine", "count": 400},
    {"key": F + "31", "key_display_name": "Physics and Astronomy", "count": 100},
    {"key": "unknown", "key_display_name": "unknown", "count": 999},
]
INST = {
    "I1": [
        {"key": F + "17", "key_display_name": "Computer Science", "count": 30},
        {"key": F + "31", "key_display_name": "Physics and Astronomy", "count": 70},
    ],
    "I2": [
        {"key": F + "27", "key_display_name": "Medicine", "count": 80},
        {"key": F + "17", "key_display_name": "Computer Science", "count": 20},
    ],
}


class FakeClient:
    def __init__(self):
        self.calls = []

    def group_works(self, filters, group_by):
        self.calls.append((list(filters), group_by))
        inst = [f.split(":", 1)[1] for f in filters if f.startswith(("institutions.id:", "authorships.institutions.lineage:"))]
        return INST[inst[0]] if inst else WORLD


def test_short_id():
    assert short_id("https://openalex.org/I27837315") == "I27837315"
    assert short_id("i27837315") == "I27837315"
    assert short_id("https://openalex.org/fields/17") == "17"
    assert short_id("https://openalex.org/T10001") == "T10001"
    with pytest.raises(ValueError):
        short_id("not-an-id")


def test_filters():
    assert _filters("https://openalex.org/I1", 2015, 2024, ["article", "review"]) == [
        "institutions.id:I1", "publication_year:2015-2024", "type:article|review"]
    assert _filters(None, 2015, None, None) == ["publication_year:>2014"]
    assert _filters(None, None, 2020, None) == ["publication_year:<2021"]


def test_profile_drops_unknown_and_sums_to_one():
    prof = topic_profile(None, "field", client=FakeClient())
    assert list(prof["category_id"]) == ["17", "27", "31"]
    assert prof["share"].sum() == pytest.approx(1)
    assert prof.loc[0, "share"] == pytest.approx(0.5)


def test_world_baseline_specialization():
    client = FakeClient()
    out = compare_institutions(["I1", "https://openalex.org/I2"], "field",
                               year_from=2015, year_to=2024, client=client,
                               names={"I1": "Alpha", "I2": "Beta"})
    row = out.set_index(["institution", "category"])
    # Alpha: physics 70% vs world 10% -> 7x
    assert row.loc[("Alpha", "Physics and Astronomy"), "specialization"] == pytest.approx(7)
    assert row.loc[("Alpha", "Computer Science"), "specialization"] == pytest.approx(0.6)
    # Missing category becomes an explicit zero, rsi -1
    assert row.loc[("Alpha", "Medicine"), "count"] == 0
    assert row.loc[("Alpha", "Medicine"), "rsi"] == pytest.approx(-1)
    assert len(out) == 6
    # year filter is passed through to every call
    assert all("publication_year:2015-2024" in f for f, _ in client.calls)


def test_group_baseline():
    out = compare_institutions(["I1", "I2"], "field", baseline="group", client=FakeClient())
    row = out.set_index(["institution_id", "category"])
    # pooled: CS 50/200, Med 80/200, Phys 70/200
    assert row.loc[("I1", "Physics and Astronomy"), "baseline_share"] == pytest.approx(0.35)
    assert row.loc[("I1", "Physics and Astronomy"), "specialization"] == pytest.approx(0.7 / 0.35)


def test_pivot_orders_by_volume():
    out = compare_institutions(["I1", "I2"], "field", client=FakeClient(),
                               names={"I1": "Alpha", "I2": "Beta"})
    table = pivot(out, "share")
    assert list(table.index) == ["Medicine", "Physics and Astronomy", "Computer Science"]
    assert list(pivot(out, "share", top=1).index) == ["Medicine"]


def test_bad_level():
    with pytest.raises(ValueError):
        topic_profile("I1", "galaxy", client=FakeClient())


def test_client_pages_with_cursor():
    from uni_analytics.openalex import OpenAlexClient

    pages = [
        {"meta": {"next_cursor": "abc"}, "group_by": [{"key": "a", "count": 1}]},
        {"meta": {"next_cursor": "def"}, "group_by": [{"key": "b", "count": 2}]},
        {"meta": {"next_cursor": None}, "group_by": []},
    ]
    seen = []

    class Resp:
        def __init__(self, data):
            self.data = data

        def raise_for_status(self):
            pass

        def json(self):
            return self.data

    class Session:
        def get(self, url, params, timeout):
            seen.append(params)
            return Resp(pages[len(seen) - 1])

    client = OpenAlexClient(session=Session(), api_key="k", mailto="")
    groups = client.group_works(["institutions.id:I1"], "primary_topic.id")
    assert [g["key"] for g in groups] == ["a", "b"]
    assert [p["cursor"] for p in seen] == ["*", "abc", "def"]
    assert seen[0]["filter"] == "institutions.id:I1"
    # second call is served from cache
    client.group_works(["institutions.id:I1"], "primary_topic.id")
    assert len(seen) == 3


def test_default_types_and_children_filters():
    client = FakeClient()
    compare_institutions(["I1"], "field", client=client)
    assert all("type:article|review|book|book-chapter" in f for f, _ in client.calls)
    client = FakeClient()
    compare_institutions(["I1"], "field", work_types=None, include_children=True, client=client)
    assert not any(x.startswith("type:") for f, _ in client.calls for x in f)
    assert ["authorships.institutions.lineage:I1"] in [f for f, _ in client.calls]


def test_splits_by_parent_without_api_key():
    from uni_analytics.openalex import NeedsApiKey

    S = "https://openalex.org/subfields/"

    class SplitClient:
        def __init__(self):
            self.calls = []

        def group_works(self, filters, group_by):
            self.calls.append((list(filters), group_by))
            if group_by == "primary_topic.subfield.id" and not any("field.id:" in f for f in filters):
                raise NeedsApiKey("too many")
            if group_by == "primary_topic.field.id":
                return [{"key": F + "17", "key_display_name": "CS", "count": 3},
                        {"key": "unknown", "count": 9}]
            return [{"key": S + "1702", "key_display_name": "AI", "count": 2},
                    {"key": S + "1705", "key_display_name": "Networks", "count": 1}]

    client = SplitClient()
    prof = topic_profile("I1", "subfield", client=client)
    assert list(prof["category_id"]) == ["1702", "1705"]
    assert client.calls[-1][0][-1] == "primary_topic.field.id:17"
