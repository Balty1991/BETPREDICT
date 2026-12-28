"""Raportul de luni se reface cât timp se închid biletele; miza e egală pe bilet, cu SuperBonus."""
import json
import sqlite3
from datetime import date

from betpredict.publish import weekly as W
from betpredict.store import db as DB


def test_report_follows_tickets_settled_after_monday():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)

    def add(tid, status, kind="acca_super", stake=0.02):
        c.execute("INSERT INTO ticket (id, kind, created_by, created_at, day, stake, status, total_odds, payout) VALUES (?,?,'robot','2026-12-15','2026-12-15',?,?,10.0,?)",
                  (tid, kind, stake, status, 0.2 if status == "won" else 0))
    add(1, "lost"), add(2, "pending"), add(3, "lost", "acca_corners", None)
    doc = W.save_weekly(c, date(2026, 12, 21))
    assert doc["from"] == "2026-12-14" and {t["kind"]: t["roi_pct"] for t in doc["tickets"]} == {"acca_corners": -100.0, "acca_super": -100.0}
    c.execute("UPDATE ticket SET status='won', payout=0.2 WHERE id=2")
    assert W.refresh(c, date(2026, 12, 28)) == 1 and W.refresh(c, date(2026, 12, 28)) == 0
    new = W.get_report(c, doc["id"])
    t = next(x for x in new["tickets"] if x["kind"] == "acca_super")
    assert (t["won"], t["lost"], t["pending"], t["profit"], t["roi_pct"]) == (1, 1, 0, 8.0, 400.0)
    assert new["notify"]["id"] == doc["notify"]["id"] and new["generated_at"] == doc["generated_at"]
    assert next(p for p in new["projects"] if p["key"] == "robot")["won"] == 1
    assert json.dumps(new)
