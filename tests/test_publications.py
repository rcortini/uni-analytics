import datetime

import pytest

import app as app_module
import publications as pub


def parse(**args):
    return pub.parse_filters(args, "I1")


def test_defaults_use_scholarly_types_and_full_range():
    p = parse()
    assert p["types"] == list(pub.DEFAULT_TYPES)
    flt = pub.filter_string(p)
    last = datetime.date.today().year - 1
    assert flt == f"institutions.id:I1,publication_year:{pub.FIRST_YEAR}-{last},type:article|review|book|book-chapter"
    assert pub.query_args(p) == {}


def test_filter_string_covers_every_kind():
    p = parse(**{
        "from": "2015", "to": "2020", "types": "all", "oa": "gold,diamond", "source_type": "ebook platform",
        "field": "27", "country": "us,-CN", "partner": "I9", "lang": "en", "sdg": "-3", "keyword": "covid-19",
        "impact": "top10", "intl": "1", "industry": "1", "lead": "1", "children": "1", "noretracted": "1",
    })
    flt = pub.filter_string(p)
    assert flt.startswith("authorships.institutions.lineage:I1,publication_year:2015-2020,")
    assert not any(part.startswith("type:") for part in flt.split(","))
    for part in ("open_access.oa_status:gold|diamond", "primary_location.source.type:ebook platform",
                 "primary_topic.field.id:27", "authorships.countries:US", "authorships.countries:!CN",
                 "authorships.institutions.id:I9", "language:en", "sustainable_development_goals.id:!3",
                 "keywords.id:covid-19", "citation_normalized_percentile.is_in_top_10_percent:true",
                 "countries_distinct_count:>1", "authorships.institutions.type:company",
                 "corresponding_institution_ids:I1", "is_retracted:false"):
        assert part in flt.split(",")
    # Round trip through the URL form.
    assert pub.filter_string(pub.parse_filters(pub.query_args(p), "I1")) == flt


@pytest.mark.parametrize("args", [
    {"field": "27,x:1"}, {"partner": "I1|I2"}, {"types": "dataset,bogus"}, {"oa": "free"},
    {"impact": "top5"}, {"from": "2020", "to": "2010"}, {"from": "soon"}, {"keyword": "a,b:c"},
])
def test_rejects_values_that_could_inject_filters(args):
    with pytest.raises(pub.FilterError):
        parse(**args)


def test_topic_level_drills_down():
    assert pub.topic_level(parse()) == "field"
    assert pub.topic_level(parse(domain="1")) == "field"
    assert pub.topic_level(parse(field="27")) == "subfield"
    assert pub.topic_level(parse(field="27", subfield="2739")) == "topic"
    assert pub.topic_level(parse(topic="T1")) is None
    assert pub.topic_level(parse(field="-27")) == "field"


def test_median_needs_an_unbroken_histogram():
    groups = [{"key": str(k), "count": c} for k, c in [(0, 2), (1, 3), (2, 1), (9, 4)]]
    assert pub._median_from_histogram(groups, 10) == 1
    assert pub._median_from_histogram(groups, 30) is None
    assert pub._median_from_histogram([{"key": "1", "count": 5}], 5) == 1
    assert pub._median_from_histogram([{"key": "4", "count": 1}, {"key": "5", "count": 5}], 10, below=3) == 5
    assert pub._median_from_histogram([{"key": "4", "count": 1}], 10, below=6) is None


class ProfileClient:
    """Answers every works request with small fixed numbers."""

    def __init__(self):
        self.calls = []

    def get(self, path, **params):
        self.calls.append((path, params))
        flt = params.get("filter", "")
        if path.startswith("institutions/"):
            return {"display_name": "Alpha", "country_code": "GB", "type": "education",
                    "works_count": 50, "cited_by_count": 900,
                    "summary_stats": {"h_index": 12, "i10_index": 30, "2yr_mean_citedness": 2.5}}
        if path == "fields/27":
            return {"display_name": "Medicine"}
        gb = params.get("group_by")
        if gb == "publication_year":
            if "is_oa:true" in flt:
                return {"meta": {"count": 6}, "group_by": [{"key": "2020", "count": 6}]}
            if "top_10_percent" in flt:
                return {"meta": {"count": 2}, "group_by": [{"key": "2021", "count": 2}]}
            return {"meta": {"count": 10}, "group_by": [{"key": "2020", "count": 7}, {"key": "2021", "count": 3}]}
        groups = {
            "cited_by_count": [("0", 2), ("1", 2), ("2", 3), ("5", 3)],
            "countries_distinct_count": [("1", 4), ("2", 6)],
            "authorships.institutions.type": [("https://openalex.org/institution-types/education", 10),
                                              ("https://openalex.org/institution-types/company", 1)],
            "citation_normalized_percentile.is_in_top_1_percent": [("false", 9), ("true", 1)],
            "authorships.countries": [("https://openalex.org/countries/GB", 10), ("https://openalex.org/countries/US", 4)],
            "authorships.institutions.id": [("https://openalex.org/I1", 10), ("https://openalex.org/I2", 3)],
            "primary_topic.field.id": [("https://openalex.org/fields/27", 8)],
        }.get(gb)
        if gb is not None:
            return {"meta": {"count": 10}, "group_by": [
                {"key": k, "key_display_name": k.rsplit("/", 1)[-1], "count": c} for k, c in (groups or [])]}
        if params.get("sort"):
            return {"results": [{"id": "https://openalex.org/W1", "display_name": "Paper", "publication_year": 2020,
                                 "cited_by_count": 5, "fwci": 1.5, "primary_location": {"source": {"display_name": "J"}}}]}
        return {"meta": {"count": 5 if "fwci" in flt else 4}}


def test_profile_metrics():
    c = ProfileClient()
    r = pub.institution_profile(c, parse(**{"from": "2020", "to": "2021"}), max_workers=1)
    m = r["metrics"]
    assert m["works"] == 10
    assert m["oa_share"] == 0.6 and m["top10_share"] == 0.2 and m["top1_share"] == 0.1
    assert m["fwci_above_1_share"] == 0.5 and m["corresponding_share"] == 0.4
    assert m["cited_share"] == 0.8 and m["median_citations"] == 2
    assert m["international_share"] == 0.6 and m["industry_share"] == 0.1
    assert r["per_year"]["works"] == [7, 3]
    assert r["per_year"]["oa_share"] == [round(6 / 7, 4), 0.0]
    b = r["breakdowns"]
    assert [x["id"] for x in b["countries"]] == ["US"]      # home country left out
    assert [x["id"] for x in b["partners"]] == ["I2"]       # the institution itself left out
    assert b["topics"]["level"] == "field"
    assert r["institution"]["all_time"]["h_index"] == 12
    assert r["top_works"][0]["source"] == "J"
    assert set(r["impact"]) >= {"mean", "mean_ci", "median", "median_ci", "bands", "works_with_fwci"}


def test_api_profile(monkeypatch):
    monkeypatch.setattr(app_module, "client", ProfileClient())
    c = app_module.app.test_client()
    data = c.get("/api/institutions/I1/profile?field=27&from=2020&to=2021").get_json()
    assert data["metrics"]["works"] == 10
    assert data["filter_labels"] == {"field": {"27": "Medicine"}}
    assert data["filters"] == {"from": "2020", "to": "2021", "field": "27"}
    assert c.get("/api/institutions/I1/profile?field=x").status_code == 400
    assert c.get("/api/institutions/W1/profile").status_code == 400


def test_api_autocomplete(monkeypatch):
    class Auto:
        def get(self, path, **params):
            assert path == "autocomplete/topics"
            return {"results": [{"id": "https://openalex.org/T5", "display_name": "Stars", "hint": "astro"}]}

    monkeypatch.setattr(app_module, "client", Auto())
    c = app_module.app.test_client()
    assert c.get("/api/autocomplete/topic?q=st").get_json()["results"] == [{"id": "T5", "name": "Stars", "hint": "astro"}]
    assert c.get("/api/autocomplete/topic?q=s").get_json()["results"] == []
    assert c.get("/api/autocomplete/country?q=it").status_code == 404
