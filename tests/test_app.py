import datetime

import pytest

import app as app_module
from openalex import OpenAlexError


class StubClient:
    def __init__(self, match=None, rows=None, error=None):
        self.match = match
        self.rows = rows or []
        self.error = error
        self.searched = []

    def find_institution(self, name):
        if self.error:
            raise self.error
        self.searched.append(name)
        return self.match

    def publications_per_year(self, institution_id):
        if self.error:
            raise self.error
        return self.rows


@pytest.fixture
def client_with(monkeypatch):
    def factory(stub):
        monkeypatch.setattr(app_module, "client", stub)
        return app_module.app.test_client()

    return factory


def test_empty_submission_shows_form_error(client_with):
    resp = client_with(StubClient()).post("/results", data={"university_name": "  ", "institution_id": ""})
    assert resp.status_code == 400
    assert b"Enter a university name" in resp.data


def test_missing_fields_do_not_crash(client_with):
    resp = client_with(StubClient()).post("/results", data={})
    assert resp.status_code == 400


def test_name_without_pick_uses_best_match(client_with):
    stub = StubClient(match={"id": "I9", "display_name": "Uni of Test"}, rows=[(2010, 4), (2011, 6)])
    resp = client_with(stub).post("/results", data={"university_name": "test", "institution_id": ""})
    assert resp.status_code == 302
    assert stub.searched == ["test"]
    assert resp.headers["Location"].endswith("/institutions/I9")


def test_name_with_no_match(client_with):
    resp = client_with(StubClient(match=None)).post("/results", data={"university_name": "zzz"})
    assert resp.status_code == 400
    assert b"No institution" in resp.data


def test_openalex_down_during_name_lookup(client_with):
    stub = StubClient(error=OpenAlexError("boom"))
    resp = client_with(stub).post("/results", data={"university_name": "x"})
    assert resp.status_code == 502


def test_picked_institution_skips_lookup(client_with):
    stub = StubClient()
    resp = client_with(stub).post("/results", data={"university_name": "Uni", "institution_id": "https://openalex.org/I1"})
    assert resp.status_code == 302
    assert resp.headers["Location"].endswith("/institutions/I1")
    assert stub.searched == []


def test_institution_page_renders(client_with):
    resp = client_with(StubClient()).get("/institutions/I1")
    assert resp.status_code == 200 and b"publications.js" in resp.data
    assert client_with(StubClient()).get("/institutions/nope").status_code == 404


def test_api_fills_missing_years_and_drops_current_year(client_with):
    this_year = datetime.date.today().year
    stub = StubClient(rows=[(1990, 7), (2001, 3), (2003, 5), (this_year, 99)])
    data = client_with(stub).get("/api/institutions/I1/publications-per-year").get_json()
    assert data["years"][0] == app_module.FIRST_YEAR
    assert data["years"][-1] == this_year - 1
    assert data["counts"][:4] == [0, 3, 0, 5]
    assert 99 not in data["counts"] and 7 not in data["counts"]


def test_api_rejects_bad_id(client_with):
    resp = client_with(StubClient()).get("/api/institutions/None/publications-per-year")
    assert resp.status_code == 400


def test_api_openalex_down(client_with):
    stub = StubClient(error=OpenAlexError("boom"))
    resp = client_with(stub).get("/api/institutions/I1/publications-per-year")
    assert resp.status_code == 502


# -- topic profiles ---------------------------------------------------------

from test_topics import FakeClient  # noqa: E402


def test_topics_page_renders(client_with):
    resp = client_with(FakeClient()).get("/topics")
    assert resp.status_code == 200 and b"topics.js" in resp.data


def test_api_topics(client_with):
    resp = client_with(FakeClient()).get(
        "/api/topics?id=I1&name=Alpha&id=I2&name=Beta&level=field&from=2015&to=2024")
    data = resp.get_json()
    assert resp.status_code == 200
    assert [i["name"] for i in data["institutions"]] == ["Alpha", "Beta"]
    phys = [c["name"] for c in data["categories"]].index("Physics and Astronomy")
    assert data["institutions"][0]["specialization"][phys] == pytest.approx(7)
    assert data["filters"]["year_from"] == 2015


def test_api_topics_validates(client_with):
    c = client_with(FakeClient())
    assert c.get("/api/topics").status_code == 400
    assert c.get("/api/topics?id=I1&level=galaxy").status_code == 400
    assert c.get("/api/topics?id=W12").status_code == 400


def test_api_topics_openalex_down(client_with):
    class Down(FakeClient):
        def get(self, path, **params):
            raise OpenAlexError("boom")

    assert client_with(Down()).get("/api/topics?id=I1").status_code == 502
