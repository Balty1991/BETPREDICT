"""api/leg_watch.json: cota de acum pe selecție, doar la meciurile apropiate și doar dacă a fost citită de curând."""
from datetime import datetime, timezone

from betpredict.publish.leg_watch import doc, key, last_legs, opposite
from betpredict.publish.outputs import SB_ROBOT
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


def test_opposite_covers_every_result_or_nothing():
    off = {("Handicap asiatic", "A (-1.5)"): 2.1, ("Handicap asiatic", "B (1.5)"): 1.7, ("Handicap asiatic", "B (0.5)"): 1.3,
           ("Egal - Pariul se rambursează (DNB)", "A"): 1.4, ("Egal - Pariul se rambursează (DNB)", "B"): 2.8}
    go = lambda m, o: opposite(m, o, "A FC", "B FC", off)  # noqa: E731
    assert go("Final", "1") == ("Șansă dublă", "X2") and go("Șansă dublă", "12") == ("Final", "X")
    assert go("Total cornere", "Peste 8.5") == ("Total cornere", "Sub 8.5") and go("Ambele echipe marchează", "Da")[1] == "Nu"
    assert go("Handicap asiatic", "A (-1.5)") == ("Handicap asiatic", "B (1.5)")
    assert go("Egal - Pariul se rambursează (DNB)", "A") == ("Egal - Pariul se rambursează (DNB)", "B")
    for m, o in (("Interval goluri", "2-4"), ("Peste x goluri; Peste y cornere", "Peste 0.5; Peste 7.5"), ("1X2 & Total goluri", "1 & Peste 1.5"), ("Prima repriză - Final", "1")):
        assert go(m, o) is None


def test_results_of_settled_legs_reach_the_phone():
    conn = connect(":memory:")
    init_db(conn)
    conn.execute("INSERT INTO ticket(id, day, kind, variant, total_odds, status, created_at) VALUES (1,'2026-12-28','acca_sa','sa50',60,'pending','2026-12-28T05:00:00Z')")
    for i, ko, res in ((1, "2026-12-28T13:00:00Z", "won"), (2, "2026-12-28T17:30:00Z", None), (3, "2026-12-20T13:00:00Z", "won")):
        conn.execute("INSERT INTO match(id, kickoff_utc, home_name, away_name, status) VALUES (?,?,'A','B','notstarted')", (i, ko))
        conn.execute("INSERT INTO ticket_leg(ticket_id, match_id, market, selection, odds, result) VALUES (1,?,'over_under|2.5','UNDER',1.5,?)", (i, res))
    assert last_legs(conn, NOW)[1] == {"1|over_under|2.5|UNDER": "won"}


def test_opposite_stays_without_price_after_kickoff():
    conn = connect(":memory:")
    init_db(conn)
    conn.execute("ALTER TABLE sb_offer ADD COLUMN ref TEXT")  # coloana o adaugă citirea ofertei Superbet
    conn.execute("INSERT INTO ticket(id, day, kind, variant, total_odds, status, created_at) VALUES (1,'2026-12-28','acca_sa','sa10',4,'pending','2026-12-28T05:00:00Z')")
    for i, ko in ((1, "2026-12-28T15:00:00Z"), (2, "2026-12-28T17:30:00Z")):
        conn.execute("INSERT INTO match(id, kickoff_utc, home_name, away_name, status) VALUES (?,?,'A','B','notstarted')", (i, ko))
        conn.execute("INSERT INTO ticket_leg(ticket_id, match_id, market, selection, odds) VALUES (1,?,'1x2','HOME',2.0)", (i,))
        for m, o, price in (("Final", "1", 2.0), ("Șansă dublă", "X2", 1.7)):
            conn.execute("INSERT INTO sb_offer(match_id, market_id, market_name, outcome, price, observed_at) VALUES (?,?,?,?,?,'2026-12-28T14:50:00Z')",
                         (i, SB_ROBOT["1x2"] if m == "Final" else None, m, o, price))
    o = last_legs(conn, NOW)[0]
    assert o["1|1x2|0|HOME"] == {"m": "Șansă dublă", "o": "X2"} and o["2|1x2|0|HOME"]["p"] == 1.7
