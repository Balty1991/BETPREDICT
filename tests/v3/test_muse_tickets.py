import json
import sqlite3
from datetime import date, datetime, timezone

from betpredict.builder import muse_tickets as M
from betpredict.store import db as DB

PICKS = {"days": {"2026-11-14": {"tickets": [
    {"variant": "m10", "target": 10, "legs": [
        {"home": "Alpha", "away": "Beta", "market": "1x2", "selection": "HOME", "line": 0, "odds": 2.0, "reason": "formă bună"},
        {"home": "Gamma", "away": "Delta", "market": "over_under", "selection": "UNDER", "line": 2.5, "odds": 1.8, "reason": "meci închis"}]},
    {"variant": "m50", "target": 50, "legs": [
        {"home": "Alpha", "away": "Beta", "market": "btts", "selection": "YES", "line": 0, "odds": 1.9, "reason": "ambele marchează"}]},
    {"variant": "m100", "target": 100, "legs": [
        {"home": "Necunoscut", "away": "Nimeni", "market": "1x2", "selection": "HOME", "line": 0, "odds": 3.0, "reason": "meci lipsă"}]},
]}}}


def _db():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    for i, (h, a) in enumerate([("Alpha", "Beta"), ("Gamma", "Delta")], start=1):
        c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) VALUES (?, '2026-11-14T18:00:00Z', ?, ?, 'notstarted')", (i, h, a))
    c.commit()
    return c


def test_muse_build_inserts_and_skips_unknown(monkeypatch, tmp_path):
    p = tmp_path / "picks.json"
    p.write_text(json.dumps(PICKS), encoding="utf-8")
    monkeypatch.setattr(M, "PICKS_PATH", p)
    c = _db()
    now = datetime(2026, 11, 14, 8, tzinfo=timezone.utc)
    rep = M.build(c, date(2026, 11, 14), now)
    assert rep["tickets"] == 2  # m100 are un meci lipsă → sărit întreg
    rows = c.execute("SELECT variant, total_odds, status, created_by FROM ticket WHERE kind='muse' ORDER BY variant").fetchall()
    assert [(r["variant"], r["total_odds"]) for r in rows] == [("m10", 3.6), ("m50", 1.9)]
    legs = c.execute("SELECT market, selection, odds FROM ticket_leg ORDER BY rowid").fetchall()
    assert [(l["market"], l["selection"]) for l in legs] == [("1x2|0", "HOME"), ("over_under|2.5", "UNDER"), ("btts|0", "YES")]
    assert M.build(c, date(2026, 11, 14), now)["tickets"] == 0  # idempotent


def test_muse_stats_after_settlement(monkeypatch, tmp_path):
    p = tmp_path / "picks.json"
    p.write_text(json.dumps(PICKS), encoding="utf-8")
    monkeypatch.setattr(M, "PICKS_PATH", p)
    c = _db()
    now = datetime(2026, 11, 14, 8, tzinfo=timezone.utc)
    M.build(c, date(2026, 11, 14), now)
    c.execute("UPDATE ticket SET status='won' WHERE variant='m10'")
    c.execute("UPDATE ticket SET status='lost' WHERE variant='m50'")
    c.execute("UPDATE ticket_leg SET result='won'")
    c.execute("UPDATE ticket_leg SET result='lost' WHERE market='btts|0'")
    c.commit()
    s = M.stats_doc(c, now)
    tot = s["total"]
    assert tot["n"] == 2 and tot["won"] == 1 and tot["pending"] == 0
    assert tot["roi"] == round(3.6 / 2 - 1, 4)
    assert tot["legs_hit"] == 2 and tot["legs_settled"] == 3
    m5 = next(t for t in s["tiers"] if t["variant"] == "m5")  # cota reală 3,60: nu se numără la ~10
    assert m5["won"] == 1 and m5["n"] == 2 and m5["legs_hit"] == 2
    assert sum(t["n"] for t in s["tiers"]) == tot["n"]
    doc = M.muse_doc(c, date(2026, 11, 14))
    assert doc["schema"] == "betpredict.muse.v1" and len(doc["today"]) == 2 and len(doc["history"]) == 2


def test_muse_multiday_ticket_matches_future_leg(monkeypatch, tmp_path):
    # Bilet pe orizont de 5 zile: selecția din ziua +5 trebuie potrivită, nu sărită.
    picks = {"days": {"2026-11-14": {"tickets": [
        {"variant": "m10", "target": 10, "legs": [
            {"home": "Alpha", "away": "Beta", "date": "2026-11-14", "market": "1x2",
             "selection": "HOME", "line": 0, "odds": 2.0, "reason": "azi"},
            {"home": "Epsilon", "away": "Zeta", "date": "2026-11-19", "market": "1x2",
             "selection": "HOME", "line": 0, "odds": 1.5, "reason": "peste 5 zile"}]}]}}}
    p = tmp_path / "picks.json"
    p.write_text(json.dumps(picks), encoding="utf-8")
    monkeypatch.setattr(M, "PICKS_PATH", p)
    c = _db()
    c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, status) "
              "VALUES (3, '2026-11-19T18:00:00Z', 'Epsilon', 'Zeta', 'notstarted')")
    c.commit()
    now = datetime(2026, 11, 14, 8, tzinfo=timezone.utc)
    assert M.build(c, date(2026, 11, 14), now)["tickets"] == 1
    # A doua zi biletul încă în joc rămâne vizibil în documentul publicat.
    doc = M.muse_doc(c, date(2026, 11, 15))
    assert len(doc["today"]) == 1 and doc["today"][0]["status"] == "pending"


def test_real_tier_uses_actual_odds():
    """20.12: „~500” cu cota 36,68 a câștigat și umfla treapta ~500."""
    assert [M.real_tier(x) for x in (2.85, 8.97, 25.99, 34.97, 36.68, 96.39, 242.9, 536)] == ["m5", "m10", "m50", "m50", "m50", "m100", "m500", "m500"]


def test_muse_extra_variant_with_label_built_but_not_counted(monkeypatch, tmp_path):
    # Variante extra (29.12.2026, ex. biletele „Contra”): au „label”, se construiesc și se
    # publică cu identitatea lor, dar NU intră în statistica duelului. Fără label → sărite.
    picks = {"days": {"2026-11-14": {"tickets": [
        {"variant": "m10", "target": 10, "legs": [
            {"home": "Alpha", "away": "Beta", "market": "1x2", "selection": "HOME", "line": 0, "odds": 2.0, "reason": "formă bună"}]},
        {"variant": "contra1", "label": "Contra · Test", "target": 999, "legs": [
            {"home": "Gamma", "away": "Delta", "market": "over_under", "selection": "UNDER", "line": 0.5, "odds": 9.0, "reason": "contra"}]},
        {"variant": "necunoscut", "legs": [
            {"home": "Alpha", "away": "Beta", "market": "1x2", "selection": "HOME", "line": 0, "odds": 2.0, "reason": "fără label"}]},
    ]}}}
    p = tmp_path / "picks.json"
    p.write_text(json.dumps(picks), encoding="utf-8")
    monkeypatch.setattr(M, "PICKS_PATH", p)
    c = _db()
    now = datetime(2026, 11, 14, 8, tzinfo=timezone.utc)
    assert M.build(c, date(2026, 11, 14), now)["tickets"] == 2  # m10 + contra1; „necunoscut” e sărit
    assert M.build(c, date(2026, 11, 14), now)["tickets"] == 0  # idempotent și pe variantele extra
    row = c.execute("SELECT target_odds, notes FROM ticket WHERE kind='muse' AND variant='contra1'").fetchone()
    notes = json.loads(row["notes"])
    assert row["target_odds"] == 999
    assert notes["contra"] is True and notes["duel"] is False and notes["label"] == "Contra · Test"
    doc = M.muse_doc(c, date(2026, 11, 14))
    extra = next(x for x in doc["today"] if x["variant"] == "contra1")  # variant-ul NU e rescris pe trepte
    assert extra["variant_label"] == "Contra · Test"
    # nici după decontare biletul contra nu intră în statistica duelului
    c.execute("UPDATE ticket SET status='lost'")
    c.execute("UPDATE ticket_leg SET result='lost'")
    c.commit()
    s = M.stats_doc(c, now)
    assert s["total"]["n"] == 1 and s["total"]["lost"] == 1  # doar m10
    assert sum(t["n"] for t in s["tiers"]) == 1


def test_muse_contra_withdrawn_when_removed_from_picks(monkeypatch, tmp_path):
    # 29.12.2026: Alin a cerut ștergerea biletelor „Contra” din aplicație. Scoase din picks,
    # la următorul build biletul pending devine 'replaced' și dispare din muse_doc;
    # biletul de duel din aceeași zi NU e atins de retragere.
    picks = {"days": {"2026-11-14": {"tickets": [
        {"variant": "m10", "target": 10, "legs": [
            {"home": "Alpha", "away": "Beta", "market": "1x2", "selection": "HOME", "line": 0, "odds": 2.0, "reason": "formă bună"}]},
        {"variant": "contra1", "label": "Contra · Test", "target": 999, "legs": [
            {"home": "Gamma", "away": "Delta", "market": "over_under", "selection": "UNDER", "line": 0.5, "odds": 9.0, "reason": "contra"}]},
    ]}}}
    p = tmp_path / "picks.json"
    p.write_text(json.dumps(picks), encoding="utf-8")
    monkeypatch.setattr(M, "PICKS_PATH", p)
    c = _db()
    now = datetime(2026, 11, 14, 8, tzinfo=timezone.utc)
    assert M.build(c, date(2026, 11, 14), now)["tickets"] == 2
    # varianta contra dispare din picks → următorul build o retrage
    picks["days"]["2026-11-14"]["tickets"] = picks["days"]["2026-11-14"]["tickets"][:1]
    p.write_text(json.dumps(picks), encoding="utf-8")
    rep = M.build(c, date(2026, 11, 14), now)
    assert rep["withdrawn"] == 1 and rep["tickets"] == 0
    st = {r["variant"]: r["status"] for r in c.execute("SELECT variant, status FROM ticket WHERE kind='muse'")}
    assert st == {"m10": "pending", "contra1": "replaced"}  # duelul rămâne neatins
    doc = M.muse_doc(c, date(2026, 11, 14))
    assert len(doc["today"]) == 1 and all(x["variant"] != "contra1" for x in doc["today"])
    assert all(x["variant"] != "contra1" for x in doc["history"])  # 'replaced' nu intră nici în istoric
    # idempotent: a doua rulare nu mai retrage nimic
    assert M.build(c, date(2026, 11, 14), now)["withdrawn"] == 0


def test_started_match_is_not_put_on_a_ticket(tmp_path, monkeypatch):
    import sqlite3
    from datetime import date, datetime, timezone

    from betpredict.builder import muse_tickets as M
    from betpredict.store import db as DB

    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    for mid, home, ko in ((1, "Sydney", "2026-12-24T08:40:00Z"), (2, "Porto", "2026-12-24T20:00:00Z")):
        c.execute("INSERT INTO match (id, kickoff_utc, home_id, away_id, home_name, away_name, status) VALUES (?,?,1,2,?,'X','notstarted')", (mid, ko, home))
    leg = lambda h: {"home": h, "away": "X", "market": "1x2", "selection": "HOME", "odds": 1.5}  # noqa: E731
    monkeypatch.setattr(M, "_load_picks", lambda: {"days": {"2026-12-24": {"tickets": [
        {"variant": "m10", "legs": [leg("Sydney"), leg("Porto")]}, {"variant": "m50", "legs": [leg("Porto")]}]}}})
    assert M.build(c, date(2026, 12, 24), datetime(2026, 12, 24, 14, 37, tzinfo=timezone.utc))["tickets"] == 1
