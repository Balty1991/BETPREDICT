from datetime import date

from betpredict.publish.outputs import leg_results_doc


def test_leg_results_dedup_and_window():
    leg = {"match_id": 1, "market": "1x2", "line": None, "selection": "HOME", "result": "won", "score": "2-1"}
    hist = [
        {"date": "2026-12-20", "legs": [leg, dict(leg), {**leg, "match_id": 2, "result": None}]},
        {"date": "2026-12-21", "legs": [{**leg, "match_id": 3, "result": "pending"}, {**leg, "selection": "AWAY", "result": "lost"}]},
        {"date": "2026-10-01", "legs": [{**leg, "match_id": 9}]},  # în afara ferestrei de 30 de zile
    ]
    d = leg_results_doc(hist, date(2026, 12, 25))
    assert d["legs"] == [[1, "1x2", None, "HOME", "won", "2-1"], [1, "1x2", None, "AWAY", "lost", "2-1"]]
