"""Prețul de la start: aceeași șansă pentru același pariu, cornere din Superbet, o singură socoteală pe selecție."""
import random
import sqlite3
from datetime import date

import pytest

from betpredict.publish import close_value as V
from betpredict.publish import contest as C
from betpredict.store import db as DB


@pytest.fixture()
def conn():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.execute("INSERT INTO match (id, kickoff_utc, home_id, away_id, home_name, away_name, status) VALUES (1,'2026-12-20T18:00:00Z',1,2,'Gazde','Oaspeti','finished')")
    for mk, ln, oc, x in (("1x2", 0.0, "HOME", 2.0), ("1x2", 0.0, "DRAW", 3.6), ("1x2", 0.0, "AWAY", 4.0),
                          ("over_under", 2.5, "OVER", 1.9), ("over_under", 2.5, "UNDER", 1.98)):
        c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, outcome, period, decimal, observed_at) VALUES (1,'bsd:pinnacle',?,?,?,'FT',?,'2026-12-20T12:00:00Z')", (mk, ln, oc, x))
    return c


def leg(market, sel, odds=2.0, line=None, result="won", mid=1):
    return {"match_id": mid, "market": market, "line": line, "selection": sel, "odds": odds, "result": result, "kickoff_utc": "2026-12-20T18:00:00Z"}


def test_same_bet_same_chance(conn):
    legs = [leg("1x2", "HOME"), leg("sb", "SB:Handicap|{H} (-0.5)"), leg("double_chance", "X2"), leg("over_under", "OVER", line=2.5),
            leg("sb", "SB:Total goluri|Peste 2.5"), leg("draw_no_bet", "HOME"), leg("interval", "2-6"), leg("btts", "YES"), leg("ss", "H1U15")]
    v = V.update(conn, [{"legs": legs}])
    p = [v[V.key_of(x)] for x in legs]
    assert p[0][0] == pytest.approx(p[1][0], abs=1e-6) and 0.47 < p[0][0] < 0.5
    assert p[2][0] == pytest.approx(1 - p[0][0], abs=1e-3)
    assert p[3][0] == pytest.approx(p[4][0], abs=1e-6) and 0.49 < p[3][0] < 0.53
    assert p[5][1] > 0.2 and all(0.4 < x[0] < 0.95 for x in p[6:])


def test_corners_need_superbet_and_unknown_is_stored(conn):
    combo = leg("bb", "Peste 0.5 goluri; Peste 7.5 cornere|Peste 0.5 goluri; Peste 7.5 cornere")
    assert V.update(conn, [{"legs": [combo, leg("1x2", "HOME", mid=2), leg("1x2", "AWAY", result=None)]}]) == {}
    assert conn.execute("SELECT COUNT(*) FROM leg_close WHERE p IS NULL").fetchone()[0] == 2
    conn.execute("DELETE FROM leg_close")
    conn.execute("CREATE TABLE IF NOT EXISTS sb_offer_close (match_id INTEGER, market_name TEXT, outcome TEXT, price REAL)")
    for oc, x in (("Peste 7.5", 1.45), ("Sub 7.5", 2.6)):
        conn.execute("INSERT INTO sb_offer_close (match_id, market_name, outcome, price) VALUES (1,'Total cornere',?,?)", (oc, x))
    assert 0.55 < V.update(conn, [{"legs": [combo]}])[V.key_of(combo)][0] < 0.66


def _tickets(kind, first, n, val, rnd):
    out, values = [], {}
    for i in range(n):
        x = {**leg("1x2", "HOME", 1.5, result="won" if rnd.random() < val / 1.5 else "lost", mid=first + i)}
        out.append({"id": first + i, "kind": kind, "status": "lost", "total_odds": 10, "created_at": "2026-12-01", "legs": [x]})
        values[V.key_of(x)] = ((val + rnd.gauss(0, 0.04)) / 1.5, 0.0)
    return out, values


def test_contest_decides_faster_on_start_price():
    rnd = random.Random(3)
    a, va = _tickets("acca_super", 0, 300, 0.95, rnd)
    b, vb = _tickets("muse", 5000, 120, 1.02, rnd)
    c, vc = _tickets("claude", 9000, 60, 0.955, rnd)
    assert {r["id"]: r["verdict"] for r in C.contest_doc(a + b + c, date(2026, 12, 28))["methods"]}["muse"] == "open"
    d = {r["id"]: r for r in C.contest_doc(a + b + c, date(2026, 12, 28), {**va, **vb, **vc})["methods"]}
    assert d["muse"]["verdict"] == "better" and d["claude"]["verdict"] == "same" and d["cornere"]["verdict"] == "few"
    assert d["muse"]["val"] == pytest.approx(1.02, abs=0.02) and d["sa"]["val"] is None
