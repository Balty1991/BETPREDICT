"""„Ce s-a schimbat” la meci și „Unde ne ținem de cuvânt”."""
import json
import sqlite3
from datetime import datetime, timezone

from betpredict.publish.match_analysis import match_news
from betpredict.publish.skill import doc

NOW = datetime(2026, 12, 29, 12, tzinfo=timezone.utc)


def _db():
    c = sqlite3.connect(":memory:")
    c.executescript("""CREATE TABLE odds_snapshot(match_id, market, line, period, outcome, decimal, source, observed_at);
        CREATE TABLE match_context(match_id, context_json);
        CREATE TABLE match(id, league_id); CREATE TABLE league(id, name);
        CREATE TABLE prediction(match_id, market, p_calibrated, p_market_novig, odds_shown, result, day, shown_on_page);""")
    return c


def _odds(c, mid, mk, oc, x, at, line=0):
    c.execute("INSERT INTO odds_snapshot VALUES (?,?,?,'FT',?,?,'superbet',?)", (mid, mk, line, oc, x, at))


def test_news_moves_absences_lineups():
    c = _db()
    _odds(c, 1, "1x2", "HOME", 1.90, "2026-12-27T08:00:00Z")
    _odds(c, 1, "1x2", "HOME", 1.80, "2026-12-28T10:00:00Z")  # prețul de acum o zi
    _odds(c, 1, "1x2", "HOME", 1.60, "2026-12-29T11:00:00Z")
    for oc, a, b in (("YES", 1.7, 1.9), ("NO", 2.1, 1.9)):
        _odds(c, 1, "btts", oc, a, "2026-12-28T10:00:00Z")
        _odds(c, 1, "btts", oc, b, "2026-12-29T11:00:00Z")
    _odds(c, 2, "1x2", "HOME", 1.80, "2026-12-29T10:00:00Z")  # ofertă nouă: fără comparație
    _odds(c, 2, "1x2", "HOME", 1.50, "2026-12-29T11:00:00Z")
    c.execute("INSERT INTO match_context VALUES (1,?)", (json.dumps({
        "absences": {"home": [{"player": "vechi", "status": "injured"}]},
        "lineups": {"status": "confirmed", "formation": {"home": "4-3-3", "away": "3-5-2"},
                    "unavailable": {"home": [{"short_name": "A. B", "status": "injured", "imp": 0.9}, {"short_name": "C", "status": "doubtful"}], "away": []}}}),))
    n = match_news(c, [1, 2], NOW)
    assert [(m["label"], m["from"], m["to"]) for m in n[1]["moves"]] == [("GG", 1.7, 1.9), ("1", 1.8, 1.6)]
    assert n[1]["out"] == {"home": [{"name": "A. B", "key": True}], "away": []} and n[1]["lineups"]["home"] == "4-3-3"
    assert n[2] == {"moves": [], "since": None, "out": {"home": [], "away": []}, "lineups": None}


def test_skill_uses_display_rule_and_needs_enough_matches():
    c = _db()
    c.executemany("INSERT INTO league VALUES (?,?)", [(1, "Bună"), (2, "Mică"), (3, "Slabă")])
    for i in range(200):
        lg = 1 if i < 100 else 2 if i < 110 else 3
        c.execute("INSERT INTO match VALUES (?,?)", (i, lg))
        won = i % 2 == 0 if lg != 3 else i % 10 == 0
        c.execute("INSERT INTO prediction VALUES (?,'btts',0.9,0.5,1.8,?,'2026-12-01','predictii')", (i, "won" if won else "lost"))
    d = doc(c, NOW)
    by = {r["name"]: r for r in d["leagues"]}
    assert set(by) == {"Bună", "Slabă"} and d["few"] == 1
    assert by["Bună"]["said"] == 0.52 and by["Bună"]["verdict"] == "cum" and by["Slabă"]["verdict"] == "sub"
    assert doc(_db(), NOW)["all"] is None
