import pytest

import app as app_module
import benchmark
from openalex import OpenAlexError

# Response shapes copied from live OpenAlex answers (Dec 2026).
ENTITY = {
    "id": "https://openalex.org/I40120149",
    "display_name": "University of Oxford",
    "country_code": "GB",
    "type": "education",
    "works_count": 566781,
    "cited_by_count": 28031045,
    "counts_by_year": [
        {"year": 2021, "works_count": 30958, "oa_works_count": 26882, "cited_by_count": 1865213},
        {"year": 2020, "works_count": 24190, "oa_works_count": 19840, "cited_by_count": 1621744},
        {"year": 2012, "works_count": 14609, "oa_works_count": 8031, "cited_by_count": 672001},
        {"year": 2011, "works_count": 13115, "oa_works_count": 6930, "cited_by_count": 0},
    ],
    "summary_stats": {"2yr_mean_citedness": 5.82, "h_index": 1466, "i10_index": 257116},
}


class FakeClient:
    def __init__(self, error=None):
        self.calls = []
        self.error = error

    def get(self, path, **params):
        if self.error:
            raise self.error
        self.calls.append((path, params))
        if path.startswith("institutions/"):
            return ENTITY
        if "group_by" not in params:  # counts, FWCI pages and samples
            flt = params["filter"]
            if "top_10_percent" in flt:
                return {"meta": {"count": 28}, "results": []}
            if "top_1_percent" in flt:
                return {"meta": {"count": 3}, "results": []}
            if "fwci:<" in flt or "fwci:0" in flt:
                return {"meta": {"count": 0}, "results": []}
            # 4 works with an FWCI, all returned by the first page.
            rows = [{"id": f"W{i}", "fwci": v} for i, v in enumerate([0.5, 1.0, 2.0, 4.5])]
            return {"meta": {"count": 4}, "results": rows if params.get("page", 1) == 1 else []}
        if params["group_by"] == "open_access.oa_status":
            return {"group_by": [{"key": "green", "count": 30}, {"key": "closed", "count": 70}]}
        if "is_oa:true" in params["filter"]:
            return {"group_by": [{"key": "2020", "count": 50}]}
        return {"group_by": [{"key": "2020", "count": 100}, {"key": "2011", "count": 40}]}


def test_compare_builds_series():
    out = benchmark.compare(FakeClient(), ["I40120149"], 2010, 2021)
    inst = out["institutions"][0]
    assert inst["years"] == list(range(2010, 2022))
    assert inst["publications"][inst["years"].index(2020)] == 100
    assert inst["publications"][inst["years"].index(2015)] == 0
    assert inst["oa_share"][inst["years"].index(2020)] == 0.5
    assert inst["oa_share"][inst["years"].index(2015)] is None
    # Zero citations before the first reported year mean "no data", not zero.
    assert inst["citations_received"][inst["years"].index(2011)] is None
    assert inst["citations_received"][inst["years"].index(2012)] == 672001
    assert inst["citations_received"][inst["years"].index(2015)] is None  # missing year
    assert inst["totals"]["publications_in_range"] == 140
    assert inst["totals"]["h_index"] == 1466
    assert inst["oa_status"] == {"green": 30, "closed": 70}
    assert inst["totals"]["top10_share"] == 0.2 and inst["totals"]["top1_share"] == round(3 / 140, 4)
    assert inst["totals"]["fwci_mean"] == 2.0 and inst["totals"]["fwci_median"] == 1.5
    assert inst["impact"]["exact"]


def test_compare_swaps_reversed_years():
    out = benchmark.compare(FakeClient(), ["I1"], 2020, 2018)
    assert (out["year_from"], out["year_to"]) == (2018, 2020)


@pytest.fixture
def api(monkeypatch):
    def factory(fake):
        monkeypatch.setattr(app_module, "client", fake)
        return app_module.app.test_client()

    return factory


def test_api_compare_ok_dedupes_and_normalizes(api):
    resp = api(FakeClient()).get("/api/benchmark?ids=https://openalex.org/I40120149,i40120149,I5&from=2018&to=2020")
    assert resp.status_code == 200
    assert [i["id"] for i in resp.get_json()["institutions"]] == ["I40120149", "I5"]


@pytest.mark.parametrize("query", ["", "?ids=bad", "?ids=I1&from=x", "?ids=" + ",".join(f"I{n}" for n in range(1, 8))])
def test_api_compare_rejects_bad_input(api, query):
    assert api(FakeClient()).get("/api/benchmark" + query).status_code == 400


def test_api_compare_openalex_down(api):
    assert api(FakeClient(error=OpenAlexError("down"))).get("/api/benchmark?ids=I1").status_code == 502


def test_compare_page_renders(api):
    resp = api(FakeClient()).get("/benchmark")
    assert resp.status_code == 200
    assert b"vendor/chart.umd.min.js" in resp.data


def test_type_filter_default_and_all():
    fake = FakeClient()
    benchmark.compare(fake, ["I1"], 2020, 2020)
    work_filters = [p["filter"] for path, p in fake.calls if path == "works"]
    assert all("type:article|review|book|book-chapter" in f for f in work_filters)
    fake = FakeClient()
    benchmark.compare(fake, ["I1"], 2020, 2020, work_types=None)
    assert all("type:" not in p["filter"] for path, p in fake.calls if path == "works")


def test_api_types_all(api):
    fake = FakeClient()
    assert api(fake).get("/api/benchmark?ids=I1&types=all").get_json()["work_types"] is None


def test_api_error_shows_hint(api):
    err = OpenAlexError("SSLError(...)", hint="Python could not verify the certificate")
    resp = api(FakeClient(error=err)).get("/api/benchmark?ids=I1")
    assert resp.status_code == 502
    assert resp.get_json()["error"] == "Python could not verify the certificate"
