import json
import sqlite3

from betpredict.publish.outputs import ticket_json
from betpredict.store import db as DB


def test_one_percent_bonus_is_not_shown_as_hundred():
    """Biletul 1577 (1.01.2027): bonusul de 1% era scris 1, iar aplicația îl arăta ca 100%."""
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    shown = {}
    for i, (kind, b) in enumerate((("acca_corners", 1), ("acca_corners", 30), ("acca_corners", 0.3), ("acca_super", 1.0)), 1):
        c.execute("INSERT INTO ticket (id, kind, variant, created_by, total_odds, status, created_at, notes) VALUES (?,?,'10','robot',13.69,'pending','2027-01-01T05:00:00Z',?)",
                  (i, kind, json.dumps({"superbonus": b, "tier": "10"})))
        shown[i] = ticket_json(c, c.execute("SELECT * FROM ticket WHERE id=?", (i,)).fetchone()).get("superbonus")
    assert shown == {1: 0.01, 2: 0.3, 3: 0.3, 4: 1.0}
