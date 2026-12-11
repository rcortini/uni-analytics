# uni-analytics

A small Flask app that collects public data on a university from
[OpenAlex](https://openalex.org) and charts it. The goal is topic analysis and
benchmarking against other institutions you pick; today it shows publications
per year for one institution.

## Run it

Python 3.10 or newer.

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export OPENALEX_API_KEY=your-key   # optional, see below
flask --app app run --debug
```

Open http://127.0.0.1:5000, start typing a university name, pick it from the
list and press Go. If you press Go without picking, the app uses the best
OpenAlex match for the name you typed.

## OpenAlex access

OpenAlex retired its "polite pool" (`mailto=` parameter) in February 2026 and
now meters usage with API keys:

- Without a key, requests are limited per IP to a small daily budget, which is
  enough to try the app.
- With a free key from [openalex.org](https://openalex.org), the budget is about
  ten times larger. Set it as `OPENALEX_API_KEY`. The key stays on the server and
  is never sent to the browser.

See the [authentication docs](https://help.openalex.org/api/authentication/) for
current limits.

### Caching

`openalex.py` caches every response on disk so repeated lookups cost nothing.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENALEX_API_KEY` | unset | OpenAlex API key |
| `OPENALEX_CACHE_DIR` | `.cache/openalex` | Where cached responses go |

Entries expire after one day. Delete the cache folder to force fresh data.

## Tests

```bash
pip install -r requirements-dev.txt
pytest
```

The tests do not call OpenAlex.

## Layout

- `app.py`: Flask routes and the chart
- `openalex.py`: OpenAlex client (API key, retries, disk cache)
- `templates/`, `static/`: pages, autocomplete script and styles
- `tests/`: pytest suite
