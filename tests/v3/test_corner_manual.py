import sqlite3
from datetime import datetime, timezone

from betpredict.builder import corner_tickets as C
from betpredict.ingest import corners as CO
from betpredict.store import db as DB

SEL = "Peste 0.5 goluri; Peste 7.5 cornere|Peste 0.5 goluri; Peste 7.5 cornere"
NOW = datetime(2026, 12, 24, 8, tzinfo=timezone.utc)  # >72 h după meci: fără corecție, selecția ar fi fost anulată „fără date”


def _db():
    c = sqlite3.connect(":memory:"); c.row_factory = sqlite3.Row; DB.init_db(c); CO.ensure(c)
    # Wealdstone – Barrow AFC (National League, 20.12.2026): terminat 1–1 (pauză 1–0), BSD fără cornere în /stats/
    c.execute("INSERT INTO match (id, league_id, kickoff_utc, home_name, away_name, status, ft_home, ft_away, ht_home, ht_away) "
              "VALUES (588374, 91, '2026-12-20T14:00:00Z', 'Wealdstone', 'Barrow AFC', 'finished', 1, 1, 1, 0)")
    c.execute("INSERT INTO ticket (id, kind, variant, created_by, total_odds, status, created_at) "
              "VALUES (1263, 'acca_super', 's10', 'robot', 10.20, 'pending', '2026-12-20T04:12:45Z')")
    c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds) VALUES (1263, 588374, 'bb', ?, 1.40)", (SEL,))
    return c


def test_manual_corners_fill_bsd_gap():
    c = _db()
    assert CO.apply_manual(c) == 1
    assert tuple(c.execute("SELECT corners_home, corners_away FROM match WHERE id=588374").fetchone()) == (6, 3)
    assert CO.apply_manual(c) == 0  # idempotent: a doua aplicare nu mai schimbă nimic


def test_combo_leg_settles_won_from_manual_corners():
    c = _db()
    C.settle_legs(c)  # aplică întâi corecția manuală, apoi decontează: goluri 2 > 0.5 și cornere 6+3=9 > 7.5 → câștigat
    assert c.execute("SELECT result FROM ticket_leg WHERE ticket_id=1263").fetchone()[0] == "won"


def test_manual_correction_beats_no_data_void():
    from betpredict.settle import void_no_data_legs

    c = _db()
    C.settle_legs(c)
    assert void_no_data_legs(c, NOW) == 0  # selecția e deja „won”: anularea „fără date” de la 72 h nu o mai atinge
    assert c.execute("SELECT result FROM ticket_leg WHERE ticket_id=1263").fetchone()[0] == "won"
