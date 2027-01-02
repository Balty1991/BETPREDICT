"""Meciuri noi întâi (2.01.2027): roboții ocolesc meciurile care sunt deja pe alte bilete în joc, fără să piardă bilete sau valoare."""
import sqlite3
from collections import Counter
from datetime import date, datetime, timezone

from betpredict.builder import match_cap as MC
from betpredict.publish import day_plan as P


def test_fresh_first_goes_from_least_used_to_all():
    assert MC.fresh_first([1, 2, 3], Counter(), int) == [[1, 2, 3]]                     # nimic repetat: o singură încercare, ca înainte
    assert MC.fresh_first([1, 2, 3, 4], Counter({2: 2, 3: 3, 4: 9}), int) == [[1], [1, 2], [1, 2, 3], [1, 2, 3, 4]]
    assert MC.fresh_first([4], Counter({4: 9}), int) == [[4]] and MC.fresh_first([], Counter(), int) == [[]]


def test_pick_fresh_keeps_the_ticket_and_its_value():
    uses = Counter({1: 5})
    worth = {1: 1.00, 2: 0.98, 3: 0.90}
    best = lambda rows: max(rows, key=worth.get, default=None)  # noqa: E731
    assert MC.pick_fresh([1, 2], uses, int, best, worth.get) == 2          # aproape la fel de bun: meciul nou
    assert MC.pick_fresh([1, 3], uses, int, best, worth.get) == 1          # mult mai slab: rămâne cel bun
    assert MC.pick_fresh([1], uses, int, best, worth.get) == 1             # nu e altul: biletul tot se face
    assert MC.pick_fresh([], uses, int, best, worth.get) is None


def test_everywhere_counts_only_tickets_that_matter(monkeypatch):
    from betpredict.builder import claude_tickets as CT

    monkeypatch.setattr(CT, "_load_picks", lambda: {"days": {"2027-01-02": {"tickets": [
        {"variant": "e10", "legs": [{"match_id": 7}]}, {"variant": "e100", "legs": [{"match_id": 7}]}]}}})
    c = sqlite3.connect(":memory:")
    c.executescript("CREATE TABLE ticket (id INTEGER PRIMARY KEY, kind, variant, status, notes, day); CREATE TABLE ticket_leg (ticket_id, match_id, result)")
    for i, (kind, var, status, notes, res) in enumerate([
            ("acca_super", "s10", "pending", "{}", None), ("acca_sa", "sa10", "pending", None, None), ("acca_r2", "r2_10", "pending", '{"test": true}', None),
            ("claude", "e10", "pending", "{}", None),
            ("muse", "m10", "pending", "{}", None), ("acca_super", "s100", "pending", '{"extra": true}', None),
            ("acca_corners", "50", "lost", "{}", None), ("acca_week", "w1", "pending", "{}", "lost")], 1):
        c.execute("INSERT INTO ticket VALUES (?,?,?,?,?,?)", (i, kind, var, status, notes, "2027-01-02"))
        c.execute("INSERT INTO ticket_leg VALUES (?,?,?)", (i, 7, res))
    assert MC.everywhere(c)[7] == 4 and MC.everywhere(c, date(2027, 1, 2))[7] == 5      # și e100, scris, dar încă nepublicat


def test_list_prefers_a_ticket_without_crowded_matches():
    now = datetime(2027, 1, 2, 6, 30, tzinfo=timezone.utc)
    t = lambda i, ids, odds: {"id": i, "kind": "acca_sa", "variant": "sa50", "status": "pending", "date": "2027-01-02", "p_ticket": 0.03,  # noqa: E731
                              "legs": [{"match_id": m, "odds": odds, "market": "1x2|0", "selection": "HOME", "ev": 0.0, "p_honest": 1 / odds,
                                        "kickoff_utc": "2027-01-02T17:00:00Z"} for m in ids]}
    taken = [{"day": "2027-01-01", "role": r, "lei": 2, "live": True, "ids": {1, 50 + k, 60 + k, 70 + k}, "src": ("x", "y")} for k, r in enumerate(("tun", "suta"))]
    crowded, clean = t(1, [1, 2, 3, 4, 5, 6], 1.95), t(2, [8, 9, 10, 11, 12, 13], 1.9)
    pick = lambda ts: [x["t"]["id"] for x in P.choose(ts, now, taken) if x["role"] == "cincizeci"]  # noqa: E731
    assert P.value(crowded) > P.value(clean)
    assert pick([crowded, clean]) == [2] and pick([crowded]) == [1]           # dacă nu e altul, locul nu rămâne gol
