import base64
import datetime
import io

import matplotlib

matplotlib.use("Agg")  # no GUI backend inside a web server
import matplotlib.pyplot as plt
from flask import Flask, render_template, request

from openalex import OpenAlexClient, OpenAlexError, normalize_institution_id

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

        rows = client.publications_per_year(institution_id)
    except OpenAlexError as exc:
        app.logger.warning("OpenAlex error: %s", exc)
        return render_form(
            "OpenAlex could not be reached right now. Try again in a minute.",
            university_name,
            status=502,
        )

    last_year = datetime.date.today().year - 1  # the current year is still incomplete
    rows = [(year, count) for year, count in rows if FIRST_YEAR <= year <= last_year]
    if not rows:
        return render_form(
            f"OpenAlex has no publications for {university_name} since {FIRST_YEAR}.",
            university_name,
            status=404,
        )

    years, counts = zip(*rows)
    fig, ax = plt.subplots()
    ax.plot(years, counts, marker="o")
    ax.set_title(f"Publications Over Time for {university_name}")
    ax.set_xlabel("Year")
    ax.set_ylabel("Number of Publications")
    ax.set_xlim(FIRST_YEAR, last_year)

    buffer = io.BytesIO()
    fig.savefig(buffer, format="png")
    plt.close(fig)
    plot_data = base64.b64encode(buffer.getvalue()).decode("utf8")

    return render_template("results.html", plot_data=plot_data, university_name=university_name)


if __name__ == "__main__":
    app.run(debug=True)
