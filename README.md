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

### Troubleshooting

If a page says it cannot get data from OpenAlex, it now says why. Run

```bash
python openalex.py
```

for a one-request check. The usual causes are a Python that cannot verify HTTPS
certificates (on macOS with Python from python.org, run *Install
Certificates.command*; behind a company proxy set `REQUESTS_CA_BUNDLE`), a proxy
or firewall, or the shared keyless budget running out (set `OPENALEX_API_KEY`).

### Caching

`openalex.py` caches every response on disk so repeated lookups cost nothing.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENALEX_API_KEY` | unset | OpenAlex API key |
| `OPENALEX_CACHE_DIR` | `.cache/openalex` | Where cached responses go |

Entries expire after one day. Delete the cache folder to force fresh data.

## How charts work

The server does all OpenAlex calls (so the API key and the cache stay in one
place) and exposes plain JSON, for example
`/api/institutions/I27837315/publications-per-year`. The page fetches that JSON
and draws an interactive chart with [Chart.js](https://www.chartjs.org) 4,
vendored in `static/vendor/` so no CDN is needed. Each chart also has a table
view. Benchmarking several institutions means fetching several of these
endpoints and drawing them on one chart.

The autocomplete box still asks OpenAlex directly from the browser, which uses
the visitor's own keyless allowance.

## Publications page

`/institutions/<id>` (reached from the home page search) shows one
institution's output from `/api/institutions/<id>/profile`, built in
`publications.py` from about 25 cached OpenAlex requests:

- headline shares: open access, top 10% / top 1% cited (field- and
  year-normalised percentile), FWCI above 1, international co-authors,
  industry co-authors, corresponding author at the institution, cited at
  least once, and the median citation count
- works, open-access share and top-10% share per year
- breakdowns by field (drilling down to subfield and topic), work type, OA
  status, co-author sector and country, partner institution, venue and venue
  type, funder, SDG, keyword, language and licence, plus the 10 most cited works

Filters live in the page URL, so a filtered view can be bookmarked or shared:
`from`, `to`, `types` (comma list or `all`; default article, review, book,
book-chapter), `oa`, `source_type`, `impact` (`fwci`, `top10`, `top1`), the
flags `intl`, `industry`, `lead`, `children`, `noretracted`, and id lists
`domain`, `field`, `subfield`, `topic`, `keyword`, `sdg`, `country`,
`partner`, `source`, `funder`, `lang`, `license`. Prefix an id with `-` to
exclude it. Every value is validated before it becomes an OpenAlex filter.

## Topic profiles and specialization

`/topics` lets you pick several institutions and compares where their works
sit in the OpenAlex topic hierarchy (domain, field, subfield or topic, from
each work's `primary_topic`). The JSON behind it is
`/api/topics?id=I27837315&id=I63966007&level=field&from=2015&to=2024`.

For each institution and category:

- **share**: the institution's works in the category / its classified works
- **specialization** (Activity Index): share / baseline share, where the
  baseline is all of OpenAlex (`baseline=world`, default) or the selected
  institutions pooled (`baseline=group`). 1 is average, 2 is twice as
  concentrated, 0.5 half.
- **rsi**: (SI - 1) / (SI + 1), the same on a -1..1 scale, used for colour.

The same from the command line, with an optional long-format CSV:

```bash
python topics.py I27837315 I63966007 I35440088 --level subfield --from 2015 --to 2024 --csv out.csv
```

Choices made in this first version:

- Only articles, reviews, books and book chapters count by default
  (`types=all` keeps everything). Without this, about 435k ENCODE datasets
  attributed to the University of Michigan make 70% of its 2015-2024 works
  look like genomics.
- Full counting: a co-authored work counts once for each institution.
- Works without a primary topic are left out; secondary topics are ignored.
- `institutions.id` is matched exactly; `children=1` adds child institutions.
- OpenAlex returns at most 200 groups per request without an API key. Subfields
  (about 250) are then fetched one field at a time (about 27 requests) and
  topics one subfield at a time (about 250 requests, slow). With
  `OPENALEX_API_KEY` set, both are a few paged requests.

## Tests

```bash
pip install -r requirements-dev.txt
pytest
```

The tests do not call OpenAlex.

## Layout

- `app.py`: Flask pages and JSON API
- `openalex.py`: OpenAlex client (API key, retries, disk cache)
- `topics.py`: topic profiles, shares and specialization; also a CLI
- `templates/`, `static/`: pages, autocomplete (`script.js`), the publications page (`publications.js`), topic comparison (`topics.js`), styles
- `tests/`: pytest suite
