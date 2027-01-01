import sqlite3
from datetime import datetime, timedelta, timezone

from betpredict.builder import claude_markets as CM
from betpredict.model import corner_model as M
from betpredict.publish import corner_trial as C
from betpredict.store import db as DB

NOW = datetime(2027, 1, 2, 8, tzinfo=timezone.utc)
OFFER = {("Total cornere", "Peste 8.5"): 1.45, ("Total cornere", "Sub 8.5"): 2.6, ("Total cornere", "Peste 9.5"): 1.85, ("Total cornere", "Sub 9.5"): 1.87,
         ("Total cornere", "Peste 11.5"): 2.95, ("Total cornere", "Sub 11.5"): 1.38, ("Total cornere", "Peste 9"): 1.6, ("Total cornere", "Sub 9"): 2.2}


def _db(monkeypatch, mu):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (1,'2027-01-02T18:00:00Z','Alpha','Beta','notstarted')")
    c.execute("INSERT INTO sb_offer (match_id, market_name, outcome, price, observed_at) VALUES (1,'Total cornere','Peste 8.5',1.45,'2027-01-02T07:00:00Z')")
    monkeypatch.setattr(CM, "current_offer", lambda conn, mid: dict(OFFER))
    monkeypatch.setattr(M, "expected", lambda conn, now: {1: mu})
    return c


def test_model_moves_the_pick_and_zero_difference_follows_the_price():
    ls = C.lines(OFFER)
    assert [x[0] for x in ls] == [8.5, 9.5, 11.5] and abs(C.market_mean(ls) - 9.5) < 0.1  # fără linii întregi
    assert C.choose(ls, 2)["key"].endswith("Peste 8.5") and C.choose(ls, -2)["key"].endswith("Sub 11.5")
    a = C.choose(ls, 0)
    assert abs(a["p"] - {"Peste 8.5": ls[0][3], "Sub 11.5": 1 - ls[2][3]}[a["key"].split("|")[1]]) < 1e-3


def test_trial_freezes_at_kickoff_and_settles(monkeypatch):
    c = _db(monkeypatch, 11.8)
    assert C.refresh(c, NOW) == 1 and C.update(c, NOW) == {"matches": 1, "settled": 0}
    r = c.execute("SELECT * FROM corner_trial").fetchone()
    assert r["key"] == "SB:Total cornere|Peste 8.5" and r["key0"]
    d = C.doc(c, NOW)
    assert d["waiting"] == 1 and d["model"]["n"] == 0
    c.execute("UPDATE match SET status='finished', ft_home=1, ft_away=1, ht_home=0, ht_away=0, corners_home=6, corners_away=4")
    later = NOW + timedelta(hours=14)
    assert C.update(c, later) == {"matches": 0, "settled": 1}
    d = C.doc(c, later)
    assert d["model"] == {"n": 1, "won": 1, "odds": 1.45, "back": 1.45, "se": None} and d["plain"]["n"] == 1 and d["waiting"] == 0


def test_nothing_recorded_when_price_is_poor(monkeypatch):
    c = _db(monkeypatch, 9.8)
    monkeypatch.setattr(C, "QMIN", 1.2)
    C.refresh(c, NOW)
    C.update(c, NOW)
    assert c.execute("SELECT key, diff IS NOT NULL FROM corner_trial").fetchone()[:] == (None, 1)


def test_features_use_only_the_past():
    c = sqlite3.connect(":memory:")
    DB.init_db(c)
    for i in range(60):
        ko = (datetime(2022, 1, 1, 15, tzinfo=timezone.utc) + timedelta(days=i)).strftime("%Y-%m-%dT%H:%M:%SZ")
        c.execute("INSERT INTO match (id, kickoff_utc, home_id, away_id, league_id, season_id, status, ft_home, ft_away, corners_home, corners_away) VALUES (?,?,?,?,1,1,'finished',1,0,?,4)",
                  (i, ko, 1 + i % 4, 5 + i % 3, 5 + i % 5))
    X, y, ids = M.table(c, "2022-12-31T00:00:00Z")
    c.execute("UPDATE match SET corners_home=20, ft_home=7 WHERE id=59")
    X2, y2, _ = M.table(c, "2022-12-31T00:00:00Z")
    import numpy as np

    assert X.shape == (60, len(M.NAMES)) and np.array_equal(X, X2, equal_nan=True) and y[-1] != y2[-1]
    assert np.isnan(X[0, M.NAMES.index("ech")]) and np.isfinite(X[-1, M.NAMES.index("ech")])


def test_refresh_without_a_clock_and_once_a_day(monkeypatch):
    """Rularea reală cheamă ``refresh`` fără oră: pe 1.01.2027 cădea de fiecare dată și proba nu aduna nimic."""
    c = _db(monkeypatch, 11.8)
    assert C.refresh(c, None) == 1 and C.refresh(c, None) is None
