"""Colectare pasivă Superbet: ligile urmărite pentru cornere (Championship, Conference League)
și derby-urile locale semnalate de BSD pentru cartonașe primesc citiri de detaliu, ca prețurile
lor să ajungă în arhiva de închidere și când Robotul n-are nimic de spus pe meciurile lor."""
import json

from betpredict.ingest.superbet import PASSIVE_LEAGUES, _passive_watch
from betpredict.store import connect, init_db

START, END = "2026-12-19T00:00:00Z", "2026-12-22T00:00:00Z"


def _db(tmp_path):
    conn = connect(tmp_path / "t.db")
    init_db(conn)
    return conn


def _match(conn, mid, league_id, ko, raw=None):
    conn.execute(
        "INSERT INTO match(id, league_id, kickoff_utc, home_name, away_name, status, raw_json) "
        "VALUES (?,?,?,?,?,?,?)",
        (mid, league_id, ko, f"Gazde {mid}", f"Oaspeti {mid}", "notstarted", raw))


def test_passive_watch_ligi_si_derbyuri(tmp_path):
    conn = _db(tmp_path)
    for lid, name in [(12, "Championship"), (83, "Conference League"),
                      (57, "USL Championship"), (2, "Liga Portugal Betclic")]:
        conn.execute("INSERT OR IGNORE INTO league(id, name) VALUES (?,?)", (lid, name))
    _match(conn, 1, 12, "2026-12-20T15:00:00Z")                                    # Championship
    _match(conn, 2, 83, "2026-12-20T18:00:00Z")                                    # Conference League
    _match(conn, 3, 57, "2026-12-20T18:00:00Z")                                    # USL: nume apropiat, NU
    _match(conn, 4, 2, "2026-12-20T18:00:00Z", json.dumps({"is_local_derby": True}))
    _match(conn, 5, 2, "2026-12-20T18:00:00Z", json.dumps({"is_local_derby": False}))
    _match(conn, 6, 12, "2026-12-30T18:00:00Z")                                    # în afara ferestrei
    _match(conn, 7, 2, "2026-12-21T18:00:00Z")                                     # fără raw_json
    assert _passive_watch(conn, START, END) == [1, 2, 4]


def test_passive_watch_raw_json_stricat_nu_crapa(tmp_path):
    conn = _db(tmp_path)
    _match(conn, 1, 2, "2026-12-20T18:00:00Z", "{nu e json")
    assert _passive_watch(conn, START, END) == []


def test_passive_leagues_exacte():
    # „USL Championship" și alte nume apropiate NU trebuie să intre: potrivirea e pe nume exact.
    assert PASSIVE_LEAGUES == ("Championship", "Conference League")
