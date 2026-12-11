import pytest

from openalex import OpenAlexClient, OpenAlexError, normalize_institution_id


class FakeResponse:
    def __init__(self, status_code=200, payload=None, headers=None):
        self.status_code = status_code
        self._payload = payload or {}
        self.headers = headers or {}
        self.text = str(self._payload)

    def json(self):
        return self._payload


class FakeSession:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []
        self.headers = {}

    def get(self, url, params=None, timeout=None):
        self.calls.append((url, dict(params or {})))
        return self.responses.pop(0)


GROUPED = {"group_by": [{"key": "2021", "count": 5}, {"key": "2020", "count": 3}]}


def make_client(tmp_path, responses, **kwargs):
    session = FakeSession(responses)
    kwargs.setdefault("api_key", "")
    return OpenAlexClient(cache_dir=tmp_path, session=session, **kwargs), session


@pytest.mark.parametrize(
    "value,expected",
    [
        ("I27837315", "I27837315"),
        ("https://openalex.org/I27837315", "I27837315"),
        ("i42", "I42"),
        ("", None),
        (None, None),
        ("None", None),
        ("W123", None),
    ],
)
def test_normalize_institution_id(value, expected):
    assert normalize_institution_id(value) == expected


def test_publications_per_year_sorted_and_cached(tmp_path):
    client, session = make_client(tmp_path, [FakeResponse(payload=GROUPED)])
    assert client.publications_per_year("https://openalex.org/I1") == [(2020, 3), (2021, 5)]
    # Second call is served from the cache: FakeSession would raise if asked again.
    assert client.publications_per_year("I1") == [(2020, 3), (2021, 5)]
    assert len(session.calls) == 1
    assert session.calls[0][1]["filter"] == "institutions.id:I1"


def test_api_key_sent_but_not_part_of_cache_key(tmp_path):
    client, session = make_client(tmp_path, [FakeResponse(payload=GROUPED)], api_key="secret")
    client.get("works", group_by="publication_year")
    assert session.calls[0][1]["api_key"] == "secret"
    cache_files = list(tmp_path.rglob("*.json"))
    assert len(cache_files) == 1
    assert "secret" not in cache_files[0].read_text()


def test_expired_cache_is_refetched(tmp_path):
    client, session = make_client(
        tmp_path, [FakeResponse(payload=GROUPED), FakeResponse(payload=GROUPED)], ttl_seconds=0
    )
    client.get("works")
    client.get("works")
    assert len(session.calls) == 2


def test_retries_on_429(tmp_path, monkeypatch):
    monkeypatch.setattr("openalex.time.sleep", lambda s: None)
    client, session = make_client(
        tmp_path, [FakeResponse(429), FakeResponse(payload=GROUPED)]
    )
    assert client.get("works") == GROUPED
    assert len(session.calls) == 2


def test_error_status_raises(tmp_path):
    client, _ = make_client(tmp_path, [FakeResponse(409, {"error": "budget"})])
    with pytest.raises(OpenAlexError):
        client.get("works")


def test_find_institution(tmp_path):
    payload = {"results": [{"id": "https://openalex.org/I9", "display_name": "Uni"}]}
    client, _ = make_client(tmp_path, [FakeResponse(payload=payload)])
    assert client.find_institution("uni") == {"id": "I9", "display_name": "Uni"}
