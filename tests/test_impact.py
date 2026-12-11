import math
import random
import statistics

import pytest

import impact


class Works:
    """Fake OpenAlex works endpoint over a list of FWCI values.

    Understands the filters impact.py sends (fwci:!null, fwci:0, fwci:<x),
    sort=fwci:desc, sample/seed and page/per_page, like the live API.
    """

    def __init__(self, values):
        self.works = [{"id": f"W{i}", "fwci": v} for i, v in enumerate(values)]
        self.calls = []

    def get(self, path, **params):
        assert path == "works"
        self.calls.append(params)
        rows = list(self.works)
        for part in params["filter"].split(","):
            if part == "fwci:!null":
                rows = [w for w in rows if w["fwci"] is not None]
            elif part == "fwci:0":
                rows = [w for w in rows if w["fwci"] == 0]
            elif part.startswith("fwci:<"):
                t = float(part[6:])
                rows = [w for w in rows if w["fwci"] is not None and w["fwci"] < t]
        if params.get("sort") == "fwci:desc":
            rows.sort(key=lambda w: -w["fwci"])
        if "sample" in params:
            rows = random.Random(params["seed"]).sample(rows, min(params["sample"], len(rows)))
        count = len(rows)
        per_page, page = params.get("per_page", 25), params.get("page", 1)
        return {"meta": {"count": count}, "results": rows[(page - 1) * per_page: page * per_page]}


def lognormal(n, seed=1):
    rng = random.Random(seed)
    out = [0.0] * (n // 8) + [round(rng.lognormvariate(0.3, 1.2), 4) for _ in range(n - n // 8)]
    rng.shuffle(out)
    return out


def test_small_population_is_exact():
    values = lognormal(700)
    r = impact.fwci_impact(Works(values + [None, None]), "institutions.id:I1")
    assert r["exact"] and r["works_with_fwci"] == 700
    assert r["mean"] == round(statistics.mean(values), 3)
    assert r["mean_ci"] == [r["mean"], r["mean"]]
    assert r["median"] == round(statistics.median(values), 3)
    assert sum(b["count"] for b in r["bands"]) == 700


def test_population_just_above_top_group_is_exact():
    values = lognormal(1500)
    r = impact.fwci_impact(Works(values), "x")
    assert r["exact"] and r["mean"] == round(statistics.mean(values), 3)
    assert r["median"] == round(statistics.median(values), 3)


def test_large_population_estimate_covers_truth():
    values = lognormal(20000, seed=3)
    true_mean, true_median = statistics.mean(values), statistics.median(values)
    hits_mean = hits_median = 0
    for seed in range(10):
        r = impact.fwci_impact(Works(values), "x", seed=seed)
        assert not r["exact"] and r["sample_size"] == 1000
        assert r["top_works_in_full"] == 1000
        hits_mean += r["mean_ci"][0] <= true_mean <= r["mean_ci"][1]
        hits_median += r["median_ci"][0] <= true_median <= r["median_ci"][1]
        assert abs(r["mean"] - true_mean) < 0.05 * true_mean
    assert hits_mean >= 8 and hits_median >= 8


def test_bands_are_exact_and_strict():
    values = [0, 0, 0.2, 0.5, 0.99, 1, 1.5, 2, 3.9, 4, 7, 8, 100]
    r = impact.fwci_impact(Works(values), "x")
    assert [b["count"] for b in r["bands"]] == [2, 1, 2, 2, 2, 2, 2]
    assert r["above_1_share"] == round(8 / 13, 4)


def test_same_seed_same_answer_and_calls_are_bounded():
    works = Works(lognormal(30000, seed=5))
    a = impact.fwci_impact(works, "x")
    assert len(works.calls) <= 2 + len(impact.THRESHOLDS) + 5 + 1 + 5
    assert impact.fwci_impact(works, "x") == a


def test_no_works():
    r = impact.fwci_impact(Works([None]), "x")
    assert r["works_with_fwci"] == 0 and r["mean"] is None and r["median"] is None


@pytest.mark.parametrize("n", [3, 1001, 2500])
def test_mostly_uncited_median_is_zero(n):
    values = [0.0] * (n - n // 3) + [1.0] * (n // 3)
    r = impact.fwci_impact(Works(values), "x")
    assert r["median"] == 0
    assert math.isclose(r["mean"], (n // 3) / n, abs_tol=0.01)
