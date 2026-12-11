import pytest
import requests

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


class RaisingSession(FakeSession):
    def __init__(self, exc):
        super().__init__([])
        self.exc = exc

    def get(self, url, params=None, timeout=None):
        self.calls.append((url, dict(params or {})))
        raise self.exc


@pytest.mark.parametrize(
    "exc,needle",
    [
        (requests.exceptions.SSLError("CERTIFICATE_VERIFY_FAILED"), "certificate"),
        (requests.exceptions.ProxyError("407"), "proxy"),
        (requests.exceptions.ConnectTimeout("slow"), "did not answer"),
        (requests.exceptions.ConnectionError("Name or service not known"), "could not connect"),
    ],
)
def test_network_errors_explain_the_cause(tmp_path, monkeypatch, exc, needle):
    monkeypatch.setattr("openalex.time.sleep", lambda s: None)
    session = RaisingSession(exc)
    client = OpenAlexClient(cache_dir=tmp_path, session=session, api_key="", max_retries=1)
    with pytest.raises(OpenAlexError) as info:
        client.get("works")
    assert needle in info.value.hint
    assert len(session.calls) == 2  # retried once


@pytest.mark.parametrize(
    "status,needle", [(429, "OPENALEX_API_KEY"), (403, "key"), (400, "rejected the request (400)")]
)
def test_status_errors_explain_the_cause(tmp_path, status, needle):
    client, _ = make_client(tmp_path, [FakeResponse(status, {"error": "x"})], max_retries=0)
    with pytest.raises(OpenAlexError) as info:
        client.get("works")
    assert needle in info.value.hint
    assert info.value.status == status


def test_non_json_answer(tmp_path):
    class HtmlResponse(FakeResponse):
        def json(self):
            raise ValueError("not json")

    client, _ = make_client(tmp_path, [HtmlResponse(200)])
    with pytest.raises(OpenAlexError) as info:
        client.get("works")
    assert "unexpected answer" in info.value.hint


def test_check_reports_failure(tmp_path, capsys):
    session = RaisingSession(requests.exceptions.SSLError("bad cert"))
    client = OpenAlexClient(cache_dir=tmp_path, session=session, api_key="", max_retries=0, ttl_seconds=0)
    from openalex import check

    assert check(client) == 1
    assert "certificate" in capsys.readouterr().out


def test_requests_are_spaced(tmp_path, monkeypatch):
    sleeps = []
    monkeypatch.setattr("openalex.time.sleep", lambda s: sleeps.append(s))
    client, _ = make_client(tmp_path, [FakeResponse(payload=GROUPED)] * 3, ttl_seconds=0)
    client.min_interval = 0.5
    for _ in range(3):
        client.get("works")
    # time.sleep is stubbed, so the clock does not move: waits grow by one interval each.
    assert sleeps == pytest.approx([0.5, 1.0], abs=0.05)


def test_forbidden_shows_openalex_message(tmp_path):
    client, _ = make_client(tmp_path, [FakeResponse(403, {"error": "Forbidden", "message": "blocked"})], max_retries=0)
    client.session.responses[0].text = '{"error": "Forbidden", "message": "blocked"}'
    with pytest.raises(OpenAlexError) as info:
        client.get("works")
    assert "Forbidden blocked" in info.value.hint
