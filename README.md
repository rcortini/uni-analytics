# uni-analytics

Public data on any university from [OpenAlex](https://openalex.org):
publications and impact for one institution, and one comparison page for up
to 6 institutions: output, impact, topic profiles with a specialization index,
EU research funding from [CORDIS](https://cordis.europa.eu) and collaboration.

It is a static site. Everything runs in the visitor's browser, which calls the
OpenAlex API directly, so it can be hosted on GitHub Pages with no server.

## Use it

Published at **https://rcortini.github.io/uni-analytics/** (deployed by
`.github/workflows/pages.yml` on every push to `main`).

To run it locally, serve the `web/` folder:

```bash
npm run serve          # python3 -m http.server 8000 --directory web
```

and open http://localhost:8000. (Opening `index.html` as a file does not work:
browsers do not load ES modules from `file://`.)

## OpenAlex API key

OpenAlex meters usage with API keys (the `mailto` polite pool was retired in
February 2026). Without a key, requests share a small daily budget per IP
address, which is enough to try the site. With a free key from
[openalex.org/settings/api](https://openalex.org/settings/api) the budget is
about ten times larger.

Visitors paste their own key under **Settings** (top right). The key is kept in
that browser's `localStorage` and sent only to `api.openalex.org` as the
`api_key` parameter; the site has no server that could see it. *Test key*
shows the budget left today.

Without a key, OpenAlex returns at most 200 groups per `group_by` request and
refuses cursor paging. Subfields (about 250) are then fetched one field at a
time (about 27 requests) and topics one subfield at a time (about 250
requests, slow). With a key both are a few paged requests.

## Caching and pacing

Every OpenAlex answer is cached in the browser (Cache Storage) for a day, so
repeat views and shared links cost nothing. The cache key leaves out the API
key; *Clear cached OpenAlex data* in Settings empties it. Requests are paced to
8 per second (OpenAlex allows 10) and retried on 429 and 5xx answers.

## Pages

All state lives in the URL, so any view can be bookmarked or shared.

- `index.html`: search; pick a suggestion to open the publications page.
- `institution.html?id=I…`: one institution's profile from about 40 OpenAlex
  requests: headline shares (open access, top 10% / 1% cited, FWCI above 1,
  international, industry, corresponding author, cited at least once, median
  citations), mean and median FWCI with 95% intervals, per-year charts,
  clickable breakdowns and the 10 most cited works. Filters: `from`, `to`,
  `types` (comma list or `all`; default article, review, book, book-chapter),
  `oa`, `source_type`, `impact` (`fwci`, `top10`, `top1`), the flags `intl`,
  `industry`, `lead`, `children`, `noretracted`, and id lists `domain`,
  `field`, `subfield`, `topic`, `keyword`, `sdg`, `country`, `partner`,
  `source`, `funder`, `lang`, `license` (prefix `-` to exclude). Every value
  is validated before it becomes an OpenAlex filter.
- `compare.html?ids=I…,I…&from=2014&to=2025`: one place to compare up to 6
  institutions. One picker and one year range drive every section:
  - Overview: the key figures of every section side by side, best value marked.
  - Output and impact: publications, open access, citations received, FWCI
    (mean and median with 95% intervals, bands), top cited shares, h-index.
  - Topics: topic profiles and specialization (share / baseline share;
    baseline all of OpenAlex or the selection), with CSV download. Options
    `level`, `baseline`, `types=all`, `children=1`; changing them reloads only
    this section.
  - EU funding: FP7, Horizon 2020 and Horizon Europe projects and ERC grants
    starting in the selected years (from 2007), EC contribution, coordinated
    projects, split by programme, type of action and start year, and the
    largest projects with links to CORDIS.
  - Collaboration: international, company and corresponding-author shares,
    international share per year, co-publications between the selected
    institutions, top partner institutions and countries.
  A `#output`, `#topics`, `#funding` or `#collab` hash jumps to a section.
  The old `benchmark.html`, `topics.html` and `funding.html` links redirect here.

### EU funding (CORDIS) and matching institutions

OpenAlex imports CORDIS: every FP7, Horizon 2020 and Horizon Europe project
(awards with `provenance:cordis`) and every ERC grant (`provenance:erc`), with
all participants, their role and their share of the EC contribution. Most
participants are linked to an OpenAlex institution, so `recipients.id:I…`
finds an institution's projects straight from the browser.

OpenAlex misses some institutions entirely because it does not recognise
their CORDIS legal name (Vrije Universiteit Amsterdam is "STICHTING VU",
Aalto is "AALTO KORKEAKOULUSAATIO SR"). The `cordis-fill` job in
`.github/workflows/pages.yml` fills those gaps on every deploy and weekly:

1. `tools/cordis/download.sh` fetches CORDIS's bulk project files.
2. `tools/cordis/build-fill.mjs` lines up CORDIS participant rows (which carry
   the PIC, the EU participant code) with OpenAlex's recipients of the same
   project, and maps each PIC to an OpenAlex institution: first
   `tools/cordis/overrides.json`, then the rows OpenAlex already linked (two
   thirds majority), then Wikidata (P5785 EU participant ID -> P6782 ROR ->
   OpenAlex).
3. For each institution it writes the projects where it appears unlinked to
   `data/cordis-fill/<id>.json` in the deployed site; the funding page adds
   them. The job summary lists unresolved PICs with the most participations,
   the candidates for `overrides.json`.

The site works without these files (locally, or if the build fails), with
OpenAlex's links only. To build them locally:

```bash
bash tools/cordis/download.sh .cordis
node tools/cordis/build-fill.mjs --cordis .cordis --out web/data/cordis-fill --report cordis-report.md
```

### Method notes

- Full counting: a co-authored work counts fully for each institution.
- Only articles, reviews, books and book chapters count by default. Without
  this, about 435k ENCODE datasets attributed to the University of Michigan
  make 70% of its 2015-2024 works look like genomics.
- Topic figures use each work's primary topic; works without one are left out.
- FWCI: OpenAlex cannot average a number over a filter, so `web/js/impact.js`
  counts works per FWCI band exactly, fetches the 1,000 highest-FWCI works in
  full and a seeded random sample of 1,000 of the rest, and post-stratifies by
  the exact band counts. The mean is within about 1% of a full download; small
  institutions are fetched in full and exact.
- All-time figures (h-index, i10-index, 2-year mean citedness, total
  citations) come from the institution record and ignore the filters.

## Command line

The topic comparison also runs in Node 22+, with the same code:

```bash
OPENALEX_API_KEY=... node cli/topics.mjs I27837315 I63966007 --level subfield --from 2015 --to 2024 --csv out.csv
```

## Tests

```bash
npm test
```

Node's built-in test runner; no dependencies, no network.

## Layout

- `web/`: the site (published as is)
  - `*.html`: pages; `style.css`: OpenAlex-like look, light and dark
  - `js/openalex.js`: client (visitor's key, cache, pacing, retries, error hints)
  - `js/publications-data.js`, `js/benchmark-data.js`, `js/topics-data.js`, `js/impact.js`, `js/funding-data.js`, `js/collab-data.js`: the analysis
  - `js/publications.js`, `js/compare.js` (+ `js/compare/` sections), `js/home.js`: page UI; `js/shell.js`: Settings dialog; `js/picker.js`: institution autocomplete
  - `vendor/`: Chart.js 4 and the Inter font, so no CDN is needed
- `cli/topics.mjs`: command-line topic comparison
- `tools/cordis/`: CORDIS fill-in build (download, PIC matching, overrides)
- `tests/js/`: tests
- `.github/workflows/pages.yml`: test, CORDIS fill-in build, deploy (on push to main and weekly)
