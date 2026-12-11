import datetime

from flask import Flask, jsonify, render_template, request

import benchmark
from openalex import OpenAlexClient, OpenAlexError, normalize_institution_id
from topics import BASELINES, DEFAULT_TYPES, LEVELS, NeedsApiKey, compare_institutions

app = Flask(__name__)
client = OpenAlexClient()

FIRST_YEAR = 2000


def render_form(error, university_name="", status=400):
    return render_template("index.html", error=error, university_name=university_name), status


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/results", methods=["POST"])
def results():
    university_name = request.form.get("university_name", "").strip()
    institution_id = normalize_institution_id(request.form.get("institution_id", ""))

    if not university_name and not institution_id:
        return render_form("Enter a university name and pick it from the list.")

    try:
        # The name was typed but no suggestion was picked: use the best match.
        if institution_id is None:
            match = client.find_institution(university_name)
            if match is None:
                return render_form(
                    f"No institution in OpenAlex matches “{university_name}”.", university_name
                )
            institution_id, university_name = match["id"], match["display_name"]
    except OpenAlexError as exc:
        app.logger.warning("OpenAlex error: %s", exc)
        return render_form(
            "OpenAlex could not be reached right now. Try again in a minute.",
            university_name,
            status=502,
        )

    return render_template(
        "results.html", institution_id=institution_id, university_name=university_name
    )


@app.route("/api/institutions/<institution_id>/publications-per-year")
def api_publications_per_year(institution_id):
    short_id = normalize_institution_id(institution_id)
    if short_id is None:
        return jsonify(error="Not an OpenAlex institution id."), 400
    try:
        rows = client.publications_per_year(short_id)
    except OpenAlexError as exc:
        app.logger.warning("OpenAlex error: %s", exc)
        return jsonify(error="OpenAlex could not be reached right now."), 502

    last_year = datetime.date.today().year - 1  # the current year is still incomplete
    counts_by_year = dict(rows)
    # OpenAlex leaves out years with no works, so fill the whole range with zeros.
    years = list(range(FIRST_YEAR, last_year + 1))
    return jsonify(
        institution_id=short_id,
        years=years,
        counts=[counts_by_year.get(year, 0) for year in years],
    )


@app.route("/topics")
def topics_page():
    return render_template(
        "topics.html", levels=list(LEVELS), default_types=", ".join(DEFAULT_TYPES)
    )


@app.route("/api/topics")
def api_topics():
    """Topic profiles and specialization for ``?id=I1&id=I2`` (optional ``name=`` per id).

    Other parameters: ``level`` (domain|field|subfield|topic), ``baseline``
    (world|group), ``from``/``to`` years, ``types=all`` to keep every work
    type, ``children=1`` to include child institutions.
    """
    ids = request.args.getlist("id")
    names = request.args.getlist("name")
    level = request.args.get("level", "field")
    baseline = request.args.get("baseline", "world")
    if not ids:
        return jsonify(error="Pick at least one institution."), 400
    if len(ids) > 10:
        return jsonify(error="Compare at most 10 institutions at a time."), 400
    if level not in LEVELS or baseline not in BASELINES:
        return jsonify(error="Unknown level or baseline."), 400
    if any(normalize_institution_id(i) is None for i in ids):
        return jsonify(error="Not an OpenAlex institution id."), 400
    try:
        result = compare_institutions(
            client,
            ids,
            level=level,
            baseline=baseline,
            year_from=request.args.get("from", type=int),
            year_to=request.args.get("to", type=int),
            work_types=None if request.args.get("types") == "all" else DEFAULT_TYPES,
            include_children=request.args.get("children") == "1",
            names=dict(zip(ids, names)),
        )
    except NeedsApiKey:
        return jsonify(error="This level needs an OpenAlex API key (set OPENALEX_API_KEY)."), 503
    except OpenAlexError as exc:
        app.logger.warning("OpenAlex error: %s", exc)
        return jsonify(error="OpenAlex could not be reached right now."), 502
    return jsonify(result)


@app.route("/benchmark")
def benchmark_page():
    return render_template("benchmark.html", max_institutions=benchmark.MAX_INSTITUTIONS)


@app.route("/api/benchmark")
def api_benchmark():
    ids = []
    for raw in request.args.get("ids", "").split(","):
        if not raw.strip():
            continue
        short_id = normalize_institution_id(raw)
        if short_id is None:
            return jsonify(error=f"Not an OpenAlex institution id: {raw}"), 400
        if short_id not in ids:
            ids.append(short_id)
    if not 1 <= len(ids) <= benchmark.MAX_INSTITUTIONS:
        return jsonify(error=f"Pick between 1 and {benchmark.MAX_INSTITUTIONS} institutions."), 400
    try:
        year_from = int(request.args["from"]) if request.args.get("from") else FIRST_YEAR
        year_to = int(request.args["to"]) if request.args.get("to") else None
    except ValueError:
        return jsonify(error="Years must be whole numbers."), 400
    try:
        return jsonify(benchmark.compare(
            client, ids, year_from, year_to,
            work_types=None if request.args.get("types") == "all" else benchmark.DEFAULT_TYPES,
        ))
    except OpenAlexError as exc:
        app.logger.warning("OpenAlex error: %s", exc)
        return jsonify(error="OpenAlex could not be reached right now."), 502


if __name__ == "__main__":
    app.run(debug=True)
