"""Command line: compare topic profiles of institutions.

    python -m uni_analytics I27837315 I136199984 --level field --from 2015 --to 2024
"""
from __future__ import annotations

import argparse
import sys

import pandas as pd

from .openalex import OpenAlexClient
from .topics import BASELINES, DEFAULT_TYPES, LEVELS, compare_institutions, pivot


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="python -m uni_analytics", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("institutions", nargs="+", help="OpenAlex institution ids (I...) or URLs")
    p.add_argument("--level", choices=sorted(LEVELS), default="field")
    p.add_argument("--baseline", choices=BASELINES, default="world")
    p.add_argument("--from", dest="year_from", type=int)
    p.add_argument("--to", dest="year_to", type=int)
    p.add_argument("--types", default=",".join(DEFAULT_TYPES),
                   help="comma separated OpenAlex work types, or 'all' (default: %(default)s)")
    p.add_argument("--include-children", action="store_true",
                   help="also count works of child institutions (OpenAlex lineage)")
    p.add_argument("--value", default="specialization",
                   choices=["count", "share", "specialization", "rsi"],
                   help="value to print as a table (default: specialization)")
    p.add_argument("--top", type=int, default=30, help="rows to print (0 = all)")
    p.add_argument("--csv", help="write the full long-format table to this CSV file")
    a = p.parse_args(argv)

    client = OpenAlexClient()
    try:
        names = client.institution_names(a.institutions)
    except Exception:  # names are cosmetic, fall back to ids
        names = {}
    out = compare_institutions(a.institutions, a.level, baseline=a.baseline,
                               names=names, client=client,
                               year_from=a.year_from, year_to=a.year_to,
                               include_children=a.include_children,
                               work_types=None if a.types == "all" else a.types.split(","))
    if a.csv:
        out.to_csv(a.csv, index=False)
    table = pivot(out, a.value, top=a.top or None)
    with pd.option_context("display.max_rows", None, "display.width", 200):
        print(table.round(3).to_string())
    return 0


if __name__ == "__main__":
    sys.exit(main())
