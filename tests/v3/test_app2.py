"""api/app2: șansele, predicția principală salvată înainte de start și istoricul."""
from datetime import datetime, timedelta, timezone

import pytest

from betpredict.publish import app2 as A
from betpredict.store.db import connect, init_db

NOW = datetime(2026, 12, 29, 6, 0, tzinfo=timezone.utc)
ODDS = {"1x2": {"HOME": 1.8, "DRAW": 3.6, "AWAY": 4.6}, "over_under_2.5": {"OVER": 1.9, "UNDER": 1.9}}


def match(i, ko, status="notstarted", preds=(), ft=None):
    return {"id": i, "kickoff_utc": ko, "status": status, "league": {"name": "Serie A", "country": "Italy"}, "home": {"name": f"H{i}"}, "away": {"name": f"A{i}"},
            "score": {"ft": ft} if ft else None, "odds": ODDS, "model": None, "context": None, "predictions": list(preds)}


def test_probs_without_margin_and_published_first():
    q, g = A.probs(match(1, "", preds=[{"market": "over_under", "line": 2.5, "selection": "UNDER", "p": 0.58}]))
    assert g is None and sum(q[k] for k in "1X2") == pytest.approx(1)
    assert q["o2.5"] == pytest.approx(0.42)      # predicția publicată, nu cota
    assert A.goals(q, None) == pytest.approx(2.3, abs=0.15)


def test_main_pick_stays_in_the_band():
    assert A.main_pick({"o1.5": 0.81, "1": 0.55, "u3.5": 0.69}) == ("u3.5", 0.69)
    assert A.main_pick({"o1.5": 0.81, "1": 0.45}) == ("o1.5", 0.81)


@pytest.mark.parametrize("k,h,a,w", [("o2.5", 2, 1, True), ("u2.5", 2, 1, False), ("1X", 1, 1, True), ("2", 0, 1, True), ("gg", 1, 0, False), ("ng", 1, 0, True)])
def test_won(k, h, a, w):
    assert A.won(k, h, a) is w


def test_league_names_without_bookmakers():
    assert [A.league(x) for x in ("Liga Portugal Betclic", "Stoiximan Super League", "Serie A", None)] == ["Liga Portugal", "Super League", "Serie A", ""]


def test_pick_is_frozen_at_kickoff(monkeypatch):
    conn = connect(":memory:")
    init_db(conn)
    conn.execute("INSERT INTO match(id, kickoff_utc, home_name, away_name, status) VALUES (1,'2026-12-29T18:00:00Z','H1','A1','notstarted')")
    conn.execute("INSERT INTO match(id, kickoff_utc, home_name, away_name, status, ft_home, ft_away) VALUES (2,'2026-12-29T18:00:00Z','H2','A2','finished',3,0)")
    day = {"m": [match(1, "2026-12-29T18:00:00Z"), match(3, "2026-12-29T19:00:00Z", "postponed")]}
    monkeypatch.setattr(A, "_day", lambda conn, d, now, days_dir: day["m"] if d.isoformat() == "2026-12-29" else [])
    d = A.docs(conn, NOW)
    assert [x["id"] for x in d["meciuri"]] == [1] and d["rezumat"]["stats"] is None and d["rezumat"]["tickets"] == []
    k, kp = d["meciuri"][0]["k"], d["meciuri"][0]["kp"]
    # după start: altă șansă în bază, dar rămâne predicția salvată; meciul 2 n-a avut niciuna, deci nu intră în istoric
    day["m"] = [match(1, "2026-12-29T18:00:00Z", "finished", [{"market": "btts", "line": None, "selection": "YES", "p": 0.74}], [2, 0]),
                match(2, "2026-12-29T18:00:00Z", "finished", ft=[3, 0])]
    conn.execute("UPDATE match SET status='finished', ft_home=2, ft_away=0 WHERE id=1")
    d = A.docs(conn, NOW + timedelta(hours=15))
    assert [(x["id"], x["k"], x["kp"], x["s"]) for x in d["meciuri"]] == [(1, k, kp, [2, 0])]
    assert [(x["h"], x["k"], x["w"]) for x in d["rezultate"]] == [("H1", k, int(A.won(k, 2, 0)))]
    assert d["rezumat"]["stats"]["all"]["n"] == 1 and d["rezumat"]["live_from"] == "2026-12-29T06:00:00Z"
