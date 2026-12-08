import json
import sqlite3
from datetime import datetime, timezone

from betpredict.builder import health_report as H
from betpredict.store import db as DB


def test_ticket_calibration_and_doc():
    c = sqlite3.connect(":memory:"); c.row_factory = sqlite3.Row; DB.init_db(c)
    lp = {}
    for i in range(1, 21):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?, '2026-11-25T15:00:00Z', 'h', 'a', 'finished')", (i,))
        lp[f"{i}|H1U15"] = 0.6
    c.execute("INSERT INTO ticket (id, kind, variant, created_by, total_odds, status, created_at, notes) VALUES (1, 'acca_super', 's10', 'robot', 10, 'lost', "
              "'2026-11-25T08:00:00Z', ?)", (json.dumps({"leg_p": lp}),))
    for i in range(1, 21):
        c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, result) VALUES (1, ?, 'ss|0', 'H1U15', 1.5, ?)",
                  (i, "won" if i <= 12 else "lost"))
    cal = H.ticket_calibration(c, "2026-11-19T06:45:00Z")
    assert cal["total"]["n"] == 20 and cal["total"]["intrat"] == 0.6 and cal["total"]["raport"] == 1.0
    d = H.doc(c, datetime(2026, 12, 8, tzinfo=timezone.utc))
    assert d["piete"] == [] and d["alerte"] == [] and d["calibrare"]["total"]["n"] == 20
