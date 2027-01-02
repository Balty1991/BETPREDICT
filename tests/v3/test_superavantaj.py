import json
from dataclasses import replace
import math
import sqlite3
from datetime import date, datetime, timezone

from betpredict.builder import claude_markets as CM, sa_tickets as T
from betpredict.ingest import superavantaj as SA
from betpredict.ingest.superavantaj import led_by_two
from betpredict.settle import recheck_settled, won_multiplier
from betpredict.store import db as DB


def _inc(goals, final=True):
    inc = [{"type": "goal", "home_score": h, "away_score": a} for h, a in goals]
    if final:
        inc.insert(0, {"type": "period", "text": "FT"})
    return {"incidents": inc}


def test_led_by_two_any_time():
    js = _inc([(1, 0), (2, 0), (2, 1), (2, 2)])  # gazdele au condus 2-0, s-a terminat 2-2
    assert led_by_two(js, True) is True and led_by_two(js, False) is False
    assert led_by_two(_inc([(0, 1), (0, 2), (1, 2)]), False) is True
    assert led_by_two(_inc([(1, 0), (1, 1)]), True) is False
    assert led_by_two(_inc([(2, 0)], final=False), True) is None  # fără final: nu decidem
    assert led_by_two({"incidents": []}, True) is None


def test_extra_time_goals_do_not_count():
    js = {"incidents": [{"type": "period", "text": "AET"}, {"type": "goal", "minute": 95, "home_score": 1, "away_score": 0},
                        {"type": "goal", "minute": 110, "home_score": 2, "away_score": 0}]}
    assert led_by_two(js, True) is False


class _Client:
    def __init__(self, goals):
        self.goals, self.calls = goals, 0

    def get(self, path):
        self.calls += 1
        return _inc(self.goals.get(int(path.split("/")[1]), []))


NOW = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)


def _db():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    for mid, h, a, sa in ((1, 2, 2, 1), (2, 1, 1, 1), (3, 2, 2, 0), (4, 3, 0, 1), (5, 2, 2, 1)):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status, ft_home, ft_away) VALUES (?,?,?,?,'finished',?,?)",
                  (mid, "2026-12-27T15:00:00Z", f"H{mid}", f"A{mid}", h, a))
        c.execute("INSERT INTO sb_flags (match_id, sa, observed_at) VALUES (?,?,'2026-12-27T10:00:00Z')", (mid, sa))
    return c


def _ticket(c, legs, status="lost", kind="acca_super", variant="s10"):
    tot = math.prod(o for *_, o, _ in legs)
    tid = c.execute("INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, stake, status, payout, created_at, day, notes) "
                    "VALUES (?,?,'robot',10,?,1,?,0,'2026-12-27T08:00:00Z','2026-12-27',?)",
                    (kind, variant, tot, status, json.dumps({"superbonus": 0.03, "payout_bonus": round(tot * 1.03, 2)}))).lastrowid
    c.executemany("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, result) VALUES (?,?,?,?,?,?)", [(tid, *x) for x in legs])
    return tid


def test_all_tickets_are_settled_like_superbet():
    c = _db()
    won = _ticket(c, [(1, "1x2|0", "HOME", 2.0, "lost"), (4, "1x2|0", "HOME", 2.0, "won"), (5, "sb|0", "SB:Final|2", 2.0, "lost")])
    other = _ticket(c, [(2, "1x2|0", "HOME", 2.0, "lost"), (1, "1x2|0", "HOME", 2.0, "lost")])
    not_offer = _ticket(c, [(3, "1x2|0", "HOME", 2.0, "lost")])
    draw = _ticket(c, [(1, "1x2|0", "AWAY", 2.0, "lost")])
    pyr = _ticket(c, [(1, "1x2|0", "HOME", 1.5, "lost")], kind="pyramid", variant="p120")
    live = _ticket(c, [(1, "1x2|0", "HOME", 2.0, None)], status="pending")
    cl = _Client({1: [(1, 0), (2, 0), (2, 1), (2, 2)], 5: [(0, 1), (0, 2), (1, 2), (2, 2)], 3: [(2, 0), (2, 2)]})
    st = SA.settle(c, cl, NOW)
    assert cl.calls == 2 and st["led"] == 2           # doar meciurile din ofertă, cu 2+ goluri pentru o echipă fără victorie
    status = {r[0]: r[1] for r in c.execute("SELECT id, status FROM ticket")}
    assert status == {won: "won", other: "lost", not_offer: "lost", draw: "lost", pyr: "lost", live: "pending"}
    t = c.execute("SELECT * FROM ticket WHERE id=?", (won,)).fetchone()
    assert json.loads(t["notes"])["sa_saved"] == [1, 5] and won_multiplier(c, won, t["total_odds"], t["notes"]) == 8.0  # fără SuperBonus
    assert c.execute("SELECT result FROM ticket_leg WHERE ticket_id=?", (live,)).fetchone()[0] == "won"
    with c:
        assert recheck_settled(c, NOW)["legs"] == 0   # reverificarea la scorul final nu le trece înapoi pe pierdute
    assert SA.settle(c, cl, NOW)["checked"] == 0 and cl.calls == 2


def test_touch_probability_matches_all_goal_orders():
    from itertools import permutations

    for h, a in ((2, 2), (3, 3), (2, 3), (1, 1), (3, 4)):
        orders = set(permutations([1] * h + [-1] * a))
        hit = sum(1 for o in orders if max(sum(o[:k + 1]) for k in range(len(o))) >= 2)
        assert abs(CM._touch(h, a) - hit / len(orders)) < 1e-12


def _future(n):
    c = _db()
    for i in range(n):
        mid = 100 + i
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?,'2026-12-28T17:00:00Z',?,?,'notstarted')", (mid, f"Gazde{i}", f"Oaspeti{i}"))
        c.execute("INSERT INTO sb_flags (match_id, sa, observed_at) VALUES (?,1,'2026-12-28T08:00:00Z')", (mid,))
        for mk, ln, oc, o in (("1x2", 0, "HOME", 1.85), ("1x2", 0, "DRAW", 3.8), ("1x2", 0, "AWAY", 4.6), ("over_under", 2.5, "OVER", 1.9), ("over_under", 2.5, "UNDER", 1.95)):
            c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES (?,'bsd:pinnacle',?,?,'FT',?,?,'2026-12-28T05:00:00Z')", (mid, mk, ln, oc, o))
        for k, (oc, pr) in enumerate((("1", 1.85), ("X", 3.7), ("2", 4.4))):
            c.execute("INSERT INTO sb_offer (match_id, market_id, market_name, outcome, line, price, observed_at) VALUES (?,?,'Final',?,0,?,'2026-12-28T09:00:00Z')", (mid, str(k), oc, pr))
    return c


def test_daily_ticket_only_from_offer_matches(monkeypatch):
    from betpredict.builder import market_settle as MS

    monkeypatch.setattr(MS, "teams", lambda raw, home=None: ("Gazde", "Oaspeti"))
    c = _future(6)
    c.execute("UPDATE sb_flags SET sa=0 WHERE match_id=100")
    r = T.build(c, date(2026, 12, 28), NOW)
    assert r["tickets"] == 1 and T.TIERS[0].total[0] <= r["made"][0]["odds"] <= T.TIERS[0].total[1] and r["skipped"] == ["sa50", "sa100", "sa400"], r
    legs = c.execute("SELECT l.match_id, l.selection FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id WHERE t.kind='acca_sa'").fetchall()
    assert all(x[0] > 100 and x[1] == "HOME" for x in legs)
    n = json.loads(c.execute("SELECT notes FROM ticket WHERE kind='acca_sa'").fetchone()[0])
    assert "test" not in n and all(p > 0.5 for p in n["leg_p"].values())
    assert T.build(c, date(2026, 12, 28), NOW)["tickets"] == 0  # ~10 e făcut azi, pentru celelalte nu sunt meciuri
    assert T.build(_future(2), date(2026, 12, 28), NOW)["tickets"] == 0


def test_three_tiers_no_shared_match_and_refill(monkeypatch):
    from betpredict.builder import market_settle as MS

    monkeypatch.setattr(MS, "teams", lambda raw, home=None: ("Gazde", "Oaspeti"))
    c = _future(40)
    # toate cotele din probă sunt 1,85, deci cel mai apropiat bilet de ~50 are 7 selecții și cota 74
    monkeypatch.setattr(T, "TIERS", (T.TIERS[0], replace(T.TIERS[1], total=(45.0, 80.0)), *T.TIERS[2:]))
    c.execute("INSERT INTO ticket (id, kind, variant, created_by, status, created_at, day, notes) VALUES (900,'acca_sa','sa10','robot','lost','2026-12-27T08:00:00Z','2026-12-27','{\"test\": true, \"sa\": true}')")
    r = T.build(c, date(2026, 12, 28), NOW)
    assert [m["variant"] for m in r["made"]] == ["sa10", "sa50", "sa100", "sa400", "sa10", "sa10"], r   # zi bogată: trei de ~10
    for m, t in zip(r["made"], (*T.TIERS, T.TIERS[0], T.TIERS[0])):
        assert t.total[0] <= m["odds"] <= t.total[1]
    ids = [{x[0] for x in c.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (m["id"],))} for m in r["made"]]
    assert len(set().union(*ids[:4])) == sum(map(len, ids[:4])) and not ids[0] & ids[4] and not ids[4] & ids[5] and not ids[0] & ids[5]
    assert all(len(x & y) <= T.DAY_COMMON for x in ids[4:] for y in ids[1:4])
    assert json.loads(c.execute("SELECT notes FROM ticket WHERE id=900").fetchone()[0]) == {"sa": True}  # proba veche intră în rubrică
    assert T.build(c, date(2026, 12, 28), NOW) == {"tickets": 0, "have": True}
    c.execute("UPDATE ticket_leg SET result='lost' WHERE rowid=(SELECT MIN(l.rowid) FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id WHERE t.variant='sa50')")
    assert [m["variant"] for m in T.build(c, date(2026, 12, 28), NOW)["made"]] == ["sa50"]  # ~50 pierdut → altul; ~10 rămân trei pe zi


def test_extra_daily_tickets_only_from_today_and_only_when_worth_it(monkeypatch):
    from betpredict.builder import market_settle as MS

    monkeypatch.setattr(MS, "teams", lambda raw, home=None: ("Gazde", "Oaspeti"))
    monkeypatch.setattr(T, "TIERS", T.TIERS[:1])
    size = lambda c: len(T.build(c, date(2026, 12, 28), NOW)["made"])
    assert size(_future(5)) == 1 and size(_future(9)) == 2 and size(_future(30)) == T.DAY_MAX
    c = _future(9)
    c.execute("UPDATE match SET kickoff_utc='2026-12-29T17:00:00Z' WHERE id>=104")   # azi sunt doar 4 meciuri: al doilea nu se face din cele de mâine
    assert size(c) == 1
    monkeypatch.setattr(T, "DAY_Q", 9.0)
    assert size(_future(30)) == 1


def test_long_ticket_does_not_block_the_smaller_ones(monkeypatch):
    """~300–500 iese rar: când nu sunt alte meciuri, biletul de ~10 le poate folosi pe ale lui; când sunt, le ocolește."""
    from betpredict.builder import match_cap, market_settle as MS

    monkeypatch.setattr(MS, "teams", lambda raw, home=None: ("Gazde", "Oaspeti"))
    small, long_ = T.TIERS[0], next(t for t in T.TIERS if t.variant == T.LONG)
    for n, shared in ((11, True), (30, False)):
        c = _future(n)
        monkeypatch.setattr(T, "TIERS", (long_,))
        made = T.build(c, date(2026, 12, 28), NOW)["made"]
        assert [m["variant"] for m in made] == [T.LONG] and long_.total[0] <= made[0]["odds"] <= long_.total[1]
        assert not match_cap.sa_uses(c)   # nu ocupă locuri la limita pe meci
        monkeypatch.setattr(T, "TIERS", (small, long_))
        monkeypatch.setattr(T, "DAY_MAX", 1)
        assert [m["variant"] for m in T.build(c, date(2026, 12, 28), NOW)["made"]] == ["sa10"]
        ids = [{r[0] for r in c.execute("SELECT l.match_id FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id WHERE t.variant=?", (v,))} for v in ("sa10", T.LONG)]
        assert bool(ids[0] & ids[1]) == shared


def test_list_claude_and_start_price_count_the_two_goal_lead(monkeypatch):
    from betpredict.builder import market_settle as MS
    from betpredict.publish import close_value as V

    monkeypatch.setattr(MS, "teams", lambda raw, home=None: ("Gazde", "Oaspeti"))
    c = _future(3)
    c.execute("UPDATE sb_flags SET sa=0 WHERE match_id=100")
    d = T.list_doc(c, NOW)
    assert d["matches"] == [101, 102] and {r["match_id"] for r in d["rows"]} == {101, 102}
    assert all(r["sel"] == "HOME" and r["extra"] > 0 and r["q"] >= T.QSA for r in d["rows"])
    w = ("2026-12-28T00:00:00Z", "2026-12-28T12:00:00Z")
    plain, sa = (CM.price_pick(c, m, "SB:Final|1", *w) for m in (100, 101))
    assert "sa" not in plain and abs(sa["p"] - plain["p"] - sa["sa"]) < 2e-4 and sa["q"] > plain["q"]
    draw = [CM.price_pick(c, m, "SB:Final|X", *w) for m in (100, 101)]
    assert draw[0] == draw[1]  # egalul nu are SuperAvantaj
    leg = lambda m, sel: {"match_id": m, "market": "1x2", "line": 0, "selection": sel, "result": "won", "kickoff_utc": "2026-12-28T17:00:00Z"}  # noqa: E731
    V.ensure(c)
    k0 = V.key_of(leg(101, "HOME"))
    c.execute("INSERT INTO leg_close VALUES (?,?,?,?,?,0)", (*k0, round(plain["p"], 5)))  # socotită înainte de corecție
    v = V.update(c, [{"legs": [leg(100, "HOME"), leg(101, "HOME")]}])
    assert abs(v[V.key_of(leg(100, "HOME"))][0] - plain["p"]) < 1e-3 and abs(v[k0][0] - sa["p"]) < 1e-3
    assert abs(V.update(c, [{"legs": [leg(101, "HOME")]}])[k0][0] - v[k0][0]) < 1e-4  # nu se adaugă de două ori


def test_team_flattered_by_the_table_stays_off_the_tickets():
    """2.01.2027: clasamentul o arată mult mai bună decât cota → nu intră; cu sub 5 meciuri jucate nu judecăm."""
    from types import SimpleNamespace

    c = sqlite3.connect(":memory:"); c.row_factory = sqlite3.Row; DB.init_db(c)
    def game(i, day, h, a, x=None, y=None, season=1):
        c.execute("INSERT INTO match (id, season_id, kickoff_utc, home_id, away_id, home_name, away_name, status, ft_home, ft_away) VALUES (?,?,?,?,?,'h','a',?,?,?)",
                  (i, season, f"2026-12-{day:02d}T18:00:00Z", h, a, "finished" if x is not None else "notstarted", x, y))
    for k in range(5):
        game(k + 1, k + 1, 10, 90 + k, 2, 0)       # echipa 10: 3 puncte pe meci
        game(k + 11, k + 1, 90 + k, 20, 1, 0)      # echipa 20: 0 puncte
        game(k + 21, k + 1, 30, 80 + k, 1, 1)      # echipa 30: 1 punct
    game(100, 20, 10, 20); game(101, 20, 30, 20); game(102, 20, 10, 20, season=2)
    now = datetime(2026, 12, 20, 8, tzinfo=timezone.utc)
    x = lambda mid, sel, p0, rival: {"m": SimpleNamespace(match_id=mid), "selection": sel, "p0": p0, "rival": rival}
    assert T.inflated(c, [x(100, "HOME", .55, .20)], now) == {100}          # 3,0 − 0,6 + 0,22: mult peste cât spune cota
    assert T.inflated(c, [x(101, "HOME", .75, .10)], now) == set()          # 1,0 − 1,11 + 0,22: cota spune același lucru
    assert T.inflated(c, [x(100, "AWAY", .55, .20)], now) == set()          # clasamentul o arată mai slabă, nu mai bună
    assert T.inflated(c, [x(102, "HOME", .55, .20)], now) == set()          # sezon nou, fără meciuri
