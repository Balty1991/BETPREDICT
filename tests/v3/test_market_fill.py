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


def test_dropped_selection_is_refreshed_and_hidden():
    """Cota scade sub 1,15: rândul vechi primește cifrele de acum și nu mai ajunge pe pagină sau în bazinul biletelor."""
    from datetime import date, datetime, timezone

    from betpredict.builder.pool import load_pool
    from betpredict.publish.day import build_day
    from betpredict.store.db import connect, init_db

    conn = connect(":memory:")
    init_db(conn)
    now = datetime(2026, 12, 28, 12, tzinfo=timezone.utc)
    conn.execute("INSERT INTO league(id, name) VALUES (1,'L')")
    conn.execute("INSERT INTO match(id, league_id, kickoff_utc, home_id, away_id, home_name, away_name, status) "
                 "VALUES (1,1,'2026-12-29T19:00:00Z',NULL,NULL,'A','B','notstarted')")
    conn.commit()
    r = E.Robot(conn, now, train_if_missing=False)

    def row(off):
        return {"match_id": 1, "market": "over_under", "line": 4.5, "period": "FT", "selection": "UNDER", "p_model": 0.9, "p_calibrated": 0.9 if off else 0.8,
                "p_market_novig": 0.89, "p_bsd": None, "odds_shown": 1.09 if off else 1.3, "odds_source": "superbet", "edge": 0.0, "ev": -0.02,
                "confidence": 80, "grade": "A", "reasons": [], "healthy": True, "p_pre": 0.9, "p_cal0": 0.9, "p_core": None}

    def run(off):
        r.predict_match = lambda *a, **k: ([] if off else [row(False)], {"off": [row(True)] if off else []})
        r.run(date(2026, 12, 28), date(2026, 12, 30))
        return (len(build_day(conn, date(2026, 12, 29))["matches"][0]["predictions"]), len(load_pool(conn, date(2026, 12, 29), now, min_odds=1.0)),
                [tuple(x) for x in conn.execute("SELECT p_calibrated, odds_shown FROM prediction")])

    assert run(True) == (0, 0, [])  # niciodată publicată: nu se scrie nimic
    assert run(False) == (1, 1, [(0.8, 1.3)])
    assert run(True) == (0, 0, [(0.9, 1.09)])
    assert run(False)[:2] == (1, 1)


def test_superbet_price_enters_reference_only_where_others_quote():
    sb = E.market_probs({"1x2": {"HOME": 2.0, "DRAW": 3.5, "AWAY": 3.6}, "btts": {"YES": 1.8, "NO": 1.9}})
    mk = {("1x2", 0.0, "HOME"): 0.56, ("1x2", 0.0, "DRAW"): 0.24, ("1x2", 0.0, "AWAY"): 0.20}
    out = E.blend_superbet(mk, sb)
    assert sb[("1x2", 0.0, "HOME")] < out[("1x2", 0.0, "HOME")] < 0.56
    assert abs(sum(out[k] for k in mk) - 1) < 1e-9
    assert abs(out[("double_chance", 0.0, "1X")] - 1 + out[("1x2", 0.0, "AWAY")]) < 1e-9
    assert ("btts", 0.0, "YES") not in out  # fără alte case, rămâne completarea din scoruri
    same = E.blend_superbet(mk, {})
    assert all(abs(same[k] - mk[k]) < 1e-9 for k in mk)


def test_refresh_near_reuses_saved_model_part(monkeypatch):
    from datetime import datetime, timezone

    from betpredict.store.db import connect, init_db

    conn = connect(":memory:")
    init_db(conn)
    now = datetime(2026, 12, 28, 12, tzinfo=timezone.utc)
    conn.execute("INSERT INTO league(id, name) VALUES (1,'L')")
    for i, ko in ((1, "2026-12-28T18:00:00Z"), (2, "2026-12-29T18:00:00Z"), (3, "2026-12-28T19:00:00Z")):
        conn.execute("INSERT INTO match(id, league_id, kickoff_utc, home_id, away_id, home_name, away_name, status) VALUES (?,1,?,1,2,'A','B','notstarted')", (i, ko))
    r = E.Robot(conn, now, train_if_missing=False)
    assert r.refresh_near()["matches"] == 0  # fără model
    r.art = {"trained_at": "x", "engine": "robot-v2"}
    assert r.refresh_near()["matches"] == 0  # nicio rulare completă
    conn.executemany("INSERT INTO v2_live(match_id, sig, body, updated_at) VALUES (?,?,?,?)",
                     [(1, "x", '{"p": 1}', "2026-12-28T10:00:00Z"), (2, "x", "{}", "2026-12-28T10:00:00Z"), (3, "vechi", "{}", "2026-12-28T10:00:00Z")])
    conn.commit()
    seen = []
    monkeypatch.setattr(r, "predict_match", lambda m, *a, **k: (seen.append((m["id"], r.v2.get(m["id"]))), ([], {}))[1])
    assert r.refresh_near()["matches"] == 1
    assert seen == [(1, {"p": 1})]  # 2 e prea departe, 3 e făcut cu alt model
    r.now = datetime(2026, 12, 29, 12, tzinfo=timezone.utc)
    assert r.refresh_near()["matches"] == 0  # partea salvată e prea veche
