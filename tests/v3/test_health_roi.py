from betpredict.builder.health_report import roi_block


def test_roi_block_basic():
    rows = [("s10", "2026-12-01", 10.0, 1, 0.1)] + [("s10", "2026-12-02", 10.0, 0, 0.1)] * 9
    b = roi_block("x", rows)
    assert b["n"] == 10 and b["won"] == 1
    assert abs(b["roi"]) < 1e-9          # 1 câștig la cota 10 din 10 = pe zero
    assert b["ci95"] is None             # sub 5 câștiguri: fără interval
    assert b["drawdown_u"] == 9.0 and b["expected"] == 1.0


def test_roi_block_interval():
    rows = [("s10", "d", 2.0, i % 2, 0.5) for i in range(40)]
    b = roi_block("x", rows)
    assert b["ci95"][0] < b["roi"] < b["ci95"][1]


def _db():
    import sqlite3

    from betpredict.store import db as DB

    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    return c


def test_ticket_roi_groups_and_extra_excluded():
    import json

    from betpredict.builder.health_report import ticket_roi

    c = _db()
    rows = [("acca_super", "s10", "won", 10.0, 0.1, {}), ("acca_super", "s10", "lost", 10.0, 0.1, {}),
            ("acca_super", "s10", "lost", 10.0, 0.1, {"extra": True}), ("acca_corners", "10", "lost", 9.0, 0.1, {})]
    for k, v, st, o, p, n in rows:
        c.execute("INSERT INTO ticket (kind, variant, total_odds, p_ticket, status, created_at, notes) VALUES (?,?,?,?,?,?,?)",
                  (k, v, o, p, st, "2026-12-01T10:00:00Z", json.dumps(n)))
    out = {b["label"]: b for b in ticket_roi(c, "2026-11-19")}
    assert out["Robot · cotă ~10"]["n"] == 2 and out["Robot · cotă ~10"]["won"] == 1  # varianta „în plus” nu intră
    assert out["Cornere · ~10"]["n"] == 1 and out["Cornere · ~10"]["roi"] == -1.0


def test_corner_calibration_and_engine_status():
    import json
    from datetime import datetime, timezone

    from betpredict.builder.health_report import corner_calibration, engine_status

    c = _db()
    c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (1, '2026-12-01T15:00:00Z', 'H', 'A', 'finished')")
    cur = c.execute("INSERT INTO ticket (kind, variant, total_odds, status, created_at, notes) VALUES ('acca_corners','10',2.0,'lost',?,?)",
                    ("2026-12-01T10:00:00Z", json.dumps({"leg_p": {"1|bb|x": 0.8}})))
    c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, result) VALUES (?,1,'bb','bb|x',1.3,'lost')", (cur.lastrowid,))
    cal = corner_calibration(c, "2026-11-19")
    assert cal["n"] == 1 and cal["promis"] == 0.8 and cal["intrat"] == 0.0
    for i, eng in enumerate(["robot-v1"] * 3 + ["robot-v2"]):
        c.execute("INSERT INTO prediction (match_id, market, selection, model_version, created_at, reasons_json, shown_on_page) VALUES (1,'1x2',?,?,?,?,?)",
                  (f"S{i}", "robot-v1", "2026-12-10T10:00:00Z", json.dumps({"engine": eng}), "p"))
    st = engine_status(c, datetime(2026, 12, 11, tzinfo=timezone.utc))
    assert st["fallback"] is True and st["v1_share"] == 0.75
