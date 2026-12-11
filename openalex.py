"""Small OpenAlex client with an on-disk response cache.

OpenAlex retired the "polite pool" (the ``mailto`` / ``email`` parameter) in
February 2026 and now meters usage with API keys. Without a key, requests are
limited per IP to a small daily budget, which is fine for a quick demo. For real
use, create a free key at https://openalex.org and set ``OPENALEX_API_KEY``.

Responses are cached on disk because OpenAlex data changes slowly and every list
or group_by call costs budget. The default lifetime is one day.
"""

import hashlib
import json
import os
import re
import time
from pathlib import Path

import requests

BASE_URL = "https://api.openalex.org"
DEFAULT_TTL_SECONDS = 24 * 60 * 60
USER_AGENT = "uni-analytics (+https://github.com/rcortini/uni-analytics)"

_INSTITUTION_ID_RE = re.compile(r"^(?:https?://openalex\.org/)?(I\d+)$", re.IGNORECASE)


class OpenAlexError(RuntimeError):
    """Raised when OpenAlex cannot be reached or answers with an error."""


def normalize_institution_id(value):
    """Return the short form ``I123`` of an institution id, or None if invalid.

    Accepts both ``I123`` and ``https://openalex.org/I123``.
    """
    if not value:
        return None
    match = _INSTITUTION_ID_RE.match(value.strip())
    return match.group(1).upper() if match else None


class OpenAlexClient:
    def __init__(
        self,
        api_key=None,
        cache_dir=None,
        ttl_seconds=DEFAULT_TTL_SECONDS,
        session=None,
        timeout=30,
        max_retries=3,
    ):
        self.api_key = api_key if api_key is not None else os.environ.get("OPENALEX_API_KEY")
        cache_dir = cache_dir or os.environ.get("OPENALEX_CACHE_DIR", ".cache/openalex")
        self.cache_dir = Path(cache_dir)
        self.ttl_seconds = ttl_seconds
        self.session = session or requests.Session()
        self.session.headers.setdefault("User-Agent", USER_AGENT)
        self.timeout = timeout
        self.max_retries = max_retries

    # -- low level -----------------------------------------------------------

    def _cache_path(self, path, params):
        # The API key is not part of the cache key: it does not change the data.
        key = json.dumps([path, sorted(params.items())], separators=(",", ":"))
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        return self.cache_dir / digest[:2] / f"{digest}.json"

    def _read_cache(self, cache_path):
        if self.ttl_seconds <= 0 or not cache_path.exists():
            return None
        if time.time() - cache_path.stat().st_mtime > self.ttl_seconds:
            return None
        try:
            return json.loads(cache_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def _write_cache(self, cache_path, data):
        if self.ttl_seconds <= 0:
            return
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = cache_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(cache_path)

    def get(self, path, **params):
        """GET ``BASE_URL/path`` with ``params``, using the cache when fresh."""
        params = {k: v for k, v in params.items() if v is not None}
        cache_path = self._cache_path(path, params)
        cached = self._read_cache(cache_path)
        if cached is not None:
            return cached

        request_params = dict(params)
        if self.api_key:
            request_params["api_key"] = self.api_key

        url = f"{BASE_URL}/{path.lstrip('/')}"
        for attempt in range(self.max_retries + 1):
            try:
                response = self.session.get(url, params=request_params, timeout=self.timeout)
            except requests.RequestException as exc:
                if attempt < self.max_retries:
                    time.sleep(2**attempt)
                    continue
                raise OpenAlexError(f"Could not reach OpenAlex: {exc}") from exc

            # 429 is the per-second limit; it is free to retry after a pause.
            if response.status_code in (429, 500, 502, 503, 504) and attempt < self.max_retries:
                retry_after = response.headers.get("Retry-After")
                time.sleep(float(retry_after) if retry_after and retry_after.isdigit() else 2**attempt)
                continue
            if response.status_code != 200:
                raise OpenAlexError(
                    f"OpenAlex answered {response.status_code} for {path}: {response.text[:200]}"
                )
            data = response.json()
            self._write_cache(cache_path, data)
            return data
        raise OpenAlexError(f"OpenAlex request for {path} failed after retries")

    # -- helpers -------------------------------------------------------------

    def find_institution(self, name):
        """Return ``{"id", "display_name"}`` for the best match of ``name``, or None."""
        data = self.get("institutions", search=name, per_page=1, select="id,display_name")
        results = data.get("results") or []
        if not results:
            return None
        top = results[0]
        return {"id": normalize_institution_id(top["id"]), "display_name": top["display_name"]}

    def publications_per_year(self, institution_id):
        """Return a list of ``(year, count)`` tuples sorted by year."""
        short_id = normalize_institution_id(institution_id)
        if short_id is None:
            raise ValueError(f"Not an OpenAlex institution id: {institution_id!r}")
        data = self.get(
            "works",
            filter=f"institutions.id:{short_id}",
            group_by="publication_year",
        )
        rows = [(int(g["key"]), int(g["count"])) for g in data.get("group_by", [])]
        return sorted(rows)
