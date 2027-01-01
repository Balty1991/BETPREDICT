import json
import sqlite3
from datetime import date, datetime, timezone

from betpredict.builder import corner_tickets as C
from betpredict.store import db as DB


def _db(n=120, ko='2026-11-26T18:00:00Z'):
    c = sqlite3.connect(":memory:"); c.row_factory = sqlite3.Row; DB.init_db(c)
    for i in range(1, n + 1):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?, ?, 'h', 'a', 'notstarted')", (i, ko))
        price = 1.36 + (i % 8) * 0.04
        c.execute("INSERT INTO bb_suggestion (match_id, day, legs_json, label, p_joint, fair_odds, min_odds, sb_price, source, created_at) VALUES (?,?,?,?,?,1.43,1.43,?,?,?)",
                  (i, "2026-11-26", json.dumps({"superbet": {"market": "Total goluri & Total cornere", "outcome": "Peste 0.5 & Peste 7.5"}}),
                   "Peste 0.5 goluri; Peste 7.5 cornere", 0.7, price, "superbet", "2026-11-25T00:00:00Z"))
    return c


def test_corners_fixed_composition_extras_and_replacement(monkeypatch):
    assert C.COMP == {"100": 2, "500": 1} and C.DAILY_COMP == {"10": 4, "50": 3}  # 30.12: ca la Robot
    monkeypatch.setattr(C, "TEST_COMP", {})  # subcategoria Test are testul ei
    monkeypatch.setattr(C, "COMP", {"100": 1, "500": 1})
    monkeypatch.setattr(C, "DAILY_COMP", {"10": 2, "50": 3})
    c = _db(200)
    now = datetime(2026, 11, 25, 8, tzinfo=timezone.utc)
    rep = C.build(c, date(2026, 11, 25), now)
    rows = c.execute("SELECT variant, notes, total_odds, target_odds FROM ticket WHERE kind=? AND status='pending'", (C.KIND,)).fetchall()
    main = sorted(r["variant"] for r in rows if not json.loads(r["notes"]).get("extra") and r["variant"] not in C.DAILY_COMP)
    daily = sorted(r["variant"] for r in rows if r["variant"] in C.DAILY_COMP)
    extra = sorted(r["variant"] for r in rows if json.loads(r["notes"]).get("extra"))
    assert main == sorted(v for v, n in C.COMP.items() for _ in range(n))
    assert extra == [] and C.EXTRA_COMP == {}  # 10.12: fără variante în plus noi
    assert daily == ["50"] * C.DAILY_COMP["50"]  # meciurile sunt mâine: niciun bilet de ~10 azi, 3 de ~50 (48 h)
    assert rep["inserted"] == len(main) + len(daily)
    for r in rows:
        assert r["target_odds"] <= r["total_odds"] <= r["target_odds"] * C.SPAN_C
    assert C.build(c, date(2026, 11, 25), now).get("inserted", 0) == 0  # nimic nou cât e componența completă
    c.execute("UPDATE ticket SET status='lost' WHERE id=(SELECT MIN(id) FROM ticket WHERE variant='500' AND notes NOT LIKE '%\"extra\": true%')")
    rep = C.build(c, date(2026, 11, 25), now)
    assert [(m["variant"], m["extra"]) for m in rep["made"]] == [("500", False)]
    s = C.stats_doc(c, now)
    assert s["all"]["n"] == 1 and s["extra"]["pending"] == 0


def test_corners_like_robot_and_big_ones_leave_room_for_the_others():
    from betpredict.builder import match_cap

    c = _db(200, ko='2026-11-25T18:00:00Z')
    today, now = date(2026, 11, 25), datetime(2026, 11, 25, 8, tzinfo=timezone.utc)
    C.build(c, today, now)
    assert sorted(r[0] for r in c.execute("SELECT variant FROM ticket WHERE status='pending'")) == ["10"] * 4 + ["100"] * 2 + ["50"] * 3 + ["500"]
    small = sum(r[0] for r in c.execute("SELECT COUNT(*) FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id WHERE t.variant='10'"))
    every = c.execute("SELECT COUNT(*) FROM ticket_leg").fetchone()[0]
    assert sum(match_cap.load(c, today).uses.values()) == small  # cele de la ~50 în sus nu țin locul altor rubrici
    own = match_cap.load(c, today, corners=True).uses
    assert sum(own.values()) == every and max(own.values()) <= match_cap.MATCH_CAP


def test_corner_daily_tickets_today_and_no_refill_same_day(monkeypatch):
    monkeypatch.setattr(C, "DAILY_COMP", {"10": 2, "50": 3})
    c = _db(60, ko='2026-11-25T18:00:00Z')
    now = datetime(2026, 11, 25, 8, tzinfo=timezone.utc)
    C.build(c, date(2026, 11, 25), now)
    rows = c.execute("SELECT id, variant, total_odds FROM ticket WHERE kind=? AND variant IN ('10','50')", (C.KIND,)).fetchall()
    assert sorted(r["variant"] for r in rows).count("10") >= 1 and sorted(r["variant"] for r in rows).count("50") >= 1
    for r in rows:
        assert C.TIER_TARGET[r["variant"]] <= r["total_odds"] <= C.TIER_TARGET[r["variant"]] * C.SPAN_C
    ten = [set(x[0] for x in c.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (r["id"],))) for r in rows if r["variant"] == "10"]
    for i in range(len(ten)):
        for j in range(i + 1, len(ten)):
            assert len(ten[i] & ten[j]) <= C.DAY_SHARE
    n = len(rows)
    c.execute("UPDATE ticket SET status='lost' WHERE variant IN ('10','50')")
    C.build(c, date(2026, 11, 25), now)
    assert c.execute("SELECT COUNT(*) FROM ticket WHERE variant IN ('10','50')").fetchone()[0] == n  # pe zi, nu se refac


def test_lost_paper_ticket_without_stake_is_not_reclassified_as_won():
    from betpredict.settle import classify_payout, reclassify_settled

    c = _db(3)
    c.execute("INSERT INTO ticket (id, kind, variant, created_by, total_odds, status, payout, created_at) "
              "VALUES (1, 'acca_corners', '5000', 'robot', 5152.7, 'lost', 0.0, '2026-11-21T04:11:00Z')")
    c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, result) VALUES (1, 1, 'bb', 'x', 1.4, 'lost')")
    reclassify_settled(c)
    assert c.execute("SELECT status FROM ticket WHERE id=1").fetchone()[0] == "lost"
    assert classify_payout(0.0, 0.0) == "lost"


def test_corner_pool_keeps_only_half_goal_combo_with_65_or_75_corners():
    c = _db(0)
    labels = {1: "Peste 0.5 goluri; Peste 7.5 cornere", 2: "Peste 0.5 goluri; Peste 6.5 cornere",
              3: "Peste 1.5 goluri; Peste 7.5 cornere", 4: "Peste 1.5 goluri; Peste 6.5 cornere",
              5: "Sub 4.5 goluri; Sub 11.5 cornere", 6: "Peste 0.5 goluri; Peste 8.5 cornere",
              7: "Sub 5.5 goluri; Peste 0.5 goluri; Peste 6.5 cornere"}
    for i, lab in labels.items():
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?, '2026-11-26T18:00:00Z', 'h', 'a', 'notstarted')", (i,))
        c.execute("INSERT INTO bb_suggestion (match_id, day, legs_json, label, p_joint, fair_odds, min_odds, sb_price, source, created_at) VALUES (?,?,?,?,?,1.43,1.43,?,?,?)",
                  (i, "2026-11-26", json.dumps({"superbet": {"market": lab, "outcome": lab}}), lab, 0.7, 1.5, "superbet", "2026-11-25T00:00:00Z"))
    pool = C._pool(c, "2026-11-25T08:00:00", C.LEG_MAX, "2026-12-01T00:00:00")
    assert sorted(p["match_id"] for p in pool) == [1, 2]
    assert {p["match_id"]: p["tier"] for p in pool} == {1: 0, 2: 1}


def test_corner_pool_falls_back_to_offer_when_suggestion_is_other_combo():
    c = _db(0)
    lab = "Peste 1.5 goluri; Peste 7.5 cornere"
    c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (9, '2026-11-26T18:00:00Z', 'h', 'a', 'notstarted')")
    c.execute("INSERT INTO bb_suggestion (match_id, day, legs_json, label, p_joint, fair_odds, min_odds, sb_price, source, created_at) VALUES (?,?,?,?,?,1.43,1.43,?,?,?)",
              (9, "2026-11-26", json.dumps({"superbet": {"market": lab, "outcome": lab}}), lab, 0.6, 1.6, "superbet", "2026-11-25T00:00:00Z"))
    good = "Peste 0.5 goluri; Peste 7.5 cornere"
    c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (9, ?, ?, 1.45, '2026-11-25T07:00:00Z')", (good, good))
    pool = C._pool(c, "2026-11-25T08:00:00", C.LEG_MAX, "2026-12-01T00:00:00")
    assert [(p["match_id"], p["market"], p["odds"]) for p in pool] == [(9, good, 1.45)]


def test_second_division_combo_preferred_at_equal_chance():
    from betpredict.builder.super_tickets import SECOND_DIV

    c = _db(40)
    lg = sorted(SECOND_DIV)[0]
    c.execute("INSERT INTO league (id, name) VALUES (?, 'Ligă secundă')", (lg,))
    c.execute("UPDATE match SET league_id=? WHERE id<=20", (lg,))
    pool = C._pool(c, "2026-11-25T00:00:00", 1.90, "2026-12-02T00:00:00")
    assert {x["match_id"] for x in pool if x["pref"]} == set(range(1, 21))
    import random

    legs = C._build_to(pool, 100.0, (10, 15), {}, [], random.Random(1))
    assert legs and all(x["pref"] for x in legs)  # aceeași șansă: întâi meciurile din ligile secunde
    assert all(x["p"] == 0.7 for x in legs)


def test_corner_test_track_separate_stats(monkeypatch):
    """13.12 (cerut): subcategoria Test la cornere — componență proprie și statistici separate de setul principal."""
    monkeypatch.setattr(C, "TEST_COMP", {"100": 1})
    c = _db(200)
    now = datetime(2026, 11, 25, 8, tzinfo=timezone.utc)
    C.build(c, date(2026, 11, 25), now)
    rows = c.execute("SELECT variant, notes FROM ticket WHERE kind=? AND status='pending' AND variant NOT IN ('10','50')", (C.KIND,)).fetchall()
    test = [r for r in rows if json.loads(r["notes"]).get("test")]
    assert [r["variant"] for r in test] == ["100"]
    total_pending = c.execute("SELECT COUNT(*) FROM ticket WHERE kind=? AND status='pending'", (C.KIND,)).fetchone()[0]
    s = C.stats_doc(c, now)
    assert s["test"]["pending"] == 1
    assert s["all"]["pending"] == total_pending - 1  # biletul de test nu intră în totalul principal


def _ten(c):
    now = datetime(2026, 11, 25, 8, tzinfo=timezone.utc)
    C.build(c, date(2026, 11, 25), now)
    return [[x[0] for x in c.execute("SELECT odds FROM ticket_leg WHERE ticket_id=?", (r[0],))]
            for r in c.execute("SELECT id FROM ticket WHERE kind=? AND variant='10'", (C.KIND,)).fetchall()]


def test_ten_ticket_prefers_bonus_legs_and_falls_back():
    """28.12: biletul de ~10 ia selecții de la 1,42 (toate prind SuperBonusul); dacă nu sunt destule, și de la 1,35."""
    ten = _ten(_db(60, ko='2026-11-25T18:00:00Z'))
    assert ten and all(o >= C.LEG_MIN for t in ten for o in t)
    c = _db(12, ko='2026-11-25T18:00:00Z')
    c.execute("UPDATE bb_suggestion SET sb_price=1.38")
    low = _ten(c)
    assert low and all(o == 1.38 for t in low for o in t)


def _offer(c, mid, label, price, ko="2026-11-25T18:00:00Z"):
    c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, line, price, observed_at) VALUES (?,?,?,'',?,?)", (mid, label, label, price, "2026-11-25T07:00:00Z"))


def test_day_tickets_start_with_goal_band_then_old_combo():
    """2.01.2027: ~10 se face întâi din „Sub X; Peste 0.5; Peste Y cornere” (o linie pe meci, cea mai aproape de 1,35), apoi din combinația veche."""
    c = _db(12, ko='2026-11-25T18:00:00Z')  # meciurile 1–12: doar combinația veche
    for i in range(101, 110):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?, '2026-11-25T18:00:00Z', 'h', 'a', 'notstarted')", (i,))
        _offer(c, i, "Sub 4.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere", 1.36)
        _offer(c, i, "Sub 5.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere", 1.31)
        _offer(c, i, "Sub 2.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere", 1.35)  # linie nemăsurată
        _offer(c, i, "Sub 4.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere; Peste 1.5 cartonașe", 1.35)
    C.build(c, date(2026, 11, 25), datetime(2026, 11, 25, 8, tzinfo=timezone.utc))
    rows = c.execute("SELECT id, notes, total_odds, superb FROM (SELECT id, notes, total_odds, json_extract(notes,'$.superbonus') superb FROM ticket WHERE variant='10' ORDER BY id)").fetchall()
    assert json.loads(rows[0]["notes"])["rule"] == "band" and rows[0]["superb"] == 0 and 10 <= rows[0]["total_odds"] <= 20
    legs = [r[0] for r in c.execute("SELECT selection FROM ticket_leg WHERE ticket_id=?", (rows[0]["id"],))]
    assert set(legs) == {"Sub 4.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere|Sub 4.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere"}
    assert len(rows) > 1 and "rule" not in json.loads(rows[1]["notes"])
    big = c.execute("SELECT COUNT(*) FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id WHERE t.variant!='10' AND l.match_id>100").fetchone()[0]
    assert big == 0  # cote sub pragul SuperBonusului: doar pe biletele de ~10


def test_goal_band_settles_from_score_and_corners():
    sel = "Sub 4.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere|Sub 4.5 goluri; Peste 0.5 goluri; Peste 5.5 cornere"

    def res(h, a, ch, ca):
        return C.combo_result(sel, {"home_name": "h", "away_name": "a", "ht_home": 0, "ht_away": 0, "corners_home": ch, "corners_away": ca}, h, a)

    assert res(2, 1, 4, 2) == "won" and res(2, 1, 3, 2) == "lost" and res(0, 0, 6, 6) == "lost" and res(4, 1, 6, 6) == "lost"
    assert res(2, 1, None, None) is None and res(4, 2, None, None) == "lost"
