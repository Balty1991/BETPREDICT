"""Robot și Cornere din 2.01.2027: la fiecare meci pariul cel mai bine plătit, apoi combinația care valorează cel mai mult."""
import json
import sqlite3
from datetime import date, datetime, timezone

import pytest

from betpredict.builder import best_price as B, corner_tickets as C, market_settle as MS, super_tickets as S
from betpredict.publish.leg_value import leg_q
from betpredict.store import db as DB

NOW = datetime(2026, 12, 29, 6, 0, tzinfo=timezone.utc)
COMBO = "Peste 1.5 goluri; Peste 8.5 cornere"


def _db(n=24):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    for i in range(1, n + 1):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?,?,?,?,'notstarted')", (i, "2026-12-29T18:00:00Z", f"G{i}", f"O{i}"))
        offer = [("Final", "1", 2.0), ("Final", "X", 3.5), ("Final", "2", 3.9), ("Egal - Pariul se rambursează (DNB)", f"G{i}", 1.45),
                 ("Egal - Pariul se rambursează (DNB)", f"O{i}", 2.7), ("Total goluri", "Peste 2.5", 1.95 + (i % 3) * 0.05), ("Total goluri", "Sub 2.5", 1.75),
                 ("Total cornere", "Peste 9.5", 1.85), ("Total cornere", "Sub 9.5", 1.85), (COMBO, COMBO, 2.05 + (i % 3) * 0.05)]
        for mn, oc, p in offer:
            c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (?,?,?,?,'2026-12-29T05:30:00Z')", (i, mn, oc, p))
        for mk, ln, oc, x in (("1x2", 0, "HOME", 2.05), ("1x2", 0, "DRAW", 3.6), ("1x2", 0, "AWAY", 3.8), ("over_under", 2.5, "OVER", 1.95), ("over_under", 2.5, "UNDER", 1.93)):
            c.execute("INSERT INTO odds_snapshot (match_id, source, market, period, line, outcome, decimal, observed_at) VALUES (?,'bsd:pinnacle',?,'FT',?,?,?,'2026-12-29T05:00:00Z')", (i, mk, ln, oc, x))
    return c


def test_corner_price_comes_from_the_balanced_line():
    d = B.corner_dist({("Total cornere", "Peste 9.5"): 1.85, ("Total cornere", "Sub 9.5"): 1.85, ("Total cornere", "Peste 7.5"): 1.3, ("Total cornere", "Sub 7.5"): 3.2})
    assert d.sum() == pytest.approx(1, abs=1e-3) and B.corner_p("Total cornere", "Peste 9.5", d, None) == pytest.approx(0.5, abs=0.01)
    assert B.corner_p("Total cornere", "Peste 7.5", d, None) > B.corner_p("Total cornere", "Peste 8.5", d, None) > 0.5
    assert B.corner_p(COMBO, COMBO, d, None) is None and B.corner_p("Cornere 1X2", "1", d, None) is None   # fără goluri Pinnacle, nu ghicim
    assert B.corner_dist({("Total cornere", "Peste 9.5"): 1.85}) is None
    assert B.goals_q(1.04) == B.GOALS_CAP and B.goals_q(0.92) == 0.92 and 0.94 < B.goals_q(0.97) < 0.97


def test_choice_keeps_target_league_limit_and_beats_any_other_mix():
    rows = [{"match_id": i, "league_id": i % 3, "odds": 1.6 + 0.05 * (i % 6), "q": 0.90 + 0.005 * (i % 11)} for i in range(1, 14)]
    for r in rows:
        r["loss"] = B.loss(r["q"], r["odds"])
    got = B.choose(rows, 10)
    total = 1.0
    for x in got:
        total *= x["odds"]
    assert 9.0 <= total <= 13.0 and len({x["match_id"] for x in got}) == len(got)
    assert max(sum(x["league_id"] == k for x in got) for k in range(3)) <= B.LEAGUE_CAP
    assert B.value(got) >= B.value(sorted(rows, key=lambda r: r["match_id"])[:4]) and B.choose(rows[:2], 10) is None


def test_robot_and_corners_use_the_best_paid_bet():
    c = _db()
    S.build(c, date(2026, 12, 29), NOW)
    C.build(c, date(2026, 12, 29), NOW)
    for kind, v in ((S.KIND, "s10"), (C.KIND, "10")):
        ts = c.execute("SELECT * FROM ticket WHERE kind=? AND variant=?", (kind, v)).fetchall()
        seen = set()
        assert 2 <= len(ts) <= 4
        for t in ts:
            notes = json.loads(t["notes"])
            legs = c.execute("SELECT * FROM ticket_leg WHERE ticket_id=?", (t["id"],)).fetchall()
            assert notes["rule"] == "price" and 7.6 <= t["total_odds"] <= 17.6 and 3 <= len(legs) <= 5 and 0.8 < 1 + t["ev"] < 1.05
            assert not seen & {x["match_id"] for x in legs}   # biletele zilei n-au meciuri comune
            seen |= {x["match_id"] for x in legs}
            for x in legs:
                assert f"{x['match_id']}|{x['selection']}" in notes["leg_p"] and x["odds"] >= 1.42
                if kind == C.KIND:
                    assert x["market"] == "sb|0" and "cornere" in x["selection"]
                    assert leg_q(c, {"match_id": x["match_id"], "market": "sb", "line": None, "selection": x["selection"], "odds": x["odds"]}, NOW) is not None
    assert c.execute("SELECT market, selection FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id WHERE t.kind=? LIMIT 1", (S.KIND,)).fetchone()[0] == "over_under|2.5"


def test_new_corner_bets_are_settled():
    m = {"fh": 2, "fa": 1, "hh": 1, "ha": 0, "ch": 5, "ca": 4, "chh": None, "cha": None, "kh": None, "ka": None}
    k = MS.key_of(COMBO, COMBO)
    assert MS.result(*MS.split_key(k), m) == "won" and B.split(k) == (COMBO, COMBO)
    assert MS.result(*MS.split_key(MS.key_of("Total cornere", "Peste 9.5")), m) == "lost" and B.split("SB:Total cornere|Peste 9.5") == ("Total cornere", "Peste 9.5")
