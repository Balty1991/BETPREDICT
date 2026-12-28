"""Verificarea zilnică a ofertei SuperAvantaj: din meciurile terminate, prețul de la start și ligile din ofertă."""
import json
import sqlite3
from datetime import datetime, timedelta, timezone

from betpredict.ingest import superavantaj as I
from betpredict.publish import sa_watch as A
from betpredict.store import db as DB

NOW = datetime(2026, 12, 28, 12, tzinfo=timezone.utc)


def _db(n=60, price=1.80, home=1.85, won=lambda i: i % 9 < 5):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    I.ensure(c)
    c.execute("CREATE TABLE IF NOT EXISTS sb_offer_close (match_id INTEGER NOT NULL, market_name TEXT NOT NULL, outcome TEXT NOT NULL, line TEXT, price REAL NOT NULL, observed_at TEXT, PRIMARY KEY (match_id, market_name, outcome))")
    c.execute("INSERT INTO league (id, name) VALUES (7, 'Liga X')")
    for i in range(1, n + 1):
        ko = (NOW - timedelta(days=1 + i % 8)).strftime("%Y-%m-%dT%H:%M:%SZ")
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, league_id, status, ft_home, ft_away) VALUES (?,?,'h','a',7,'finished',?,?)", (i, ko, 2, 1 if won(i) else 2))
        c.execute("INSERT INTO sb_flags (match_id, sa, observed_at) VALUES (?,1,'2026-12-20T00:00:00Z')", (i,))
        for oc, o in (("1", price), ("X", 3.6), ("2", 4.2)):
            c.execute("INSERT INTO sb_offer_close VALUES (?,'Final',?,NULL,?,NULL)", (i, oc, o))
        for mk, ln, oc, o in (("1x2", 0, "HOME", home), ("1x2", 0, "DRAW", 3.7), ("1x2", 0, "AWAY", 4.4), ("over_under", 2.5, "OVER", 1.9), ("over_under", 2.5, "UNDER", 1.95)):
            c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES (?,'bsd:pinnacle',?,?,'FT',?,?,?)",
                      (i, mk, ln, oc, o, (datetime.fromisoformat(ko.replace("Z", "+00:00")) - timedelta(hours=5)).strftime("%Y-%m-%dT%H:%M:%SZ")))
    c.commit()
    return c


def _codes(d):
    return [a["code"] for a in d["alarms"]]


def test_counts_final_wins_and_saved_bets():
    c = _db(won=lambda i: i > 20)
    c.execute("INSERT INTO sa_led (match_id, home, away) VALUES (3, 1, 0)")
    t = A.doc(c, NOW)["total"]
    assert t["n"] == 60 and t["saved"] == 1 and abs(t["back"] - 1.8 * 41 / 60) < 1e-3  # doar „1”: „2” e la 4,20
    assert t["exp"] > t["plain"] and A.update(c, NOW) == 0


def test_price_and_results_alarms():
    assert _codes(A.doc(_db(price=1.92), NOW)) == []
    assert "price" in _codes(A.doc(_db(price=1.60), NOW))
    assert _codes(A.doc(_db(n=150, price=1.92, won=lambda i: i % 3 == 0), NOW))[0] == "results"
    assert "results" not in _codes(A.doc(_db(n=60, price=1.92, won=lambda i: i % 3 == 0), NOW))  # prea puține


def test_league_that_lost_the_offer():
    c = _db(price=1.92)
    for i in range(3):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, league_id, status) VALUES (?,?,'h','a',7,'notstarted')", (900 + i, "2026-12-30T18:00:00Z"))
        c.execute("INSERT INTO sb_flags (match_id, sa, observed_at) VALUES (?,1,'2026-12-28T00:00:00Z')", (900 + i,))
    assert A.lost_leagues(c, NOW) == []
    c.execute("UPDATE sb_flags SET sa=0 WHERE match_id>=900")
    d = A.doc(c, NOW)
    assert _codes(d) == ["offer"] and "Liga X" in d["alarms"][0]["text"]
    json.dumps(d)


def test_without_prices_nothing_breaks():
    c = _db(n=5)
    c.execute("DROP TABLE sb_offer_close")
    assert A.doc(c, NOW)["total"]["n"] == 0
