import json
import sqlite3
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

from betpredict.builder import week_tickets as W
from betpredict.store import db as DB

NOW, DAY = datetime(2026, 12, 28, 6, 20, tzinfo=timezone.utc), date(2026, 12, 28)


def _db(days=6, per_day=14):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.execute("INSERT INTO league (id, name) VALUES (900, 'Cupa X Cup')")
    mid = 0
    for d in range(days):
        for i in range(per_day):
            mid += 1
            ko = f"2026-12-{29 + d}T15:00:00Z" if d < 3 else f"2027-01-0{d - 2}T15:00:00Z"
            c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, league_id, status) VALUES (?,?,?,?,?,'notstarted')",
                      (mid, ko, f"Gazde{mid}", f"Oaspeti{mid}", None))
            for mk, ln, oc, o in (("1x2", 0, "HOME", 1.44 + i / 500), ("1x2", 0, "DRAW", 5.0), ("1x2", 0, "AWAY", 8.0),
                                  ("over_under", 2.5, "OVER", 1.9), ("over_under", 2.5, "UNDER", 1.95), ("over_under", 1.5, "OVER", 1.25), ("over_under", 1.5, "UNDER", 4.1)):
                c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES (?,'bsd:pinnacle',?,?,'FT',?,?,'2026-12-28T05:00:00Z')",
                          (mid, mk, ln, oc, o))
            # „Final” la prețul Pinnacle (sub prețul corect, prin marjă) și total goluri: câte o piață pentru fiecare interval de cote
            for k, (mn, oc, pr) in enumerate((("Final", "1", 1.43 + i / 500), ("Final", "X", 4.8), ("Final", "2", 7.5), ("Total goluri", "Peste 1.5", 1.25))):
                c.execute("INSERT INTO sb_offer (match_id, market_id, market_name, outcome, line, price, observed_at) VALUES (?,?,?,?,0,?,'2026-12-28T05:30:00Z')",
                          (mid, str(k), mn, oc.replace("1", f"Gazde{mid}") if mn == "x" else oc, pr))
    c.commit()
    return c


def _legs(c, tid):
    return [r[0] for r in c.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (tid,))]


def _patch_teams(monkeypatch):
    from betpredict.builder import market_settle as MS

    monkeypatch.setattr(MS, "teams", lambda raw, home=None: ("Gazde", "Oaspeti"))


def test_always_four_live_and_refill(monkeypatch):
    _patch_teams(monkeypatch)
    c = _db()
    rep = W.build(c, DAY, NOW)
    assert rep["tickets"] == 4, rep
    ts = c.execute("SELECT * FROM ticket ORDER BY id").fetchall()
    assert [(t["kind"], t["variant"], t["created_by"]) for t in ts] == [("acca_week", "w1", "robot"), ("acca_week", "w2", "robot"), ("claude", "week", "claude"), ("acca_week", "w3", "robot")]
    sets = [set(_legs(c, t["id"])) for t in ts]
    assert [len(s) for s in sets] == [11, 14, 14, 21]
    assert all(len(a & b) <= W.MAX_SHARED for i, a in enumerate(sets) for b in sets[:i])
    for t in ts:
        per = [r[0] for r in c.execute("SELECT COUNT(*) FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE ticket_id=? GROUP BY substr(m.kickoff_utc,1,10)", (t["id"],))]
        assert (sorted(per) == [3, 4, 4]) if t["variant"] == "w1" else (max(per) <= W.PER_DAY and len(per) == 6), (t["variant"], per)
    n2 = json.loads(ts[1]["notes"])
    assert json.loads(ts[3]["notes"])["superbonus"] == 0.8
    assert n2["superbonus"] == 0.45 and n2["payout_bonus"] > ts[1]["total_odds"] and json.loads(ts[0]["notes"])["superbonus"] == 0.3
    assert min(r[0] for r in c.execute("SELECT odds FROM ticket_leg")) >= 1.42  # toate intră la SuperBonus
    assert W.build(c, DAY, NOW) == {"tickets": 0, "active": 4}
    # o selecție pierdută: biletul nu mai contează și vine altul; celelalte rămân neatinse
    c.execute("UPDATE ticket_leg SET result='lost' WHERE rowid=(SELECT MIN(rowid) FROM ticket_leg WHERE ticket_id=?)", (ts[2]["id"],))
    rep = W.build(c, DAY, NOW + timedelta(hours=1))
    assert rep["tickets"] == 1 and rep["active"] == 3 and "week" in rep


def test_waits_when_too_few_matches(monkeypatch):
    _patch_teams(monkeypatch)
    c = _db(days=1)  # o singură zi: cel mult 6 meciuri pe zi, deci nu ajung
    rep = W.build(c, DAY, NOW)
    assert rep["tickets"] == 0 and "skipped" in rep["w1"]


def test_upcoming_filters():
    c = _db(days=1, per_day=4)
    c.execute("UPDATE match SET kickoff_utc='2026-12-28T07:00:00Z' WHERE id=1")      # începe prea repede
    c.execute("UPDATE match SET kickoff_utc='2026-12-29T01:00:00Z' WHERE id=2")      # noaptea
    c.execute("UPDATE match SET league_id=900 WHERE id=3")                            # cupă națională
    assert [m.match_id for m in W.upcoming(c, NOW)] == [4]
    c.execute("UPDATE sb_offer SET observed_at='2026-12-27T01:00:00Z'")               # oferta e veche
    assert W.upcoming(c, NOW) == []


def test_assemble_best_price_and_spreads_days():
    def leg(mid, day, q):
        return {"m": SimpleNamespace(match_id=mid, day=day, league_id=mid, kickoff_utc=f"{day}T15:00:00Z"), "q": q}

    legs = [leg(2, "2026-12-28", .97), leg(1, "2026-12-28", .98), leg(3, "2026-12-29", .95), leg(1, "2026-12-28", .94)]
    got = W.assemble(legs, 2)
    assert [(x["m"].match_id, x["q"]) for x in got] == [(1, .98), (3, .95)]  # numărul 1 din fiecare zi, după preț
    assert len(W.assemble(legs, 9, per_day=1)) == 2
    many = [leg(i, "2026-12-28", .9) for i in range(1, 9)]
    assert len(W.assemble(many, 9, others=[{1, 2, 3, 4, 5}], per_day=8)) == 6  # 3 noi + cel mult 3 comune


def test_ticket_json(monkeypatch, tmp_path):
    from betpredict.publish.outputs import ticket_json

    _patch_teams(monkeypatch)
    c = _db()
    W.build(c, DAY, NOW)
    d = ticket_json(c, c.execute("SELECT * FROM ticket WHERE variant='w2'").fetchone())
    assert d["bucket"] == "7 zile" and d["variant_label"] == "7 zile · SuperBonus" and not d["below_label"]
    ko = [x["kickoff_utc"] for x in d["legs"]]
    assert ko == sorted(ko) and all(x["reasons"] and x["label"].startswith("Câștigă") for x in d["legs"])
