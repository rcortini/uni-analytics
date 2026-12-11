"""Minimal OpenAlex client focused on ``group_by`` queries.

OpenAlex returns at most 200 groups per page for ``group_by``; for big
dimensions (about 4.5k topics) we page with ``cursor``.
"""
from __future__ import annotations

import os
import re
from typing import Iterable

import requests

BASE_URL = "https://api.openalex.org"
_ID_RE = re.compile(r"([IWASTFC]\d+|\d+)$", re.IGNORECASE)


def short_id(openalex_id: str) -> str:
    """Turn ``https://openalex.org/I27837315`` (or ``I27837315``) into ``I27837315``.

    Field/subfield/domain keys look like ``https://openalex.org/fields/17``;
    for those we keep the trailing number.
    """
    openalex_id = str(openalex_id).strip().rstrip("/")
    match = _ID_RE.search(openalex_id)
    if not match:
        raise ValueError(f"Not an OpenAlex id: {openalex_id!r}")
    value = match.group(1)
    return value.upper() if value[0].isalpha() else value


class NeedsApiKey(RuntimeError):
    """More than 200 groups and no API key: OpenAlex only pages with a key."""


class OpenAlexClient:
    def __init__(self, session: requests.Session | None = None,
                 api_key: str | None = None, mailto: str | None = None,
                 timeout: float = 30.0):
        self.session = session or requests.Session()
        self.api_key = api_key if api_key is not None else os.environ.get("OPENALEX_API_KEY")
        self.mailto = mailto if mailto is not None else os.environ.get("OPENALEX_MAILTO")
        self.timeout = timeout
        self._cache: dict[tuple, list[dict]] = {}

    def _get(self, path: str, params: dict) -> dict:
        params = dict(params)
        if self.api_key:
            params["api_key"] = self.api_key
        if self.mailto:
            params["mailto"] = self.mailto
        resp = self.session.get(f"{BASE_URL}{path}", params=params, timeout=self.timeout)
        resp.raise_for_status()
        return resp.json()

    def group_works(self, filters: Iterable[str], group_by: str) -> list[dict]:
        """Return every group for ``/works?filter=...&group_by=...``.

        Each group is ``{"key": ..., "key_display_name": ..., "count": ...}``.
        Results are cached in memory per (filters, group_by).

        OpenAlex only allows cursor paging (needed beyond 200 groups) with an
        API key; without one this raises :class:`NeedsApiKey`.
        """
        filter_str = ",".join(f for f in filters if f)
        cache_key = (filter_str, group_by)
        if cache_key in self._cache:
            return self._cache[cache_key]

        groups: list[dict] = []
        cursor = "*"
        while cursor:
            params = {"group_by": group_by, "per_page": 200, "cursor": cursor}
            if filter_str:
                params["filter"] = filter_str
            data = self._get("/works", params)
            page = data.get("group_by", [])
            groups.extend(page)
            cursor = (data.get("meta") or {}).get("next_cursor")
            if not page:
                break
            if cursor and not self.api_key:
                raise NeedsApiKey(
                    f"More than 200 groups for {group_by}; set OPENALEX_API_KEY "
                    "(free, https://openalex.org/settings/api-key) to page through them")
        self._cache[cache_key] = groups
        return groups

    def institution_names(self, ids: Iterable[str]) -> dict[str, str]:
        """Map short institution ids to display names (one request, up to 50 ids)."""
        ids = [short_id(i) for i in ids]
        data = self._get("/institutions", {"filter": "openalex_id:" + "|".join(ids),
                                           "per_page": 50, "select": "id,display_name"})
        return {short_id(r["id"]): r["display_name"] for r in data.get("results", [])}
