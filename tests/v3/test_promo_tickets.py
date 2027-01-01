import sqlite3
from datetime import date, datetime, timedelta, timezone

import pytest

from betpredict.builder import promo_tickets as P, sa_tickets
from betpredict.publish import notify
from betpredict.settle import settle_all
from betpredict.store import db as DB

NOW, DAY = datetime(2027, 1, 15, 8, tzinfo=timezone.utc), date(2027, 1, 15)
AT, DNB = "2027-01-15T07:30:00Z", "Egal - Pariul se rambursează (DNB)"
WIN = "{} câștigă; Peste 0.5 goluri"


def _db(n=8, price=2.7):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.execute("ALTER TABLE sb_offer ADD COLUMN ref TEXT")
    c.execute("INSERT INTO league (id, name) VALUES (23, 'Superliga')")
    for i in range(1, n + 1):
        h, a, ko = f"Alpha{i}", f"Beta{i}", f"2027-01-{15 + (i - 1) // 2}T{15 + 3 * (i % 2)}:00:00Z"
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, league_id, status, round) VALUES (?,?,?,?,23,'notstarted','Regular season · Matchday 21')", (i, ko, h, a))
        for mn, oc, x in (("Final", "1", 2.6), ("Final", "X", 3.3), ("Final", "2", 2.9), (DNB, h, 1.8), (DNB, a, 2.0), (WIN.format(h), WIN.format(h), price),
                          (f"{h} câștigă; {h} va avea cele mai multe cornere", f"{h} câștigă; {h} va avea cele mai multe cornere", 2.9)):
            c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (?,?,?,?,?)", (i, mn, oc, x, AT))
        for mk, ln, oc, x in (("1x2", 0, "HOME", 2.65), ("1x2", 0, "DRAW", 3.4), ("1x2", 0, "AWAY", 2.95), ("over_under", 2.5, "OVER", 1.95), ("over_under", 2.5, "UNDER", 1.95)):
            c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES (?,'bsd:pinnacle',?,?,'FT',?,?,?)", (i, mk, ln, oc, x, AT))
    c.commit()
    return c


@pytest.fixture(autouse=True)
def no_sa(monkeypatch):
    monkeypatch.setattr(sa_tickets, "pool", lambda *a, **k: [])


def test_one_ticket_per_round_with_promo_rules():
    c = _db()
    r = P.build(c, DAY, NOW)
    assert r["tickets"] == 1 and r["round"] == "etapa 21"
    legs = c.execute("SELECT l.*, m.kickoff_utc FROM ticket_leg l JOIN match m ON m.id=l.match_id").fetchall()
    assert P.MIN_ODDS < r["made"]["odds"] <= P.TOTAL[1]
    assert any(x["market"] == "sb|0" and ";" in x["selection"] for x in legs) and not any("corner" in x["selection"] for x in legs)
    last = c.execute("SELECT MAX(kickoff_utc) FROM match").fetchone()[0]
    assert all(x["kickoff_utc"] < last for x in legs)  # se termină înainte de sfârșitul etapei
    assert P.build(c, DAY, NOW + timedelta(hours=1)) == {"tickets": 0, "have": r["made"]["id"]}


def test_replaced_while_not_started_if_under_minimum():
    c = _db()
    a = P.build(c, DAY, NOW)["made"]["id"]
    mid = c.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (a,)).fetchone()[0]
    c.execute("UPDATE sb_offer SET price=2.4 WHERE match_id=? AND market_name LIKE '%Peste 0.5%'", (mid,))
    b = P.build(c, DAY, NOW)
    assert b["replaced"] == a and c.execute("SELECT status FROM ticket WHERE id=?", (a,)).fetchone()[0] == "replaced"
    c.execute("UPDATE sb_offer SET price=2.0 WHERE market_name LIKE '%;%'")
    assert P.build(c, DAY, NOW + timedelta(days=5))["tickets"] == 0  # etapa s-a terminat


def test_no_ticket_in_break_or_for_postponed_games_or_too_early():
    assert P.build(_db(n=2), DAY, NOW)["tickets"] == 0  # două restanțe nu fac o etapă
    c = _db()
    assert P.build(c, DAY, NOW - timedelta(days=5))["tickets"] == 0
    c.execute("DELETE FROM match")
    d = P.doc(c, NOW)
    assert d["next"] is None and d["now"] is None


def test_doc_settlement_and_notifications():
    c = _db()
    tid = P.build(c, DAY, NOW)["made"]["id"]
    d = P.doc(c, NOW)
    t = d["now"]["ticket"]
    assert t["id"] == tid and "Alpha" in t["legs"][0]["label"] and " + " in t["legs"][0]["label"] and t["round_first"] == d["next"]["first"]
    plan = {"today": None, "days": []}
    assert [x["id"] for x in notify.doc(c, plan, NOW, promo=d)["items"]] == [f"promo-{tid}"]
    c.execute("UPDATE match SET status='finished', ft_home=0, ft_away=1, ht_home=0, ht_away=0")
    c.commit()
    end = NOW + timedelta(days=4)
    settle_all(c, end)
    assert c.execute("UPDATE ticket SET settled_at='2027-01-19T07:00:00Z' WHERE status='lost'").rowcount == 1  # decontarea scrie ora reală
    d = P.doc(c, end)
    assert d["now"]["ticket"]["status"] == "lost" and d["past"][0]["status"] == "lost"
    assert f"promo-free-{tid}" in [x["id"] for x in notify.doc(c, plan, end, promo=d)["items"]]


def test_value_is_mostly_the_free_bet():
    assert 12 < P.value(2.6, 0.97 / 2.6) < 15


def test_rounds_follow_their_number():
    """O restanță jucată chiar înaintea etapei nu intră în ea; etapele de la mijlocul săptămânii nu se lipesc."""
    c = _db()
    c.execute("UPDATE match SET round='Regular season · Matchday 19', kickoff_utc='2027-01-15T12:00:00Z' WHERE id=1")
    r = P.current_round(c, NOW)
    assert r["label"] == "etapa 21" and 1 not in r["ids"] and r["matches"] == 7
    for i in range(1, 9):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, league_id, status, round) VALUES (?,?,?,?,23,'notstarted','Regular season · Matchday 22')",
                  (100 + i, f"2027-01-{19 + i // 5}T18:00:00Z", f"G{i}", f"O{i}"))
    assert P.current_round(c, NOW)["matches"] == 7 and P.current_round(c, NOW + timedelta(days=4))["label"] == "etapa 22"


def test_postponed_leg_replaces_the_ticket_and_free_bet_stays_a_week():
    c = _db()
    a = P.build(c, DAY, NOW)["made"]["id"]
    mid = c.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (a,)).fetchone()[0]
    c.execute("UPDATE match SET status='postponed' WHERE id=?", (mid,))
    b = P.build(c, DAY, NOW)
    d = P.doc(c, NOW)
    assert b["replaced"] == a and d["now"]["replaces"] == a
    it = notify.doc(c, {"today": None, "days": []}, NOW, promo=d)["items"]
    assert it[0]["title"].endswith("alt bilet") and "nu mai pune altul" in it[0]["text"]
    # cel înlocuit pierde la scor: dacă l-ai pus, pariul gratuit e al tău
    c.execute("UPDATE match SET status='finished', ft_home=0, ft_away=2, ht_home=0, ht_away=1, kickoff_utc='2027-01-15T15:00:00Z' WHERE id=?", (mid,))
    f = P.doc(c, NOW + timedelta(days=3))["free_bet"]
    assert f["id"] == a and f["until"] == "2027-01-22T17:00:00Z" and P.doc(c, NOW + timedelta(days=8))["free_bet"] is None
