from betpredict.pipeline.daily import backfill_league_names, parse_league_detail
from betpredict.store import db


class FakeClient:
    def __init__(self, data):
        self.data, self.calls = data, []

    def get(self, path, **kw):
        self.calls.append(path)
        lid = int(path.strip("/").split("/")[1])
        if lid not in self.data:
            raise RuntimeError("404")
        return self.data[lid]


def test_parse_variants():
    assert parse_league_detail({"name": "Chance Liga", "country": "Czech Republic"}) == {"name": "Chance Liga", "country": "Czech Republic"}
    assert parse_league_detail({"league": {"name": "X", "country": {"name": "Y"}}}) == {"name": "X", "country": "Y"}
    assert parse_league_detail(None) == {}


def test_backfill(tmp_path):
    conn = db.connect(tmp_path / "t.db")
    db.init_db(conn)
    conn.execute("INSERT INTO match (id, league_id, kickoff_utc, home_name, away_name) VALUES (1, 99, '2026-10-11T12:00:00Z', 'Bohemians', 'Banik')")
    conn.execute("INSERT INTO match (id, league_id, kickoff_utc, home_name, away_name) VALUES (2, 98, '2026-10-11T12:00:00Z', 'A', 'B')")
    c = FakeClient({99: {"name": "Czech First League", "country": "Czech Republic"}})
    assert backfill_league_names(conn, c) == 1
    assert tuple(conn.execute("SELECT name, country FROM league WHERE id=99").fetchone()) == ("Czech First League", "Czech Republic")


def test_widget_pick_prefers_upcoming():
    from betpredict.publish.best_pick import widget_pick
    mk = lambda i, ko, res: {"match_id": i, "home": f"H{i}", "away": "A", "league": "L", "kickoff_utc": ko, "label": "1", "odds": 1.5, "p": 0.7, "result": res}
    top = {"generated_at": "2026-10-11T12:00:00Z", "days": {"2026-10-11": [mk(1, "2026-10-11T11:00:00Z", "won"), mk(2, "2026-10-11T15:00:00Z", None), mk(3, "2026-10-11T16:00:00Z", None)]}}
    assert widget_pick(top)["pick"]["match_id"] == 2
    top["generated_at"] = "2026-10-11T18:00:00Z"
    assert widget_pick(top)["pick"]["match_id"] == 3  # toate începute: ultima
    assert widget_pick({**top, "days": {}})["pick"] is None
