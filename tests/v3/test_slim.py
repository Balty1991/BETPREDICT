"""Curățarea cotelor repetate (store/slim.py): cititorii văd exact la fel, celelalte surse rămân neatinse."""

from betpredict.store import repo
from betpredict.store.db import connect, init_db
from betpredict.store.slim import once


def _row(src, x, at, oc="HOME"):
    return {"match_id": 1, "market": "1x2", "line": 0, "period": "FT", "outcome": oc, "decimal": x, "opening_decimal": None,
            "previous_decimal": None, "movement": None, "source": src, "observed_at": f"2026-12-01T{at:02d}:00:00Z"}


def test_sterge_doar_repetarile_exacte(tmp_path):
    conn = connect(tmp_path / "d.db")
    init_db(conn)
    conn.execute("INSERT INTO match (id, kickoff_utc) VALUES (1, '2026-12-02T18:00:00Z')")
    b = "bsd_bestbook:"
    repo.insert_odds(conn, [_row(b + "a", 2.0, 1), _row(b + "a", 2.0, 2), _row(b + "a", 2.1, 3), _row(b + "c", 2.1, 4), _row(b + "c", 2.1, 5),
                            _row(b + "a", 2.1, 6), _row(b + "a", 2.1, 7), _row(b + "a", 3.0, 2, "DRAW"),
                            _row("bsd:pinnacle", 1.9, 1), _row("bsd:pinnacle", 1.9, 2), _row("superbet", 1.8, 1), _row("superbet", 1.8, 2)])
    conn.commit()
    before = repo.latest_best_books(conn, [1])
    assert once(conn)["deleted"] == 3
    assert repo.latest_best_books(conn, [1]) == before == {1: {"1x2": {"HOME": "a", "DRAW": "a"}}}
    left = [(r[0][len(b):], r[1], r[2][11:13]) for r in conn.execute(
        "SELECT source, decimal, observed_at FROM odds_snapshot WHERE source LIKE 'bsd_bestbook:%' AND outcome='HOME' ORDER BY observed_at")]
    assert left == [("a", 2.0, "01"), ("a", 2.1, "03"), ("c", 2.1, "04"), ("a", 2.1, "06")]
    assert conn.execute("SELECT COUNT(*) FROM odds_snapshot WHERE source IN ('superbet','bsd:pinnacle')").fetchone()[0] == 4
    assert once(conn) == {}  # o singură dată
