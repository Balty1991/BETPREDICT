"""api/leg_watch.json: cota de acum pe selecție, doar la meciurile apropiate și doar dacă a fost citită de curând."""
from datetime import datetime, timezone

from betpredict.publish.leg_watch import doc, key
from betpredict.store import repo
from betpredict.store.db import connect, init_db

NOW = datetime(2026, 12, 28, 16, 0, tzinfo=timezone.utc)


def test_key_matches_the_app():
    assert key(5, "over_under", 2.5, "OVER") == "5|over_under|2.5|OVER"
    assert key(5, "1x2", None, "HOME") == "5|1x2|0|HOME"
    assert key(5, "over_under", "2.0", "OVER") == "5|over_under|2|OVER"


def test_only_near_matches_with_fresh_prices():
    conn = connect(":memory:")
    init_db(conn)
    for i, ko, read in ((1, "2026-12-28T18:00:00Z", "2026-12-28T15:40:00Z"), (2, "2026-12-29T18:00:00Z", "2026-12-28T15:40:00Z"),
                        (3, "2026-12-28T18:00:00Z", "2026-12-28T11:00:00Z")):
        conn.execute("INSERT INTO match(id, kickoff_utc, home_name, away_name, status) VALUES (?,?,'A','B','notstarted')", (i, ko))
        conn.execute("INSERT INTO ext_event(source, match_id, ext_id, checked_at, detail_at) VALUES ('superbet',?,?,?,?)", (i, i * 10, read, read))
        repo.insert_odds(conn, [{"match_id": i, "market": "1x2", "line": 0.0, "period": "FT", "outcome": o, "decimal": x, "opening_decimal": None, "previous_decimal": None,
                                 "movement": None, "source": "superbet", "observed_at": read} for o, x in (("HOME", 1.7), ("DRAW", 3.6), ("AWAY", 5.0))])
    conn.commit()
    d = doc(conn, NOW)
    assert d["odds"] == {"1|1x2|0|HOME": 1.7, "1|1x2|0|DRAW": 3.6, "1|1x2|0|AWAY": 5.0}
    assert d["out"] == {}
