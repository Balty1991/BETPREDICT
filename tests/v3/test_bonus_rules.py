"""SuperBonus după regulamentul oficial: doar cote de la 1,40, fără Super Cota / Cote Mărite, procentul doar pe cota lor."""
import json
import math
import sqlite3

from betpredict.builder import calea100 as C, corner_tickets, super_tickets, sa_tickets, week_tickets
from betpredict.settle import fix_bonus


def test_only_eligible_legs_count():
    assert C.bonus_on([1.39] * 12) == 0 and C.bonus_on([1.40] * 10) == 0.25
    odds = [1.5] * 7 + [1.2]
    b = C.bonus_on(odds)
    assert abs(b * (math.prod(odds) - 1) - 0.10 * (1.5 ** 7 - 1)) < 1e-2   # 10% din profitul celor șapte
    assert C.bonus_on([1.5] * 3, [False, False, True]) == 0                 # cota mărită nu se numără


def test_official_example():
    # regulament: 7 evenimente, 5 lei, cota 840,93: bonus 419,96 lei
    odds = [840.93 ** (1 / 7)] * 7
    assert round(5 * C.bonus_on(odds) * (math.prod(odds) - 1), 2) == 419.97 or round(5 * 0.10 * 839.93, 2) == 419.96


def test_builders_stay_above_the_threshold():
    assert min(super_tickets.LONG_MIN_ODDS, corner_tickets.LEG_MIN, C.LEG_ODDS[0], week_tickets.GOALS[0], sa_tickets.ODDS[0]) > C.BONUS_MIN


def test_old_tickets_are_corrected_once():
    c = sqlite3.connect(":memory:")
    c.execute("CREATE TABLE ticket (id INTEGER, total_odds REAL, p_ticket REAL, ev REAL, notes TEXT, created_at TEXT)")
    c.execute("CREATE TABLE ticket_leg (ticket_id INTEGER, odds REAL, market TEXT)")
    for tid, odds, sb in ((1, [1.36] * 10, 25), (2, [1.5] * 10, 0.25), (3, [1.37] * 5 + [1.5] * 5, 0.25)):
        tot = math.prod(odds)
        c.execute("INSERT INTO ticket VALUES (?,?,?,?,?,'2026-12-28T00:00:00Z')", (tid, tot, 0.01, -0.1, json.dumps({"superbonus": sb, "payout_bonus": 99, "reasons": ["SuperBonus +25%", "x"]})))
        c.executemany("INSERT INTO ticket_leg VALUES (?,?,'sb|0')", [(tid, o) for o in odds])
    assert fix_bonus(c) == 2 and fix_bonus(c) == 0
    n = {i: json.loads(x) for i, x in c.execute("SELECT id, notes FROM ticket")}
    assert n[1]["superbonus"] == 0 and n[1]["superbonus_was"] == 25 and abs(n[1]["payout_bonus"] - 1.36 ** 10) < 0.01
    assert n[2]["superbonus"] == 0.25 and "superbonus_was" not in n[2]
    assert 0 < n[3]["superbonus"] < 0.06 and n[3]["reasons"][0] == "x"
