import pytest

import topics
from topics import build_filters, category_id, compare_institutions, long_rows, topic_profile

F = "https://openalex.org/fields/"
S = "https://openalex.org/subfields/"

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
    """Stands in for openalex.OpenAlexClient: answers group_by queries from INST/WORLD."""

    def __init__(self, api_key=None):
        self.api_key = api_key
        self.calls = []

    def get(self, path, **params):
        self.calls.append((path, params))
        if path == "institutions":
            return {"results": [{"id": "https://openalex.org/I1", "display_name": "Alpha"}]}
        filters = params.get("filter") or ""
        inst = [f.split(":", 1)[1] for f in filters.split(",")
                if f.startswith(("institutions.id:", "authorships.institutions.lineage:"))]
        return {"meta": {"next_cursor": None}, "group_by": INST[inst[0]] if inst else WORLD}


def by_name(result, inst_name, cat_name):
    inst = next(i for i in result["institutions"] if i["name"] == inst_name)
    idx = [c["name"] for c in result["categories"]].index(cat_name)
    return {k: inst[k][idx] for k in ("counts", "shares", "specialization", "rsi")}


def test_category_id():
    assert category_id(F + "17") == "17"
    assert category_id("https://openalex.org/T10001") == "T10001"


def test_build_filters():
    assert build_filters("https://openalex.org/I1", 2015, 2024, ["article", "review"]) == [
        "institutions.id:I1", "publication_year:2015-2024", "type:article|review"]
    assert build_filters(None, 2015, None, None) == ["publication_year:>2014"]
    assert build_filters(None, None, 2020, None) == ["publication_year:<2021"]
    assert build_filters("I1", include_children=True)[0] == "authorships.institutions.lineage:I1"
    assert build_filters()[-1] == "type:article|review|book|book-chapter"
    with pytest.raises(ValueError):
        build_filters("W123")


def test_profile_drops_unknown():
    prof = topic_profile(FakeClient(), None, "field", work_types=None)
    assert prof == {"17": ("Computer Science", 500), "27": ("Medicine", 400),
                    "31": ("Physics and Astronomy", 100)}


def test_world_baseline_specialization():
    client = FakeClient()
    result = compare_institutions(client, ["I1", "https://openalex.org/I2"], "field",
                                  year_from=2015, year_to=2024,
                                  names={"I1": "Alpha", "I2": "Beta"})
    # Alpha: physics 70% vs world 10% -> 7x; CS 30% vs 50% -> 0.6x
    assert by_name(result, "Alpha", "Physics and Astronomy")["specialization"] == pytest.approx(7)
    assert by_name(result, "Alpha", "Computer Science")["specialization"] == pytest.approx(0.6)
    # Missing category is an explicit zero with rsi -1
    med = by_name(result, "Alpha", "Medicine")
    assert med["counts"] == 0 and med["rsi"] == pytest.approx(-1)
    assert [i["total"] for i in result["institutions"]] == [100, 100]
    # Ordered by works across the selection: CS 50, Medicine 80, Physics 70
    assert [c["name"] for c in result["categories"]] == [
        "Medicine", "Physics and Astronomy", "Computer Science"]
    # the year and type filters go to every group_by call
    for _, params in client.calls:
        assert "publication_year:2015-2024" in params["filter"]
        assert "type:article|review|book|book-chapter" in params["filter"]


def test_group_baseline():
    result = compare_institutions(FakeClient(), ["I1", "I2"], "field", baseline="group")
    # pooled: CS 50/200, Medicine 80/200, Physics 70/200
    phys = by_name(result, "I1", "Physics and Astronomy")
    assert phys["specialization"] == pytest.approx(0.7 / 0.35)
    rows = list(long_rows(result))
    assert len(rows) == 6 and rows[0]["institution_id"] == "I1"


def test_children_and_all_types():
    client = FakeClient()
    compare_institutions(client, ["I1"], work_types=None, include_children=True)
    filters = [p["filter"] for _, p in client.calls if p.get("filter")]
    assert "authorships.institutions.lineage:I1" in filters
    assert not any("type:" in f for f in filters)


def test_bad_input():
    with pytest.raises(ValueError):
        topic_profile(FakeClient(), "I1", "galaxy")
    with pytest.raises(ValueError):
        compare_institutions(FakeClient(), [])
    with pytest.raises(ValueError):
        compare_institutions(FakeClient(), ["I1"], baseline="mars")


def test_pages_with_cursor_when_key_is_set():
    pages = [
        {"meta": {"next_cursor": "abc"}, "group_by": [{"key": "a", "count": 1}]},
        {"meta": {"next_cursor": None}, "group_by": [{"key": "b", "count": 2}]},
    ]

    class Paging(FakeClient):
        def get(self, path, **params):
            self.calls.append(params)
            return pages[len(self.calls) - 1]

    client = Paging(api_key="k")
    groups = topics.group_works(client, ["institutions.id:I1"], "primary_topic.id")
    assert [g["key"] for g in groups] == ["a", "b"]
    assert [p["cursor"] for p in client.calls] == ["*", "abc"]

    with pytest.raises(topics.NeedsApiKey):
        pages_client = Paging(api_key=None)
        topics.group_works(pages_client, [], "primary_topic.id")


def test_splits_by_parent_without_api_key():
    class Split(FakeClient):
        def get(self, path, **params):
            self.calls.append(params)
            f, g = params.get("filter") or "", params["group_by"]
            if g == "primary_topic.subfield.id" and "primary_topic.field.id:" not in f:
                return {"meta": {"next_cursor": "more"}, "group_by": [{"key": S + "1", "count": 1}]}
            if g == "primary_topic.field.id":
                return {"meta": {}, "group_by": [{"key": F + "17", "key_display_name": "CS", "count": 3},
                                                 {"key": "unknown", "count": 9}]}
            return {"meta": {}, "group_by": [{"key": S + "1702", "key_display_name": "AI", "count": 2},
                                             {"key": S + "1705", "key_display_name": "Networks", "count": 1}]}

    client = Split()
    prof = topic_profile(client, "I1", "subfield")
    assert prof == {"1702": ("AI", 2), "1705": ("Networks", 1)}
    assert client.calls[-1]["filter"].endswith("primary_topic.field.id:17")
