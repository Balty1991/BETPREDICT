import sqlite3
from datetime import datetime, timezone

from betpredict.builder import claude_markets as CM
from betpredict.publish import best_pick as B
from betpredict.store import db as DB

NOW, AT = datetime(2027, 1, 2, 8, tzinfo=timezone.utc), "2027-01-02T07:00:00Z"
DNB = "Egal - Pariul se rambursează (DNB)"
OFFER = {("Final", "1"): 2.0, ("Final", "X"): 3.4, ("Final", "2"): 3.7, (DNB, "Alpha"): 1.42, (DNB, "Beta"): 2.6, ("Total goluri", "Peste 2.5"): 1.9,
         ("Total goluri", "Sub 2.5"): 1.85, ("Total goluri", "Peste 1.5"): 1.30, ("Total goluri", "Sub 1.5"): 3.3, ("Șansă dublă", "1X"): 1.49,
         ("Interval goluri", "1-4"): 1.25, ("Interval goluri", "2-5"): 1.42}


def _db(pin=True):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.execute("ALTER TABLE sb_offer ADD COLUMN ref TEXT")  # ca în ingest/superbet.py
    c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (1,'2027-01-02T18:00:00Z','Alpha','Beta','notstarted')")
    for (mn, oc), x in OFFER.items():
        c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (1,?,?,?,?)", (mn, oc, x, AT))
    for mk, ln, oc, x in ((("1x2", 0, "HOME", 2.05), ("1x2", 0, "DRAW", 3.5), ("1x2", 0, "AWAY", 3.9), ("over_under", 2.5, "OVER", 1.95),
                           ("over_under", 2.5, "UNDER", 1.95)) if pin else ()):
        c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES (1,'bsd:pinnacle',?,?,'FT',?,?,?)", (mk, ln, oc, x, AT))
    c.commit()
    return c


def _day():
    return [{"id": 1, "status": "notstarted", "home": {"name": "Alpha"}, "away": {"name": "Beta"}, "predictions": []}]


def test_best_priced_market_in_range_and_result():
    c = _db()
    assert B.update(c, NOW) == {"picked": 1, "removed": 0, "settled": 0}
    r = c.execute("SELECT * FROM best_pick").fetchone()
    assert r["key"] == "SB:Interval goluri|2-5" and B.ODDS[0] <= r["odds"] < B.ODDS[1] and 0.65 < r["p"] < 0.8  # nu DNB (rambursare), nu șansă dublă
    day = _day()
    B.attach(c, day)
    assert day[0]["best_pick"]["label"] == "2–5 goluri în meci" and "same_id" not in day[0]["best_pick"] and day[0]["best_pick"]["sb_pick"]["outcome"] == "2-5"
    c.execute("UPDATE match SET status='finished', ft_home=2, ft_away=1, ht_home=1, ht_away=0")
    late = datetime(2027, 1, 2, 21, tzinfo=timezone.utc)
    assert B.update(c, late) == {"picked": 0, "removed": 0, "settled": 1}
    assert B.doc(c)["all"] == {"n": 1, "won": 1, "odds": 1.42, "back": 1.42}


def test_choice_is_kept_until_clearly_worse():
    c = _db()
    B.update(c, NOW)
    span = ("2026-12-31T08:00:00Z", "2027-01-02T08:00:00Z")
    q, p14 = c.execute("SELECT q FROM best_pick").fetchone()[0], CM.price_pick(c, 1, "SB:Interval goluri|1-4", *span)["p"]
    c.execute("UPDATE sb_offer SET price=? WHERE outcome='1-4'", ((q + 0.004) / p14,))  # puțin mai bun: nu schimbă alegerea
    B.update(c, NOW)
    first = c.execute("SELECT key FROM best_pick").fetchone()[0]
    c.execute("UPDATE sb_offer SET price=1.49 WHERE outcome='1-4'")
    B.update(c, NOW)
    assert first == "SB:Interval goluri|2-5" and c.execute("SELECT key FROM best_pick").fetchone()[0] == "SB:Interval goluri|1-4"


def test_without_pinnacle_the_old_pick_stays():
    c = _db(pin=False)
    assert B.update(c, NOW)["picked"] == 0
    day = _day()
    B.attach(c, day)
    assert "best_pick" not in day[0]


def test_same_bet_is_recognised():
    preds = [{"id": 7, "market": "over_under", "line": 1.5, "selection": "OVER"}, {"id": 8, "market": "btts", "line": None, "selection": "YES"}]
    assert B._same("SB:Total goluri|Peste 1.5", preds) == 7 and B._same("SB:Ambele echipe marchează (GG)|Da", preds) == 8
    assert B._same("SB:Total goluri|Sub 1.5", preds) is None and B._same("SB:Interval goluri|2-5", preds) is None


def test_plain_wording():
    f = lambda k: B.plain("SB:" + k, "Alpha", "Beta")  # noqa: E731
    assert f("1X2 & Interval goluri|2 & 2-6") == "Câștigă Beta și 2–6 goluri în meci"
    assert f("Total goluri prima repriză & Total goluri|Peste 0.5 & Peste 1.5") == "Peste 0,5 goluri în prima repriză și peste 1,5 goluri în meci"
    # echipa e pentru amândouă reprizele, ca în market_settle
    assert f("Total goluri prima repriză & Total goluri a doua repriză {A}|Sub 2.5 & Sub 0.5") == "Beta: sub 2,5 goluri în prima repriză și sub 0,5 în a doua"
    assert f("GG sau Peste 2.5 goluri|Da") == "Ambele marchează sau peste 2,5 goluri" and f("Ceva nou|Da") is None


def test_top_is_frozen_at_kickoff():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.execute("ALTER TABLE sb_offer ADD COLUMN ref TEXT")
    B.ensure(c)
    for i in range(1, 31):  # 30 de meciuri, la ore diferite; primele 15 încep înainte de 12:00 UTC
        ko = f"2027-01-02T{10 if i <= 15 else 18}:{i:02d}:00Z"
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?,?,?,?,'notstarted')", (i, ko, f"H{i}", f"A{i}"))
        c.execute("INSERT INTO best_pick (match_id, day, kickoff_utc, key, odds, p, q, updated_at) VALUES (?,'2027-01-02',?,'SB:Interval goluri|2-5',1.4,0.7,?,?)",
                  (i, ko, 0.90 + (i % 15) / 1000, AT))
    top = lambda: {r[0] for r in c.execute("SELECT match_id FROM best_pick WHERE top=1")}  # noqa: E731
    B.rank_top(c, "2027-01-02T08:00:00Z")
    first = top()
    assert len(first) == B.TOP_N and 14 in first and 29 in first
    c.execute("UPDATE best_pick SET q=0.99 WHERE match_id IN (1, 16)")  # unul început, unul nu
    B.rank_top(c, "2027-01-02T12:00:00Z")
    assert len(top()) == B.TOP_N and {i for i in top() if i <= 15} == {i for i in first if i <= 15} and 16 in top()
    d = B.top_doc(c, datetime(2027, 1, 2, 12, tzinfo=timezone.utc))["days"]["2027-01-02"]
    assert len(d) == B.TOP_N and d[0]["match_id"] == 16 and d[0]["label"] == "2–5 goluri în meci" and d[0]["market"] == "sb"
