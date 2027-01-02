"""„Ce joc azi” salvat zilnic și anunțurile pentru telefon."""
import json
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from betpredict.publish import day_plan as P, notify as N
from betpredict.store import db as DB

NOW = datetime(2026, 12, 29, 6, 30, tzinfo=timezone.utc)  # marți, 08:30 la București


@pytest.fixture()
def conn(monkeypatch):
    monkeypatch.setattr(P, "SINCE", "2026-12-29")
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
                    (kind, variant, target, round(total, 2), p, (created or NOW - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ"), json.dumps({"superbonus": bonus, "payout_bonus": round(total + bonus * (total - 1), 2)}))).lastrowid
    for m in matches:
        c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, odds_source) VALUES (?,?,'1x2|0','HOME',?,'superbet')", (tid, m, odds))
    return tid


def settle(c, tid, status, at, lost=None):
    c.execute("UPDATE ticket SET status=?, settled_at=? WHERE id=?", (status, at.strftime("%Y-%m-%dT%H:%M:%SZ"), tid))
    c.execute("UPDATE ticket_leg SET result=CASE WHEN match_id=? THEN 'lost' ELSE 'won' END WHERE ticket_id=?", (lost, tid))


def test_list_is_filled_once_per_role_and_measured_against_all_tickets(conn):
    a = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    b = ticket(conn, "claude", "e10", 10, [5, 6, 7, 8], 1.8, 0.0)           # al doilea de ~10: valorează mai puțin
    r = ticket(conn, "acca_super", "s10", 10, [9, 10, 11, 12], 1.8, 0.04)   # Robotul nu intră în listă
    f = ticket(conn, "acca_sa", "sa50", 50, [1, 2, 13, 14, 15, 16], 1.95, 0.1)   # două meciuri comune cu cel de ~10
    assert P.save(conn, NOW - timedelta(hours=11)) is None                  # 21:30: lista zilei s-a încheiat
    assert P.save(conn, NOW) == 1
    g = ticket(conn, "acca_sa", "sa50", 50, [1, 13, 14, 15, 16, 17], 1.95, 0.1)
    assert P.save(conn, NOW + timedelta(hours=1)) == 1 and P.save(conn, NOW + timedelta(hours=2)) == 0   # se completează doar ce lipsea
    d = P.doc(conn, NOW)
    assert [(x["id"], x["role"], x["lei"]) for x in d["today"]] == [(a, "zece", 3), (g, "cincizeci", 2)] and d["week_lei"] == 5
    assert [x["ticket"]["id"] for x in d["live"]] == [a, g] and "reasons" not in d["live"][0]["ticket"]
    settle(conn, a, "won", NOW + timedelta(hours=9))
    for x in (b, r, f):
        settle(conn, x, "lost", NOW + timedelta(hours=9), lost=conn.execute("SELECT MIN(match_id) FROM ticket_leg WHERE ticket_id=?", (x,)).fetchone()[0])
    d = P.doc(conn, NOW + timedelta(hours=10))
    t, o = d["total"], d["old"]
    won = 1.8 ** 4 + 0.04 * (1.8 ** 4 - 1)
    assert (t["made"], t["n"], t["won"], t["lei"], t["pending"]) == (2, 1, 1, 3, 1) and t["back"] == pytest.approx(3 * won, abs=0.05)
    assert (o["made"], o["n"], o["won"], o["lei"]) == (5, 4, 1, 8) and o["back"] == pytest.approx(2 * won, abs=0.05)
    assert d["chart"] == [{"day": "2026-12-29", "list": round(t["back"] - 3, 2), "old": round(o["back"] - 8, 2)}]
    assert next(x for x in d["roles"] if x["role"] == "zece")["won"] == 1


def test_two_big_wins_and_one_of_each_always_in_play(conn):
    def at(day): return NOW + timedelta(days=day)
    conn.execute("UPDATE match SET kickoff_utc='2027-01-20T18:00:00Z'")
    ticket(conn, "acca_week", "w3", 5000, list(range(1, 22)), 1.5, 0.8)    # big win-ul de 4.000+ nu mai intră în listă
    a = ticket(conn, "acca_week", "w5", 1200, list(range(1, 13)), 1.8, 0.35)
    b = ticket(conn, "acca_week", "w4", 1500, list(range(18, 38)), 1.44, 0.75)
    ticket(conn, "acca_sa", "sa50", 50, [1, 2, 3, 4, 5, 6], 1.95, 0.1)       # meciurile comune cu un big win nu contează
    x = ticket(conn, "claude", "e100", 100, [7, 8, 9, 10, 11, 12], 2.15, 0.4)
    ticket(conn, "claude", "week", 300, [38, 39, 40, 41, 42, 43, 44, 45], 2.05, 0.6)
    ticket(conn, "acca_week", "w2", 300, [46, 47, 48, 49, 50, 51, 52, 53], 2.05, 0.6)
    roles = lambda: [r[0] for r in conn.execute("SELECT role FROM list_ticket ORDER BY rowid")]  # noqa: E731
    assert P.save(conn, at(0)) == 6 and sorted(roles()) == ["big1", "big2", "cincizeci", "suta", "tun", "tun2"]
    ticket(conn, "acca_sa", "sa100", 100, [8, 9, 10, 11, 12, 59], 2.15, 0.1)
    c_ = ticket(conn, "acca_week", "w5", 1200, [*range(18, 31)], 1.8, 0.35)    # 13 meciuri comune cu celălalt big win
    assert P.save(conn, at(1)) == 0                                          # toate locurile sunt ocupate
    for t, m in ((x, 7), (a, 1)):
        conn.execute("UPDATE ticket_leg SET result='lost' WHERE ticket_id=? AND match_id=?", (t, m))
    assert P.save(conn, at(1)) == 1 and roles().count("suta") == 2           # pierdut → altul, chiar în aceeași zi
    conn.execute("UPDATE ticket_leg SET result='lost' WHERE ticket_id=? AND match_id=18", (b,))
    assert P.save(conn, at(1)) == 1 and conn.execute("SELECT role FROM list_ticket WHERE ticket_id=?", (c_,)).fetchone()[0] == "big2"


def test_every_section_competes_and_the_best_value_wins(conn):
    """Pe fiecare loc câștigă biletul care valorează cel mai mult, din orice rubrică; următorul rămâne în rezervă."""
    conn.execute("UPDATE match SET kickoff_utc='2026-12-30T18:00:00Z'")
    ticket(conn, "claude", "e100", 100, [1, 2, 3, 4, 5, 6], 2.15, 0.9)
    week = ticket(conn, "claude", "week", 300, [7, 8, 9, 10, 11, 12, 13, 14], 2.05, 0.9)
    ticket(conn, "acca_week", "w2", 300, [15, 16, 17, 18, 19, 20, 21, 22], 2.05, 0.8)
    robot = ticket(conn, "acca_super", "s100", 100, [23, 24, 25, 26, 27, 28], 2.15, 0.95)
    b = ticket(conn, "acca_sa", "sa400", 400, [30, 31, 32, 33, 34, 35, 36, 37, 38], 1.95, 0.2)
    got = {x["role"]: x["t"]["id"] for x in P.choose(P.ticket_docs(conn), NOW)}
    assert got == {"suta": robot, "tun": b, "tun2": week}
    assert P.save(conn, NOW) == 3
    more = {x["role"]: x["ticket"]["kind"] for x in P.doc(conn, NOW)["more"]}
    assert more == {"suta": "claude", "tun": "acca_week"} and P.doc(conn, NOW)["week_lei"] == 6   # rezerva nu intră în buget


def test_value_uses_the_fair_price_of_each_leg_when_known(conn):
    from betpredict.publish import leg_value as V

    t = {"kind": "claude", "superbonus": 0.0, "legs": [{"match_id": i, "market": "1x2", "selection": "HOME", "odds": 1.8} for i in (1, 2)]}
    assert P.value(t) == pytest.approx(0.935 ** 2)
    t["legs"][0]["q"] = 1.0
    assert P.value(t) == pytest.approx(0.935)
    assert V.shrink(0.5) == V.shrink(0.88) < V.shrink(0.95) < V.shrink(1.0) <= V.TOP == V.shrink(2.0)
    leg = {"match_id": 1, "market": "1x2", "line": None, "selection": "HOME", "odds": 2.0}
    assert V.leg_q(conn, leg, NOW) is None                                    # fără preț Pinnacle: treptele după cotă
    at = (NOW - timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    for mk, ln, oc, x in (("1x2", 0, "HOME", 1.95), ("1x2", 0, "DRAW", 3.6), ("1x2", 0, "AWAY", 4.2), ("over_under", 2.5, "OVER", 1.9), ("over_under", 2.5, "UNDER", 1.95)):
        conn.execute("INSERT INTO odds_snapshot (match_id, source, market, period, line, outcome, decimal, observed_at) VALUES (1,'bsd:pinnacle',?,'FT',?,?,?,?)", (mk, ln, oc, x, at))
    q, sa = V.leg_q(conn, leg, NOW), V.leg_q(conn, {**leg, "sa": True}, NOW)
    assert 0.93 < q < sa <= V.TOP and V.leg_q(conn, {**leg, "odds": 1.9}, NOW) < q
    assert V.leg_q(conn, {**leg, "market": "sb", "selection": "SB:Total cornere|Peste 7.5"}, NOW) == V.CORNERS
    assert V.leg_q(conn, {**leg, "result": "won"}, NOW) is None


def test_list_is_ready_at_midnight_with_tickets_still_good_in_the_morning(conn):
    night = datetime(2026, 12, 28, 22, 20, tzinfo=timezone.utc)   # marți, 00:20 la București
    conn.execute("UPDATE match SET kickoff_utc='2026-12-29T03:00:00Z' WHERE id=5")
    ticket(conn, "claude", "e10", 10, [5, 6, 7, 8], 1.8, 0.9, created=night - timedelta(minutes=9))   # începe la 05:00: dimineața nu se mai poate pune
    d = P.doc(conn, night) if P.save(conn, night) == 0 else None
    assert d and d["day"] == "2026-12-29" and not N.doc(conn, d, night)["items"]   # „nimic nou” nu se spune noaptea
    a = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04, created=night)
    later = night + timedelta(hours=6)
    b_ = ticket(conn, "acca_r2", "r2_20", 50, [30, 31, 32, 33, 34, 35, 36], 1.75, 0.6, created=later - timedelta(minutes=5))
    assert P.save(conn, later) == 1
    ids = {i["id"] for i in N.doc(conn, P.doc(conn, later), later)["items"]}
    assert f"add-{a}" in ids and f"new-{b_}" not in ids   # biletele făcute până la 8 nu sunt „bilete noi”


def test_week_budget_stops_the_list(conn):
    ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    row = P.ticket_docs(conn)
    full = [{"day": "2026-12-28", "role": "big", "lei": P.BUDGET - 2, "live": False, "ids": set()}]
    assert len(P.choose(row, NOW)) == 1 and not P.choose(row, NOW, full)


def test_announcements(conn):
    a = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    b = ticket(conn, "claude", "week", 300, [5, 6, 7, 8, 9, 10, 11, 12], 2.05, 0.6)
    c_ = ticket(conn, "acca_super", "s50", 50, [20, 21, 22, 23, 24, 25, 26], 1.75)
    P.save(conn, NOW)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, NOW), NOW)["items"]}
    plan = items["plan-2026-12-29"]
    assert plan["title"] == "Ce joc azi: 2 bilete, 5 lei" and plan["ch"] == "daily" and plan["lines"] == ["SuperAvantaj ~10 · cota 10,50 · 3 lei", "Claude pe 7 zile · cota 312 · 2 lei"]
    assert plan["text"].startswith("Primul, de pus până la ")
    new = ticket(conn, "acca_r2", "r2_50", 50, [30, 31, 32, 33, 34, 35, 36], 1.75, 0.6, created=NOW + timedelta(hours=1))
    add = ticket(conn, "acca_sa", "sa50", 50, [37, 38, 39, 44, 45, 46, 47], 1.75, 0.1, created=NOW + timedelta(hours=1))
    later = NOW + timedelta(hours=2)
    P.save(conn, later)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, later), later)["items"]}
    assert items[f"new-{new}"]["ch"] == "tickets_new" and items[f"add-{add}"]["ch"] == "daily" and f"new-{add}" not in items and not any(k.startswith("won") for k in items)
    night = NOW + timedelta(hours=14)
    settle(conn, a, "won", night)
    settle(conn, b, "lost", night, lost=6)
    settle(conn, add, "void", night)
    other = ticket(conn, "acca_super", "s10", 10, [40, 41, 42, 43], 1.8)
    settle(conn, other, "lost", night, lost=41)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, night), night)["items"]}
    assert items[f"won-{a}"]["title"] == "Bilet câștigat: SuperAvantaj ~10" and "A căzut G6 – O6" in items[f"lost-{b}"]["text"]
    assert f"lost-{other}" not in items and "plan-2026-12-29" not in items  # pierdutele din afara planului tac; planul a început
    conn.execute("UPDATE ticket_leg SET result='won' WHERE ticket_id=? AND match_id!=26", (c_,))
    near = NOW + timedelta(hours=6)
    one = N.doc(conn, P.doc(conn, near), near)["items"][-1]
    assert one["id"] == f"one-{c_}" and one["tid"] == c_ and one["other"] is True  # din afara listei: telefonul îl arată doar dacă e pus
    assert "other" not in items[f"won-{a}"] and items[f"won-{a}"]["tid"] == a
    assert not [i for i in N.doc(conn, P.doc(conn, night + timedelta(days=2)), night + timedelta(days=2))["items"]]


def test_plan_announcement_keeps_what_can_still_be_played(conn):
    """Când începe primul bilet, anunțul rămâne cu celelalte; completările de peste zi nu se repetă în anunțul de dimineață."""
    conn.execute("UPDATE match SET kickoff_utc='2026-12-29T14:00:00Z' WHERE id<5")
    conn.execute("UPDATE match SET kickoff_utc='2026-12-29T18:00:00Z' WHERE id BETWEEN 5 AND 12")
    conn.execute("UPDATE match SET kickoff_utc='2026-12-30T19:00:00Z' WHERE id>12")
    ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    ticket(conn, "claude", "week", 300, [5, 6, 7, 8, 9, 10, 11, 12], 2.05, 0.6)
    P.save(conn, NOW)
    later = NOW + timedelta(hours=1)
    ticket(conn, "acca_sa", "sa50", 50, [13, 14, 15, 16, 17, 18, 19], 1.75, 0.1, created=later)
    x = ticket(conn, "acca_sa", "sa100", 100, [20, 21, 22, 23, 24, 25, 26], 1.95, 0.1, created=later)
    P.save(conn, later)
    at = NOW + timedelta(hours=8)  # 16:30, primul bilet a început
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, at), at)["items"] if i["ch"] == "daily"}
    assert set(items) == {"plan-2026-12-29", f"add-{x}"}
    p, a = items["plan-2026-12-29"], items[f"add-{x}"]
    assert p["title"] == "Ce joc azi: 1 bilet, 2 lei" and p["until"] == "2026-12-29T18:00:00Z" and p["text"] == "Primul, de pus până la 20:00."
    assert a["title"] == "Ce joc azi, încă 2 bilete, 4 lei" and a["text"] == "Primul, de pus până mâine la 21:00." and "pool" not in a


def test_announcements_carry_the_tier_and_its_group(conn):
    """„Câte bilete vrei” se aplică în telefon: serverul trimite treapta și biletele care împart locurile. Lista zilei e fixă."""
    a, b, c_ = (ticket(conn, "acca_super", "s10", 10, [k, k + 1, k + 2, k + 3], 1.8, 0.04) for k in (1, 5, 9))
    old, big = (ticket(conn, "acca_corners", v, 100, [k, k + 1, k + 2, k + 3], 3.2) for v, k in (("100", 20), ("1000", 24)))
    big2 = ticket(conn, "acca_corners", "500", 500, [28, 29, 30, 31], 4.8)
    ticket(conn, "acca_sa", "sa10", 10, [40, 41, 42, 43], 1.8, 0.04)
    P.save(conn, NOW)
    plan = next(i for i in N.doc(conn, P.doc(conn, NOW), NOW)["items"] if i["id"].startswith("plan-"))
    # telefonul reface planul din „pool” când e limitată vreo cotă: trebuie să iasă aceeași listă
    assert [x["line"] for x in plan["pool"]] == plan["lines"] and plan["slots"] == [1] and plan["left"] == 3 and "tier" not in plan["pool"][0] and plan["pool"][0]["m"] == []
    night = NOW + timedelta(hours=14)
    settle(conn, a, "won", night)
    settle(conn, old, "lost", night, lost=20)
    settle(conn, big, "won", night)
    late = ticket(conn, "acca_corners", "500", 500, [32, 33, 34, 35], 4.8, created=night + timedelta(minutes=5))
    now = night + timedelta(hours=1)
    items = {i["id"]: i for i in N.doc(conn, P.doc(conn, now), now)["items"]}
    # pe zi se numără și cele terminate; „în joc deodată” doar cele neterminate când s-a decis biletul
    assert items[f"won-{a}"]["group"] == [a, b, c_] and (items[f"won-{big}"]["tier"], items[f"won-{big}"]["group"]) == ("acca_corners:500", [big, big2])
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


def test_daily_ticket_keeps_its_money_until_sunday(conn):
    tun = ticket(conn, "claude", "week", 300, [5, 6, 7, 8, 9, 10, 11, 12], 2.05, 0.6)
    ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    docs = P.ticket_docs(conn)
    full = [{"day": "2026-12-28", "role": "x", "lei": P.BUDGET - 19, "live": False, "ids": set()}]   # marți: 19 lei rămași, 18 sunt ai biletului zilnic
    assert [x["role"] for x in P.choose(docs, NOW, full)] == ["zece"]
    full[0]["lei"] -= 1
    assert [x["role"] for x in P.choose(docs, NOW, full)] == ["zece", "tun"] and tun
    spent = {"day": "2026-12-29", "saved_at": "2026-12-29T06:30:00Z", "today": [], "days": [], "budget": 65, "week_lei": 65}
    assert "cei 65 lei ai săptămânii" in N.doc(conn, spent, NOW)["items"][0]["text"]


def test_postponed_match_takes_the_ticket_out(conn):
    from betpredict.publish.outputs import ticket_json

    t = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    conn.execute("UPDATE match SET status='postponed' WHERE id=2")
    d = ticket_json(conn, conn.execute("SELECT * FROM ticket WHERE id=?", (t,)).fetchone())
    assert [bool(x.get("unavailable")) for x in d["legs"]].count(True) == 1 and (d.get("play") or {"missing": 1})["missing"] == 1
    assert P.save(conn, NOW) == 0


def test_second_small_ticket_only_on_rich_days(conn):
    """Al doilea bilet de ~10 intră doar când rubrica SuperAvantaj a făcut azi cel puțin două, cu meciuri diferite, și doar din banii rămași."""
    a = ticket(conn, "acca_sa", "sa10", 10, [1, 2, 3, 4], 1.8, 0.04)
    e = ticket(conn, "claude", "e10", 10, [5, 6, 7, 8], 1.8, 0.0)
    assert P.save(conn, NOW) == 1                                            # o zi obișnuită: unul singur
    b = ticket(conn, "acca_sa", "sa10", 10, [20, 21, 22, 23], 1.8, 0.04)
    ticket(conn, "acca_sa", "sa10", 10, [30, 31, 32, 33], 1.8, 0.04)
    assert P.save(conn, NOW + timedelta(hours=1)) == 1 and P.save(conn, NOW + timedelta(hours=2)) == 0
    got = {x["role"]: (x["id"], x["lei"]) for x in P.doc(conn, NOW)["today"]}
    assert set(got) == {"zece", "zece2"} and got["zece"] == (a, 3) and got["zece2"][0] > e and got["zece2"][1] == 3 and b


def test_both_small_tickets_can_enter_in_the_same_run_within_the_budget(conn, monkeypatch):
    for k in (0, 10):
        ticket(conn, "acca_sa", "sa10", 10, [k + 1, k + 2, k + 3, k + 4], 1.8, 0.04)
    docs = P.ticket_docs(conn)
    assert [x["role"] for x in P.choose(docs, NOW)] == ["zece", "zece2"]
    monkeypatch.setattr(P, "BUDGET", 18)                                     # marți: 3 lei azi și câte 3 până duminică; pentru al doilea nu rămâne
    assert [x["role"] for x in P.choose(docs, NOW)] == ["zece"]
