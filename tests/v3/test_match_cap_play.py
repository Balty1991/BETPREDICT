import sqlite3
from datetime import date, datetime, timezone

from betpredict.builder import claude_tickets as CT, match_cap as MC
from betpredict.publish.outputs import play_now
from betpredict.store import db as DB

DAY, NOW = date(2026, 12, 28), datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)


def _conn():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    return c


def _ticket(c, kind, mids, lost=(), status="pending", variant="s10"):
    tid = c.execute("INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, status, created_at, day) VALUES (?,?,'robot',10,10,?,'2026-12-28T00:00:00Z','2026-12-28')",
                    (kind, variant, status)).lastrowid
    for m in mids:
        c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, result) VALUES (?,?,'1x2|0','HOME',1.5,?)", (tid, m, "lost" if m in lost else None))
    return tid


def test_cap_counts_live_tickets_of_all_families_but_not_muse_or_dead_ones(monkeypatch):
    c = _conn()
    for k in ("acca_super", "acca_corners", "acca_week"):
        _ticket(c, k, [1, 2], variant="10" if k == "acca_corners" else "s10")
    _ticket(c, "acca_corners", [3], variant="100")  # cornerele mari nu ocupă locul altora (30.12)
    _ticket(c, "muse", [2, 3])
    _ticket(c, "claude", [3, 4], lost=[4])      # mort: nu mai ocupă loc
    _ticket(c, "acca_super", [3], status="won")
    monkeypatch.setattr(CT, "_load_picks", lambda: {"days": {"2026-12-28": {"tickets": [{"variant": "e10", "legs": [{"match_id": 5}]}]}}})
    cap = MC.load(c, DAY)
    assert not cap.free(1) and not cap.free(2) and cap.free(3)
    assert cap.uses[3] == 0 and cap.uses[5] == 1   # biletul Claude scris, încă nepublicat, își ține locul
    assert MC.load(c).uses[5] == 0
    cap.add([3, 3])
    assert cap.uses[3] == 1 and not cap.free(3, reserve=2) and cap.keep([{"match_id": 1}, {"match_id": 3}]) == [{"match_id": 3}]


def _leg(mid, odds, **k):
    return {"match_id": mid, "odds": odds, "result": None, "kickoff_utc": "2026-12-28T15:00:00Z", "sb_pick": {"market": "Final", "outcome": "1"}, **k}


def _price(c, mid, price, at="2026-12-28T09:30:00Z", outcome="1"):
    c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (?,'Final',?,?,?)", (mid, outcome, price, at))


def test_play_now_recomputes_payout_and_lost_bonus():
    c = _conn()
    for m in (1, 2, 3):
        _price(c, m, 1.30 if m == 1 else 1.40)
    legs = [_leg(m, 1.40) for m in (1, 2, 3)]
    p = play_now(c, legs, NOW)
    assert (p["bonus_was"], p["bonus"], p["missing"], p["unread"]) == (0.03, 0.0, 0, 0)
    assert p["pays"] == round(1.3 * 1.4 * 1.4, 2) < p["pays_was"]
    assert legs[0]["odds_now"] == 1.30 and "odds_now" not in legs[1]


def test_play_now_flags_removed_unread_and_started():
    c = _conn()
    _price(c, 1, 1.4, at="2026-12-28T06:00:00Z")
    _price(c, 1, 3.0, outcome="X")                    # meciul a fost recitit, dar „1” nu mai e în ofertă
    _price(c, 2, 1.4, at="2026-12-27T06:00:00Z")      # ofertă de ieri: nu știm
    legs = [_leg(1, 1.4), _leg(2, 1.4)]
    p = play_now(c, legs, NOW)
    assert (p["missing"], p["unread"]) == (1, 1) and legs[0]["unavailable"]
    assert play_now(c, [_leg(1, 1.4, kickoff_utc="2026-12-28T09:59:00Z")], NOW) is None
    assert play_now(c, [_leg(1, 1.4, result="won")], NOW) is None
