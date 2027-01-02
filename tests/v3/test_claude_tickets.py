import json
import sqlite3
from datetime import date, datetime, timezone

from betpredict.builder import claude_tickets as C
from betpredict.store import db as DB

DAY, NOW = date(2026, 12, 27), datetime(2026, 12, 27, 8, tzinfo=timezone.utc)


def _leg(mid, home, away, market, sel, line, odds, p):
    return {"match_id": mid, "home": home, "away": away, "date": "2026-12-27", "market": market, "selection": sel, "line": line,
            "odds": odds, "p": p, "reason": "motiv"}


def _setup(monkeypatch, tmp_path, tickets):
    f = tmp_path / "picks.json"
    f.write_text(json.dumps({"days": {"2026-12-27": {"note": "zi bună", "tickets": tickets}}}), encoding="utf-8")
    monkeypatch.setattr(C, "PICKS_PATH", f)
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    for i, (h, a, ko) in enumerate([("Alpha", "Beta", "18"), ("Gamma", "Delta", "18"), ("Epsilon", "Zeta", "07")], start=1):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?,?,?,?,'notstarted')", (i, f"2026-12-27T{ko}:00:00Z", h, a))
        for src, mk, ln, oc, o in (("superbet", "1x2", 0, "HOME", 2.0), ("bsd:pinnacle", "1x2", 0, "HOME", 2.0), ("bsd:pinnacle", "1x2", 0, "DRAW", 3.6),
                                   ("bsd:pinnacle", "1x2", 0, "AWAY", 3.9), ("superbet", "over_under", 2.5, "UNDER", 1.8)):
            c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES (?,?,?,?,'FT',?,?,'2026-12-27T07:00:00Z')",
                      (i, src, mk, ln, oc, o))
    c.commit()
    return c


GOOD = {"variant": "c10", "why": "de ce", "legs": [_leg(1, "Alpha", "Beta", "1x2", "HOME", 0, 1.95, 0.48),
                                                  _leg(2, "Gamma", "Delta", "over_under", "UNDER", 2.5, 1.8, 0.53)]}


def test_build_uses_live_price_and_is_idempotent(monkeypatch, tmp_path):
    c = _setup(monkeypatch, tmp_path, [GOOD])
    assert C.build(c, DAY, NOW) == {"tickets": 1}
    assert C.build(c, DAY, NOW) == {"tickets": 0}
    t = c.execute("SELECT * FROM ticket").fetchone()
    assert (t["kind"], t["created_by"], t["total_odds"], t["target_odds"]) == ("claude", "claude", 3.6, 10)  # cota de acum 2,00, nu 1,95
    assert round(t["p_ticket"], 4) == round(0.48 * 0.53, 4) and t["ev"] < 0
    assert [r[0] for r in c.execute("SELECT market FROM ticket_leg ORDER BY rowid")] == ["1x2|0", "over_under|2.5"]


def test_build_skips_whole_ticket(monkeypatch, tmp_path):
    bad = [{"variant": "c10", "legs": [_leg(1, "Alpha", "Altcineva", "1x2", "HOME", 0, 2.0, 0.48)]},  # alt meci
           {"variant": "c100", "legs": [GOOD["legs"][0], _leg(3, "Epsilon", "Zeta", "1x2", "HOME", 0, 2.0, 0.48)]},  # început
           {"variant": "c500", "legs": [_leg(1, "Alpha", "Beta", "1x2", "HOME", 0, 2.4, 0.48)]}]  # cota a căzut
    c = _setup(monkeypatch, tmp_path, bad)
    rep = C.build(c, DAY, NOW)
    assert rep["tickets"] == 0 and len(rep["skipped"]) == 3
    assert c.execute("SELECT COUNT(*) FROM ticket").fetchone()[0] == 0


def test_old_superbet_offer_is_refused_until_reread(monkeypatch, tmp_path):
    """28.12 (cerut): fără cote vechi pe biletele Claude; biletul intră abia după ce oferta e recitită."""
    c = _setup(monkeypatch, tmp_path, [GOOD])
    late = datetime(2026, 12, 27, 14, tzinfo=timezone.utc)  # ofertele sunt de la 07:00
    rep = C.build(c, DAY, late)
    assert rep["tickets"] == 0 and "oferta Superbet e veche (7 h)" in rep["skipped"][0]
    for i in (1, 2):
        c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (?,'Final','1',2.0,'2026-12-27T13:30:00Z')", (i,))
    assert C.offer_age_h(c, 1, late) == 0.5 and C.offer_age_h(c, 99, late) is None
    # cota 1X2 citită separat, mai târziu, nu face proaspătă oferta de goluri
    c.execute("INSERT INTO odds_snapshot (match_id, market, outcome, source, decimal, observed_at) VALUES (1,'1x2','HOME','superbet',2.0,'2026-12-27T13:55:00Z')")
    assert C.offer_age_h(c, 1, late) == 0.5
    assert C.build(c, DAY, late) == {"tickets": 1}


def test_fair_board_and_doc(monkeypatch, tmp_path):
    c = _setup(monkeypatch, tmp_path, [GOOD])
    b = {(x["market"], x["selection"]): x for x in C.fair_board(c, 1, NOW)}
    assert set(b) == {("1x2", "HOME")} and 0.46 < b[("1x2", "HOME")]["p"] < 0.5  # doar ce are și Superbet, și Pinnacle
    C.build(c, DAY, NOW)
    d = C.claude_doc(c, DAY)
    assert len(d["today"]) == 1 and d["note"] == "zi bună" and d["today"][0]["legs"][0]["reasons"] == ["motiv"]
    c.execute("UPDATE ticket SET status='won'")
    c.commit()
    d = C.claude_doc(c, DAY)
    assert d["stats"]["total"]["won"] == 1 and len(d["history"]) == 1


def test_published_picks_are_well_formed():
    for day, doc in (C._load_picks().get("days") or {}).items():
        for t in doc["tickets"]:
            assert t["variant"] in dict(C.TARGETS), day
            ids = [x["match_id"] for x in t["legs"]]
            assert len(ids) == len(set(ids)), f"{day} {t['variant']}: meci repetat"
            assert all(x["reason"] and (C.MIN_ODDS <= x["odds"] <= 2.6 if x["market"] == "sb" else 1.6 <= x["odds"] <= 2.45) for x in t["legs"])


def test_every_ticket_run_mode_inserts_analyst_tickets(monkeypatch, tmp_path):
    """27.12: rulările refresh/daily săreau pasul, deci biletele apăreau abia la prima rulare closing/boost."""
    from betpredict.builder import muse_tickets as M
    from betpredict.pipeline import run as R

    monkeypatch.setattr(R, "bootstrap", lambda conn: {})  # fără descărcarea istoricului
    calls = []
    monkeypatch.setattr(C, "build", lambda *a: calls.append("claude") or {"tickets": 0})
    monkeypatch.setattr(M, "build", lambda *a: calls.append("muse") or {"tickets": 0})
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    R.run_pipeline(c, "offline", tmp_path, None)  # același traseu ca refresh/daily, fără rețea
    assert sorted(calls) == ["claude", "muse"]


def _offer(c, rows):
    c.execute("ALTER TABLE sb_offer ADD COLUMN ref TEXT")  # ca în ingest/superbet.py
    for mn, oc, price, at in rows:
        c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (1,?,?,?,?)", (mn, oc, price, at))
    c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES "
              "(1,'bsd:pinnacle','over_under',2.5,'FT','OVER',1.95,'2026-12-27T07:00:00Z'), (1,'bsd:pinnacle','over_under',2.5,'FT','UNDER',1.95,'2026-12-27T07:00:00Z')")
    c.commit()


OFFER = [("Final", "1", 2.0, "2026-12-27T07:00:00Z"), ("Final", "X", 3.4, "2026-12-27T07:00:00Z"), ("Final", "2", 3.7, "2026-12-27T07:00:00Z"),
         ("Egal - Pariul se rambursează (DNB)", "Alpha", 1.5, "2026-12-27T07:00:00Z"), ("Egal - Pariul se rambursează (DNB)", "Beta", 2.5, "2026-12-27T07:00:00Z"),
         ("Interval goluri", "2-4", 1.6, "2026-12-27T07:00:00Z"), ("Interval goluri", "1-3", 2.4, "2026-12-26T07:00:00Z")]  # ultima: scoasă din ofertă


def test_goal_markets_priced_from_pinnacle(monkeypatch, tmp_path):
    from betpredict.builder import claude_markets as M

    c = _setup(monkeypatch, tmp_path, [])
    _offer(c, OFFER)
    span = ("2026-12-27T00:00:00Z", "2026-12-27T08:00:00Z")
    fair = {b["selection"]: b["p"] for b in C.fair_board(c, 1, NOW)}
    win = M.price_pick(c, 1, "SB:Final|1", *span)
    dnb = M.price_pick(c, 1, "SB:Egal - Pariul se rambursează (DNB)|{H}", *span)
    assert abs(win["p"] - fair["HOME"]) < 0.002  # grila redă exact prețul corect 1X2
    assert abs(dnb["p"] - win["p"]) < 0.001 and 0.2 < dnb["refund"] < 0.32
    assert M.price_pick(c, 1, "SB:Interval goluri|1-3", *span) is None  # preț vechi, piață scoasă
    assert {b["market"] for b in M.best_markets(c, 1, *span)} >= {"Final", "Interval goluri"}


def test_general_market_leg_with_refund(monkeypatch, tmp_path):
    key = "SB:Egal - Pariul se rambursează (DNB)|{H}"
    leg = {**_leg(1, "Alpha", "Beta", "sb", key, 0, 1.5, 0.48), "refund": 0.27}
    c = _setup(monkeypatch, tmp_path, [{"variant": "e10", "why": "de ce", "legs": [leg]}])
    _offer(c, OFFER)
    assert C.build(c, DAY, NOW) == {"tickets": 1}
    t = c.execute("SELECT * FROM ticket").fetchone()
    assert (round(t["p_ticket"], 4), round(t["ev"], 4), t["target_odds"]) == (0.75, round(0.48 * 1.5 + 0.27 - 1, 4), 10)
    assert tuple(c.execute("SELECT market, selection FROM ticket_leg").fetchone()) == ("sb|0", key)
    leg = C.claude_doc(c, DAY)["today"][0]["legs"][0]
    assert leg["label"] == "Alpha, la egal se rambursează" and leg["sb_pick"]["outcome"] == "Alpha"


def test_day_overlap_is_limited_across_series():
    """27.12: Arezzo - Vicenza era pe 4 din 8 bilete, fiindcă limita se verifica pe fiecare serie în parte."""
    import importlib.util
    from pathlib import Path

    import pytest

    spec = importlib.util.spec_from_file_location("wp", Path(__file__).resolve().parents[2] / "scripts" / "claude_write_picks.py")
    wp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(wp)
    wp.check_overlap([("e10", [1, 2]), ("e100", [3, 4]), ("e500", [3, 5])])
    with pytest.raises(AssertionError, match="maximum 2"):
        wp.check_overlap([("e100", [3]), ("e500", [3]), ("c100", [3])])
    with pytest.raises(AssertionError, match="~10"):
        wp.check_overlap([("e10", [1]), ("e100", [1])])


def test_combine_builds_the_day_from_chosen_picks():
    """29.12: Claude alege selecțiile, combinația o face scriptul: de la 1,42, cel mult jumătate SuperAvantaj, ~10 fără meciuri repetate."""
    from collections import Counter
    from types import SimpleNamespace

    def leg(i, odds, q, sa=False):
        return {"m": SimpleNamespace(match_id=i, kickoff_utc=f"2026-12-{29 + i % 3}T18:00:00Z", day=f"2026-12-{29 + i % 3}", league_id=i), "selection": f"{i}|S{odds}",
                "odds": odds, "p": q / odds, "q": q, "extra": 0.02 if sa else 0.0, "sa": sa}

    pool = [leg(i, 1.45 + 0.03 * (i % 12), 0.96 + 0.001 * (i % 9)) for i in range(30)] + [leg(40 + i, 1.5 + 0.05 * i, 1.0, True) for i in range(12)]
    pool += [leg(99, 1.41, 1.0)]
    got = C.combine(pool, {3: 1, 40: 1})
    assert set(got) == set(C.SHAPES)
    uses = Counter(x["m"].match_id for g in got.values() for x in g)
    for v, g in got.items():
        n, total, days = C.SHAPES[v]
        odds = 1.0
        for x in g:
            odds *= x["odds"]
        assert n[0] <= len(g) <= n[1] and total[0] <= odds <= total[1]
        assert 2 * sum(x["sa"] for x in g) <= len(g) + 1 and all(x["odds"] >= C.MIN_ODDS for x in g)
        assert len({x["m"].match_id for x in g}) == len(g)
    assert all(uses[x["m"].match_id] == 1 for x in got["e10"]) and max(uses.values()) <= 2 and uses[3] <= 1 and uses[40] <= 1
    assert C.combine(pool[:2]) == {}
    # selecția care „arată” 1,00 nu e crezută pe cuvânt; victoria SuperAvantaj are media ei
    assert C.cautious_q(1.005, 1.7, False) == (1 + 0.935) / 2 and C.cautious_q(1.02, 1.7, True) == 1.0


def test_my_superavantaj_wins_pass_the_section_filter(monkeypatch):
    import sys
    from pathlib import Path

    import numpy as np

    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
    import claude_write_picks as W

    monkeypatch.setattr(W, "pinnacle_dist", lambda *a: np.full(len(W.RES), 1 / len(W.RES)))
    monkeypatch.setattr(W.SA, "inflated", lambda conn, xs, now: {x["m"].match_id for x in xs if x["m"].match_id == 9})
    good = {"odds": 1.90, "p": 0.53, "sa": 0.02, "q": 1.007}
    assert W.sa_problem(None, 1, "SB:Final|1", good, NOW) is None
    assert "clasamentul" in W.sa_problem(None, 9, "SB:Final|1", good, NOW)
    assert "filtrului" in W.sa_problem(None, 1, "SB:Final|1", {**good, "odds": 2.5}, NOW)
    assert "filtrului" in W.sa_problem(None, 1, "SB:Final|2", {"odds": 1.9, "p": 0.56, "sa": 0.02, "q": 1.06}, NOW)  # fără avans 1,03: preț vechi
