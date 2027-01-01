from datetime import date

from betpredict.publish.outputs import leg_results_doc


def test_leg_results_dedup_and_window():
    leg = {"match_id": 1, "market": "1x2", "line": None, "selection": "HOME", "result": "won", "score": "2-1"}
    hist = [
        {"date": "2026-12-20", "legs": [leg, dict(leg), {**leg, "match_id": 2, "result": None}]},
        {"date": "2026-12-21", "legs": [{**leg, "match_id": 3, "result": "pending"}, {**leg, "selection": "AWAY", "result": "lost"}]},
        {"date": "2026-09-01", "legs": [{**leg, "match_id": 9}]},  # în afara ferestrei de 90 de zile
    ]
    d = leg_results_doc(hist, date(2026, 12, 25))
    assert d["legs"] == [[1, "1x2", None, "HOME", "won", "2-1"], [1, "1x2", None, "AWAY", "lost", "2-1"]]


def test_won_doc_keeps_only_won_with_legs():
    from betpredict.publish.outputs import won_doc

    legs = [{"match_id": 1, "result": "won"}]
    d = won_doc([{"id": 1, "status": "won", "legs": legs}, {"id": 2, "status": "lost", "legs": []}, {"id": 3, "status": "pending"}])
    assert [t["id"] for t in d["tickets"]] == [1]
    assert d["tickets"][0]["legs"] == legs


def test_near_doc_keeps_tickets_lost_by_one_or_two():
    from betpredict.publish.outputs import near_doc

    def t(i, *res, status="lost"):
        return {"id": i, "status": status, "legs": [{"match_id": n, "result": r, "reasons": ["x"]} for n, r in enumerate(res)]}

    d = near_doc([
        t(1, "won", "won", "won", "lost"), t(2, "won", "won", "lost"), t(3, *["won"] * 4, "lost", "lost"), t(4, "won", "won", "won", "lost", "lost"),
        t(8, "won", "won", "won", "lost", *["half_lost"] * 3), t(9, *["won"] * 4, "half_lost", "lost"),
        t(5, "won", "won", "won", None, "lost"), t(6, *["won"] * 5, "lost", "lost", "lost"), t(7, "won", "won", "won", status="won")])
    assert [x["id"] for x in d["tickets"]] == [1, 3, 9]
    assert d["tickets"][0]["legs"][0] == {"match_id": 0, "result": "won"}


def test_won_multiplier_uses_the_odds_actually_paid():
    """O selecție pe jumătate pierdută taie plata la jumătate: ROI-ul nu mai socotește cota scrisă pe bilet."""
    import json
    import sqlite3

    from betpredict.settle import settled_odds, won_multiplier

    c = sqlite3.connect(":memory:")
    c.execute("CREATE TABLE ticket_leg (ticket_id INTEGER, odds REAL, result TEXT, market TEXT)")
    c.executemany("INSERT INTO ticket_leg (ticket_id, odds, result) VALUES (?,?,?)", [
        (1, 2.0, "won"), (1, 5.0, "won"),
        (2, 2.0, "won"), (2, 5.0, "half_lost"), (2, 4.0, "won"),
        (3, 2.0, "won"), (3, 5.0, "void"),
        (4, 2.0, "won"), (4, 2.0, "won"), (4, 2.0, "won"), (4, 1.38, "won"), (4, 3.0, "void")])
    notes = json.dumps({"payout_bonus": 11.0, "superbonus": 0.1})
    assert settled_odds(c, 1) is None and won_multiplier(c, 1, 10.0, notes) == 11.0
    assert settled_odds(c, 2) == 4.0 and won_multiplier(c, 2, 40.0, notes) == 4.0  # rămân 2 selecții de la 1,40: fără bonus
    assert settled_odds(c, 3) == 2.0
    assert won_multiplier(c, 3, 10.0, json.dumps({"superbonus": 10})) == 2.0
    assert won_multiplier(c, 4, 33.0, notes) == round(settled_odds(c, 4) + 0.03 * 7, 2)  # 3% doar pe cele trei de 2,00, nu și pe 1,38
    assert won_multiplier(c, 1, 10.0, None) == 10.0


def test_recent_scores_keep_two_months_and_postponed(tmp_path):
    """Biletele din 21.11 rămâneau „în joc”: fișierul ținea 21 de zile și fără meciurile amânate."""
    import json
    import sqlite3
    from datetime import date

    from betpredict.publish.day import write_recent_scores
    from betpredict.store import db as DB

    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.executemany("INSERT INTO match (id, kickoff_utc, home_name, away_name, status, ft_home, ft_away) VALUES (?,?,'A','B',?,?,?)", [
        (1, "2026-11-21T15:00:00Z", "finished", 2, 1), (2, "2026-11-21T15:00:00Z", "postponed", None, None),
        (3, "2026-12-27T15:00:00Z", "notstarted", None, None), (4, "2026-10-01T15:00:00Z", "finished", 0, 0)])
    d = json.loads(write_recent_scores(c, tmp_path, date(2026, 12, 27)).read_text(encoding="utf-8"))
    assert {m["id"]: (m["status"], m.get("ft")) for m in d["matches"]} == {1: ("finished", [2, 1]), 2: ("postponed", None)}
