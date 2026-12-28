import random
import sqlite3
from datetime import datetime, timedelta, timezone

from betpredict.ingest import corners as CO
from betpredict.ingest.understat import load_xg
from betpredict.lab import signals as S
from betpredict.store import db as DB

NOW = datetime(2026, 12, 28, 8, 0, tzinfo=timezone.utc)


def _side(xg, sot, ck, est=False):
    return {"expected_goals": xg, "xg": {"actual": xg, "estimated": est}, "shots_on_target": sot, "total_shots": 11, "big_chances": 2, "corner_kicks": ck}


class Client:
    def __init__(self):
        self.asked = []

    def get(self, path):
        mid = int(path.split("/")[1])
        self.asked.append(mid)
        if mid == 9:
            raise RuntimeError("cădere")
        return {"stats": {"home": _side(1.19, 6, 4), "away": _side(2.84, 5, 6), "first_half": {"home": {"corner_kicks": 2}, "away": {"corner_kicks": 1}}}}


def _conn():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    CO.ensure(c)
    return c


def _match(c, mid, ko, corners=None, raw=None):
    c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, home_id, away_id, status, ft_home, ft_away, corners_home, corners_away, corners_ht_home, raw_json) "
              "VALUES (?,?,?,?,1,2,'finished',1,0,?,?,?,?)", (mid, ko, "A", "B", corners, corners, corners, raw))
    if corners is not None:
        c.execute("INSERT INTO corner_fetch (match_id, fetched_at, ok) VALUES (?,?,1)", (mid, ko))


def test_xg_comes_with_corners_and_history_is_filled_once():
    c, cl = _conn(), Client()
    _match(c, 1, "2026-12-27T15:00:00Z")                                   # nou: cornere + xG din același răspuns
    _match(c, 2, "2026-11-01T15:00:00Z", corners=7)                        # cornere deja citite: doar xG
    _match(c, 3, "2026-11-02T15:00:00Z", corners=7, raw='{"has_xg":false}')  # BSD spune că nu are xG: nu se cere
    _match(c, 9, "2026-11-03T15:00:00Z", corners=7)                        # cerere căzută: se reia data viitoare
    rep = CO.collect(c, cl, 3, 50, NOW)
    assert sorted(cl.asked) == [1, 2, 9] and rep["xg"] == 2 and rep["ok"] == 1
    assert load_xg(c) == {1: (1.19, 2.84), 2: (1.19, 2.84)}
    assert c.execute("SELECT corners_home, corners_ht_home FROM match WHERE id=1").fetchone()[:] == (4, 2)
    assert c.execute("SELECT corners_home FROM match WHERE id=2").fetchone()[0] == 7
    assert c.execute("SELECT value FROM match_stats WHERE match_id=2 AND team_side='away' AND key='shots_on_target'").fetchone()[0] == 5
    cl.asked.clear()
    CO.collect(c, cl, 3, 50, NOW)
    assert cl.asked == [9]


def test_estimated_or_missing_xg_is_not_stored():
    assert "xg" not in CO.parse_shots({"stats": {"home": _side(1.0, 3, 1, est=True), "away": _side(1.0, 3, 1)}})["home"]
    assert CO.parse_shots({"stats": {"home": {}}}) == {} and CO.parse_shots(None) == {}


def test_evaluate_finds_real_signal_and_rejects_noise():
    rnd = random.Random(3)
    good, noise = [], []
    for i in range(4000):
        ko = (datetime(2026, 7, 1) + timedelta(hours=i)).isoformat()
        for k in S.KEYS:
            x = rnd.gauss(0, 1)
            y = int(rnd.random() < 1 / (1 + 2.718 ** -(0.8 * x)))
            good.append((i, ko, k, 0.5, x, y))
            noise.append((i, ko, k, 0.5, rnd.gauss(0, 1), y))
    assert S.evaluate(good)["verdict"] == "helps"
    assert S.evaluate(noise)["verdict"] == "no"
    assert S.evaluate(good[:300])["verdict"] == "wait" and S.evaluate([])["verdict"] == "wait"


def test_form_is_strictly_pre_match():
    rows = [(i, 1, 2, 2.0, 0.5) for i in range(8)]
    a, b = S._form(rows), S._form(rows[:-1] + [(7, 1, 2, 9.0, 9.0)])
    assert min(a) == S.XG_MIN and a == b and a[7][0] > 0


def test_weekly_store_and_due():
    c = _conn()
    assert S.due(c, NOW)
    S.run_db(c, NOW)
    assert not S.due(c, NOW + timedelta(days=5)) and S.due(c, NOW + timedelta(days=7))
    assert {s["verdict"] for s in S.load(c)["sources"]} == {"wait"}
