from flask import Flask, render_template, request, redirect, url_for
import requests
import pandas as pd
import io
import base64

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

from uni_analytics.openalex import OpenAlexClient
from uni_analytics.topics import BASELINES, DEFAULT_TYPES, LEVELS, compare_institutions, pivot

app = Flask(__name__)

@app.route('/')
def index():
    return render_template('index.html')

@app.route('/results', methods=['POST'])
def results():
    # Get the university name from the form
    university_name = request.form['university_name']
    institution_id = request.form.get('institution_id')
    print(f'institution_id:{institution_id}')
    
    # Get publications count over time
    publications_url = f'https://api.openalex.org/works?filter=institutions.id:{institution_id}&group_by=publication_year'
    publications_data = requests.get(publications_url).json()
    publications_data = pd.DataFrame(publications_data['group_by']).astype({'key':int}).sort_values(by='key')

    # Create a plot
    fig, ax = plt.subplots()
    ax.plot(publications_data['key'], publications_data['count'], marker='o')
    ax.set_title(f'Publications Over Time for {university_name}')
    ax.set_xlabel('Year')
    ax.set_ylabel('Number of Publications')
    ax.set_xlim(2000, 2023)

    # Save plot to a string buffer
    buffer = io.BytesIO()
    plt.savefig(buffer, format='png')
    buffer.seek(0)
    plot_data = base64.b64encode(buffer.getvalue()).decode('utf8')
    buffer.close()

    return render_template('results.html', plot_data=plot_data, university_name=university_name)

client = OpenAlexClient()  # shared so repeated comparisons reuse the in-memory cache


def _heatmap(table, title):
    """Diverging heatmap of the symmetric specialization index (rsi) in [-1, 1]."""
    height = max(3, 0.32 * len(table) + 1.5)
    width = max(6, 1.6 * len(table.columns) + 4)
    fig, ax = plt.subplots(figsize=(width, height))
    im = ax.imshow(table.values.astype(float), cmap='RdBu_r', vmin=-1, vmax=1, aspect='auto')
    ax.set_xticks(range(len(table.columns)), table.columns, rotation=30, ha='right')
    ax.set_yticks(range(len(table.index)), table.index)
    ax.set_title(title)
    fig.colorbar(im, ax=ax, label='RSI  (-1 under, 0 average, +1 over)')
    fig.tight_layout()
    buffer = io.BytesIO()
    fig.savefig(buffer, format='png', dpi=110)
    plt.close(fig)
    return base64.b64encode(buffer.getvalue()).decode('utf8')


@app.route('/compare')
def compare():
    ids = request.args.getlist('id')
    names = request.args.getlist('name')
    level = request.args.get('level', 'field')
    baseline = request.args.get('baseline', 'world')
    year_from = request.args.get('from', type=int)
    year_to = request.args.get('to', type=int)
    top = request.args.get('top', 30, type=int)
    all_types = request.args.get('types') == 'all'
    children = request.args.get('children') == '1'
    ctx = dict(levels=list(LEVELS), baselines=BASELINES, level=level, baseline=baseline,
               all_types=all_types, children=children, default_types=', '.join(DEFAULT_TYPES),
               year_from=year_from, year_to=year_to, top=top,
               selected=list(zip(ids, names)), result=None, error=None)
    if not ids:
        return render_template('compare.html', **ctx)
    if level not in LEVELS or baseline not in BASELINES:
        ctx['error'] = 'Unknown level or baseline.'
        return render_template('compare.html', **ctx)
    try:
        out = compare_institutions(ids, level, baseline=baseline,
                                   year_from=year_from, year_to=year_to,
                                   work_types=None if all_types else DEFAULT_TYPES,
                                   include_children=children,
                                   names=dict(zip(ids, names)), client=client)
    except Exception as exc:  # network / API errors are shown on the page
        ctx['error'] = f'OpenAlex request failed: {exc}'
        return render_template('compare.html', **ctx)

    share = pivot(out, 'share', top=top)
    spec = pivot(out, 'specialization', top=top)
    rsi = pivot(out, 'rsi', top=top)
    totals = out.groupby('institution', sort=False)['count'].sum()
    ctx['result'] = dict(
        institutions=list(share.columns),
        totals=totals.to_dict(),
        rows=[(cat, [(share.at[cat, inst], spec.at[cat, inst]) for inst in share.columns])
              for cat in share.index],
        heatmap=_heatmap(rsi, f'Specialization by {level} (baseline: {baseline})'),
        csv=out.to_csv(index=False),
    )
    return render_template('compare.html', **ctx)


if __name__ == '__main__':
    app.run(debug=True) 