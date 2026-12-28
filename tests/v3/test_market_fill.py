"""Șansa pieței pe liniile fără preț și limita șansei afișate față de piață."""
import pytest

from betpredict.robot import engine as E

ODDS = {"1x2": {"HOME": 1.50, "DRAW": 4.45, "AWAY": 5.75}, "over_under_1.5": {"OVER": 1.13, "UNDER": 4.6},
        "over_under_2.5": {"OVER": 1.55, "UNDER": 2.33}, "over_under_3.5": {"OVER": 2.3, "UNDER": 1.53}}


def test_fill_market_adds_missing_lines_only():
    mkt = E.market_probs(ODDS)
    out, new, g = E.fill_market(mkt)
    assert all(out[k] == v for k, v in mkt.items())
    assert {("over_under", 4.5, "UNDER"), ("over_under", 0.5, "OVER"), ("btts", 0.0, "YES"), ("draw_no_bet", 0.0, "HOME")} <= new
    o = [out[("over_under", ln, "OVER")] for ln in (0.5, 1.5, 2.5, 3.5, 4.5)]
    assert o == sorted(o, reverse=True) and 0.70 < out[("over_under", 4.5, "UNDER")] < 0.85  # meci cu multe goluri
    assert out[("over_under", 4.5, "UNDER")] + out[("over_under", 4.5, "OVER")] == pytest.approx(1)
    assert g.sum() == pytest.approx(1)


def test_fill_market_falls_back_to_playable_and_gives_up_without_prices():
    out, new, g = E.fill_market({}, ODDS)
    assert g is not None and out[("1x2", 0.0, "HOME")] == pytest.approx(E.market_probs(ODDS)[("1x2", 0.0, "HOME")], abs=0.005)
    assert ("1x2", 0.0, "HOME") in new
    assert E.fill_market({}, {}) == ({}, set(), None)
    assert E.fill_market({("btts", 0.0, "YES"): 0.5})[1:] == (set(), None)


def test_score_info_from_market():
    i = E.score_info(E.fill_market(E.market_probs(ODDS))[2])
    assert i["goals_home"] > 1.8 > i["goals_away"] and i["top_scores"][0]["score"] == i["most_likely_score"]
    assert len(i["score_grid"]) == 6 and 0.9 < sum(map(sum, i["score_grid"])) <= 1.001


def test_gap_reason():
    assert E.gap_reason(0.66, 0.55) and not E.gap_reason(0.60, 0.55) and not E.gap_reason(None, 0.5)


def test_displayed_chance_stays_near_market(monkeypatch):
    """Modelul care crede altceva decât piața nu mai poate promite: nici unde există preț, nici pe 4,5."""
    r = E.Robot.__new__(E.Robot)
    r.params, r.v2, r.features, r.art, r.model, r.elo = {}, None, {}, None, type("M", (), {"coverage": lambda s, x: 1.0})(), None
    wild = {k: 0.95 if k[2] == "UNDER" else 0.05 if k[2] == "OVER" else 0.5 for k in E.all_selections()}
    monkeypatch.setattr(E, "match_probabilities", lambda *a: (wild, {"lambda_home": 0.5, "lambda_away": 0.4}))
    m = {"id": 1, "league_id": 1, "home_id": 1, "away_id": 2}
    sb = {**ODDS, "over_under_4.5": {"OVER": 4.1, "UNDER": 1.23}}
    out, info = r.predict_match(m, ODDS, {}, {}, {}, sb)
    assert out and info["goals_home"] > info["goals_away"]
    u = next(x for x in out if (x["market"], x["line"], x["selection"]) == ("over_under", 4.5, "UNDER"))
    assert u["p_market_novig"] is not None and u["p_calibrated"] < 0.85
    assert "Modelul singur" in u["reasons"][0]
    for x in out:
        if (x["odds_shown"] or 0) < 1.8:
            assert abs(x["p_calibrated"] - x["p_market_novig"]) <= E.MARKET_BAND + 1e-3
