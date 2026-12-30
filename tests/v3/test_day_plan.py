"""„Ce joc azi” salvat zilnic și anunțurile pentru telefon."""
import json
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from betpredict.publish import day_plan as P, notify as N
from betpredict.store import db as DB

NOW = datetime(2026, 12, 29, 6, 30, tzinfo=timezone.utc)  # marți, 08:30 la București


@pytest.fixture()
def conn():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    for i in range(1, 60):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?,?,?,?,'notstarted')",
                  (i, (NOW + timedelta(hours=6 + i % 5)).strftime("%Y-%m-%dT%H:%M:%SZ"), f"G{i}", f"O{i}"))
    return c


def ticket(c, kind, variant, target, matches, odds, bonus=0.0, created=None, p=0.1):
    total = odds ** len(matches)
    tid = c.execute("""INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
                       VALUES (?,?,'robot',?,?,?,0,1,'pending',?,?,'2026-12-29')""",
                    (kind, variant, target, round(total, 2), p, (created or NOW - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ"), json.dumps({"superbonus": bonus}))).lastrowid
    for m in matches:
        c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, odds_source) VALUES (?,?,'1x2|0','HOME',?,'superbet')", (tid, m, odds))
    return tid


def settle(c, tid, status, at, lost=None):
    c.execute("UPDATE ticket SET status=?, settled_at=? WHERE id=?", (status, at.strftime("%Y-%m-%dT%H:%M:%SZ"), tid))
    c.execute("UPDATE ticket_leg SET result=CASE WHEN match_id=? THEN 'lost' ELSE 'won' END WHERE ticket_id=?", (lost, tid))


def test_plan_is_saved_once_in_the_morning_and_measured(conn):
    a = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    b = ticket(conn, "acca_r2", "r2_10", 10, [5, 6, 7, 8], 1.8, 0.04)
    ticket(conn, "acca_super", "s10", 10, [1, 9, 10, 11], 1.8, 0.04)       # meci comun cu primul
    ticket(conn, "acca_super", "r43", 2, [12, 13], 1.4)                    # oprit
    ticket(conn, "acca_corners", "100", 100, list(range(20, 33)), 1.43)    # sub prag: 13 selecții fără bonus
    assert P.save(conn, NOW - timedelta(hours=1)) is None                  # 07:30: prea devreme
    assert P.save(conn, NOW) == 2
    ticket(conn, "acca_sa", "sa10", 10, [14, 15, 16, 17], 1.8, 0.04)
    assert P.save(conn, NOW + timedelta(hours=1)) is None                  # planul nu se mai schimbă
    d = P.doc(conn, NOW)
    assert [x["id"] for x in d["today"]] == [a, b] and [x["lei"] for x in d["today"]] == [3, 3] and d["total"]["pending"] == 2
    settle(conn, a, "won", NOW + timedelta(hours=9))
    settle(conn, b, "lost", NOW + timedelta(hours=9), lost=6)
    t = P.doc(conn, NOW + timedelta(hours=10))["total"]
    assert (t["n"], t["won"], t["lei"]) == (2, 1, 6) and t["back"] == pytest.approx(3 * (1.8 ** 4 + 0.04 * (1.8 ** 4 - 1)), abs=0.05)


def test_plan_respects_the_week_budget_and_matches_in_play(conn):
    P.ensure(conn)
    old = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    conn.execute("INSERT INTO plan_day VALUES ('2026-12-28','x')")
    conn.execute("INSERT INTO plan_ticket VALUES ('2026-12-28',?,0,46,1,0.1,10,1)", (old,))
    ticket(conn, "acca_r2", "r2_10", 10, [4, 5, 6, 7], 1.8, 0.04)          # are un meci cu biletul de ieri, încă în joc
    ticket(conn, "acca_r2", "r2_10", 10, [8, 9, 10, 11], 1.8, 0.04)
    ticket(conn, "acca_r2", "r2_10", 10, [12, 13, 14, 15], 1.8, 0.04)      # mai e 1 leu din săptămână
    assert P.save(conn, NOW) == 1


def test_announcements(conn):
    a = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    b = ticket(conn, "acca_r2", "r2_10", 10, [5, 6, 7, 8], 1.8, 0.04)
    c_ = ticket(conn, "acca_super", "s50", 50, [20, 21, 22, 23, 24, 25, 26], 1.75)
    P.save(conn, NOW)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, NOW), NOW)["items"]}
    plan = items["plan-2026-12-29"]
    assert plan["title"].startswith("Ce joc azi: ") and plan["ch"] == "daily" and plan["lines"][0] == "SuperAvantaj ~10 · cota 10,50 · 3 lei"
    new = ticket(conn, "acca_sa", "sa50", 50, [30, 31, 32, 33, 34, 35, 36], 1.75, 0.1, created=NOW + timedelta(hours=1))
    later = NOW + timedelta(hours=2)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, later), later)["items"]}
    assert items[f"new-{new}"]["ch"] == "tickets_new" and not any(k.startswith("won") for k in items)
    night = NOW + timedelta(hours=14)
    settle(conn, a, "won", night)
    settle(conn, b, "lost", night, lost=6)
    other = ticket(conn, "acca_super", "s10", 10, [40, 41, 42, 43], 1.8)
    settle(conn, other, "lost", night, lost=41)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, night), night)["items"]}
    assert items[f"won-{a}"]["title"] == "Bilet câștigat: SuperAvantaj ~10" and "A căzut G6 – O6" in items[f"lost-{b}"]["text"]
    assert f"lost-{other}" not in items and "plan-2026-12-29" not in items  # pierdutele din afara planului tac; planul a început
    conn.execute("UPDATE ticket_leg SET result='won' WHERE ticket_id=? AND match_id!=26", (c_,))
    near = NOW + timedelta(hours=6)
    assert N.doc(conn, P.doc(conn, near), near)["items"][-1]["id"] == f"one-{c_}"
    assert not [i for i in N.doc(conn, P.doc(conn, night + timedelta(days=2)), night + timedelta(days=2))["items"]]


def test_announcements_carry_the_tier_and_its_group(conn):
    """„Câte bilete vrei” se aplică în telefon: serverul trimite treapta, biletele care împart locurile și din ce se alege planul."""
    a, b, c_ = (ticket(conn, "acca_super", "s10", 10, [k, k + 1, k + 2, k + 3], 1.8, 0.04) for k in (1, 5, 9))
    old, big = (ticket(conn, "acca_corners", v, 100, [k, k + 1, k + 2, k + 3], 3.2) for v, k in (("100", 20), ("1000", 24)))
    big2 = ticket(conn, "acca_corners", "500", 500, [28, 29, 30, 31], 4.8)
    P.save(conn, NOW)
    plan = next(i for i in N.doc(conn, P.doc(conn, NOW), NOW)["items"] if i["id"].startswith("plan-"))
    assert {x["tid"] for x in plan["pool"][:3]} == {a, b, c_} and plan["slots"] == [3, 1, 1] and plan["left"] == P.DAY_CAP
    assert plan["pool"][0]["tier"] == "acca_super:s10" and plan["pool"][0]["group"] == [a, b, c_] and plan["pool"][0]["m"] == [1, 2, 3, 4]
    assert plan["pool"][0]["line"] == plan["lines"][0] and [x["line"] for x in plan["pool"][:3]] == plan["lines"][:3]
    night = NOW + timedelta(hours=14)
    settle(conn, a, "lost", night, lost=1)
    settle(conn, old, "lost", night, lost=20)
    settle(conn, big, "won", night)
    late = ticket(conn, "acca_corners", "500", 500, [32, 33, 34, 35], 4.8, created=night + timedelta(minutes=5))
    now = night + timedelta(hours=1)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, now), now)["items"]}
    # pe zi se numără și cele terminate; „în joc deodată” doar cele neterminate când s-a decis biletul
    assert items[f"lost-{a}"]["group"] == [a, b, c_] and (items[f"won-{big}"]["tier"], items[f"won-{big}"]["group"]) == ("acca_corners:500", [big, big2])
    row = conn.execute("SELECT * FROM ticket WHERE id=?", (late,)).fetchone()
    assert N.Groups(conn, now.strftime("%Y-%m-%dT%H:%M:%SZ")).of(row)["group"] == [big2, late]
    trial = {"id": 9, "kind": "acca_super", "variant": "s100", "notes": '{"test": true}'}
    assert N.Groups(conn, "2026-12-30T00:00:00Z").of(trial) == {"tid": 9, "tier": "acca_super:s100", "test": True}
    assert N.tier({"kind": "pyramid", "variant": "psa", "notes": None}) is None


def test_tiers_match_the_app():
    import re
    from pathlib import Path

    src = (Path(__file__).parents[2] / "frontend/src/lib/counts.ts").read_text(encoding="utf-8")
    got = {f"{kind}:{v}": day == "true" for kind, body in re.findall(r"tiers\('(\w+)', (\[\[.*?\]\])\)", src) for v, day in re.findall(r"\['(\w+)', '[^']*', \d+, (true|false)", body)}
    assert got == N.TIERS


def test_label_of_a_combination_is_readable():
    lab = "bb Peste 0.5 goluri; Peste 7.5 cornere|Peste 0.5 goluri; Peste 7.5 cornere"
    assert N._label({"label": lab}) == "Peste 0.5 goluri + Peste 7.5 cornere" and N._label({"label": "1"}) == "1"
