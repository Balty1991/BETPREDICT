"""Robot 2: aceleași predicții, combinația cu cea mai mare valoare; comparația cu Robotul din prețul de la start."""
import itertools
import json
import math
import sqlite3
from datetime import date, datetime, timezone

import pytest

from betpredict.builder import r2_tickets as R
from betpredict.publish.close_value import key_of
from betpredict.store import db as DB

NOW = datetime(2026, 12, 29, 7, 0, tzinfo=timezone.utc)


def cand(i, odds, q, sa=False, league=None, day="2026-12-29"):
    return {"mid": i, "ko": f"{day}T18:00:00Z", "day": day, "league": league or i, "market": "1x2|0", "selection": "HOME", "odds": odds,
            "p": q / odds, "extra": 0.02 if sa else 0.0, "q": q, "sa": sa, "corners": False}


def test_choose_is_the_best_allowed_combination():
    cs = [cand(i, 1.45 + 0.07 * i, 0.93 + 0.005 * (i % 5)) for i in range(8)] + [cand(20 + i, 1.7 + 0.1 * i, 1.0, sa=True) for i in range(4)]
    t = R.TIERS[0]
    got = R.choose(cs, t)
    ok = [cb for n in range(t.legs[0], t.legs[1] + 1) for cb in itertools.combinations(cs, n)
          if t.total[0] <= math.prod(x["odds"] for x in cb) <= t.total[1] and 2 * sum(x["sa"] for x in cb) <= n + 1]
    assert R.value(got) == pytest.approx(max(map(R.value, ok)), abs=1e-5)
    assert 0 < sum(x["sa"] for x in got) <= (len(got) + 1) / 2


def test_choose_keeps_one_leg_per_match_and_the_league_cap():
    cs = [cand(i, 1.6, 0.95, league=7) for i in range(6)] + [cand(i, 1.75, 1.0, sa=True, league=7) for i in range(6)]
    assert R.choose(cs, R.TIERS[0]) is None  # toate din aceeași ligă
    cs = [{**x, "league": x["mid"]} for x in cs]
    got = R.choose(cs, R.TIERS[0])
    assert len({x["mid"] for x in got}) == len(got)


def test_build_makes_two_small_and_one_of_each_big(monkeypatch):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    cs = [cand(i, 1.5 + 0.02 * (i % 6), 0.95, day=f"2026-12-{29 + i % 3}") for i in range(30)] + [cand(100 + i, 1.8, 1.0, sa=True, day=f"2026-12-{29 + i % 3}") for i in range(24)]
    monkeypatch.setattr(R, "pool", lambda conn, now, robot=None: cs)
    out = R.build(c, date(2026, 12, 29), NOW)
    assert sorted(m["variant"] for m in out["made"]) == ["r2_10", "r2_10", "r2_100", "r2_50"]
    mids = [r[0] for r in c.execute("SELECT match_id FROM ticket_leg")]
    assert len(mids) == len(set(mids))
    n = json.loads(c.execute("SELECT notes FROM ticket WHERE variant='r2_100'").fetchone()[0])
    assert n["test"] and n["superbonus"] > 0 and len(n["leg_p"]) >= 6
    assert R.build(c, date(2026, 12, 29), NOW) == {"tickets": 0, "have": True}
    assert [m["variant"] for m in R.build(c, date(2026, 12, 30), NOW)["made"]] == ["r2_10"] * 2  # cele mari încă în joc


def _done(kind, v, i, q, n=4):
    legs = [{"match_id": i * 100 + k, "market": "1x2", "line": 0.0, "selection": "HOME", "odds": 1.8, "result": "won" if k else "lost"} for k in range(n)]
    return {"id": i, "kind": kind, "variant": v, "status": "lost", "date": "2026-12-30", "total_odds": 1.8 ** n, "superbonus": 0.04, "legs": legs}, \
        {key_of(l): (q / 1.8, 0.0) for l in legs}


def test_compare_uses_the_start_price_and_waits_for_enough_tickets():
    ts, values = [], {}
    for i in range(1, 51):
        t, v = _done(*(("acca_super", "s10") if i % 2 else (R.KIND, "r2_10")), i, (0.94 if i % 2 else 0.99) + 0.002 * (i % 7))
        ts.append(t)
        values.update(v)
    row = R.compare_doc(ts, values)["rows"][0]
    assert row["verdict"] == "better" and row["r2"]["val"] > row["robot"]["val"] and row["r2"]["n"] == 25
    assert R.compare_doc(ts[:20], values)["rows"][0]["verdict"] == "few"
    old = [{**t, "date": "2026-12-20"} for t in ts]
    assert R.compare_doc(old, values)["rows"][0]["robot"]["n"] == 0
    half = {**ts[0], "legs": [{**ts[0]["legs"][0], "result": None}, *ts[0]["legs"][1:]]}
    assert R.start_value(half, values) is None


def test_weak_tickets_wait_and_unstarted_weak_ones_are_redone(monkeypatch):
    weak = [cand(i, 1.6, 0.92) for i in range(12)]
    assert R.choose(weak, R.TIERS[1]) is None
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    for m, ko in ((1, "2026-12-29T18:00:00Z"), (2, "2026-12-29T06:00:00Z")):
        c.execute("INSERT INTO match (id, kickoff_utc, home_id, away_id, home_name, away_name, status) VALUES (?,?,1,2,'A','B','notstarted')", (m, ko))
        c.execute("INSERT INTO ticket (id, kind, variant, created_by, status, created_at, day, ev) VALUES (?,?,'r2_50','robot','pending','2026-12-28T15:40:00Z','2026-12-28',-0.26)", (m, R.KIND))
        c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds) VALUES (?,?,'1x2|0','HOME',1.6)", (m, m))
    monkeypatch.setattr(R, "pool", lambda conn, now, robot=None: [])
    R.build(c, date(2026, 12, 29), NOW)
    assert [r[0] for r in c.execute("SELECT status FROM ticket ORDER BY id")] == ["replaced", "pending"]
