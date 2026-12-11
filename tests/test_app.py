import app as webapp
from tests.test_topics import FakeClient


def test_compare_page_renders(monkeypatch):
    monkeypatch.setattr(webapp, "client", FakeClient())
    c = webapp.app.test_client()
    assert c.get("/compare").status_code == 200
    resp = c.get("/compare?id=I1&name=Alpha&id=I2&name=Beta&level=field&from=2015&to=2024")
    html = resp.get_data(as_text=True)
    assert resp.status_code == 200
    assert "Physics and Astronomy" in html and "Alpha" in html
    assert "7.00" in html  # Alpha's physics specialization vs the fake world
    assert "data:image/png;base64," in html


def test_compare_rejects_unknown_level(monkeypatch):
    monkeypatch.setattr(webapp, "client", FakeClient())
    html = webapp.app.test_client().get("/compare?id=I1&name=A&level=galaxy").get_data(as_text=True)
    assert "Unknown level" in html
