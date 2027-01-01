import json
import sqlite3
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

from betpredict.builder import week_tickets as W
from betpredict.store import db as DB

NOW, DAY = datetime(2026, 12, 28, 6, 20, tzinfo=timezone.utc), date(2026, 12, 28)


def _db(days=6, per_day=14):
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    c.execute("INSERT INTO league (id, name) VALUES (900, 'Cupa X Cup')")
    mid = 0
    for d in range(days):
        for i in range(per_day):
            mid += 1
            ko = f"2026-12-{29 + d}T15:00:00Z" if d < 3 else f"2027-01-0{d - 2}T15:00:00Z"
            c.execute("INSERT INTO match (id, kickoff_utc, home_name, away_name, league_id, status) VALUES (?,?,?,?,?,'notstarted')",
                      (mid, ko, f"Gazde{mid}", f"Oaspeti{mid}", None))
            for mk, ln, oc, o in (("1x2", 0, "HOME", 1.44 + i / 500), ("1x2", 0, "DRAW", 5.0), ("1x2", 0, "AWAY", 8.0),
                                  ("over_under", 2.5, "OVER", 1.9), ("over_under", 2.5, "UNDER", 1.95), ("over_under", 1.5, "OVER", 1.25), ("over_under", 1.5, "UNDER", 4.1)):
                c.execute("INSERT INTO odds_snapshot (match_id, source, market, line, period, outcome, decimal, observed_at) VALUES (?,'bsd:pinnacle',?,?,'FT',?,?,'2026-12-28T05:00:00Z')",
                          (mid, mk, ln, oc, o))
            # „Final” la prețul Pinnacle (sub prețul corect, prin marjă) și total goluri: câte o piață pentru fiecare interval de cote
            for k, (mn, oc, pr) in enumerate((("Final", "1", 1.43 + i / 500), ("Final", "X", 4.8), ("Final", "2", 7.5), ("Total goluri", "Peste 1.5", 1.25))):
                c.execute("INSERT INTO sb_offer (match_id, market_id, market_name, outcome, line, price, observed_at) VALUES (?,?,?,?,0,?,'2026-12-28T05:30:00Z')",
                          (mid, str(k), mn, oc.replace("1", f"Gazde{mid}") if mn == "x" else oc, pr))
    c.commit()
    return c


def _legs(c, tid):
    return [r[0] for r in c.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (tid,))]


def _patch_teams(monkeypatch):
    from betpredict.builder import market_settle as MS

    monkeypatch.setattr(MS, "teams", lambda raw, home=None: ("Gazde", "Oaspeti"))


def test_always_live_and_refill(monkeypatch):
    _patch_teams(monkeypatch)
    c = _db()
    monkeypatch.setattr(W, "SLOTS", tuple(replace(s, live=min(2, s.live)) for s in W.SLOTS))
    rep = W.build(c, DAY, NOW)
    assert rep["tickets"] == 8 and [len(rep[v]) for v in ("w1", "w2", "week", "w3", "w4", "w5")] == [2, 2, 2, 1, 1, 1] and "skipped" in rep["w5"][0], rep
    ts = c.execute("SELECT * FROM ticket ORDER BY id").fetchall()
    goals = [s for s in W.SLOTS if not s.sa_only]  # aici nu sunt meciuri SuperAvantaj
    slots = [*goals, *goals[2:]]
    assert [(t["kind"], t["variant"], t["created_by"]) for t in ts] == [(s.kind, s.variant, s.by) for s in slots]
    sets = [set(_legs(c, t["id"])) for t in ts]
    assert all(s.legs[0] <= len(x) <= s.legs[1] for s, x in zip(slots, sets)), [len(x) for x in sets]
    assert all(s.total[0] <= t["total_odds"] <= s.total[1] for s, t in zip(slots, ts))
    assert all(len(a & b) <= W.MAX_SHARED for i, a in enumerate(sets) for b in sets[:i])
    for t in ts:
        per = [r[0] for r in c.execute("SELECT COUNT(*) FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE ticket_id=? GROUP BY substr(m.kickoff_utc,1,10)", (t["id"],))]
        assert (len(per) == 3 and max(per) <= 4) if t["variant"] == "w1" else (max(per) <= W.PER_DAY and len(per) == 6), (t["variant"], per)
    n2 = json.loads(ts[3]["notes"])
    assert json.loads(ts[0]["notes"])["superbonus"] >= 0.8 and n2["superbonus"] >= 0.35 and n2["payout_bonus"] > ts[3]["total_odds"]
    assert min(r[0] for r in c.execute("SELECT odds FROM ticket_leg")) >= 1.42  # toate intră la SuperBonus
    again = W.build(c, DAY, NOW)
    assert (again["tickets"], again["active"]) == (0, 8)
    # o selecție pierdută: biletul nu mai contează și vine altul; celelalte rămân neatinse
    c.execute("UPDATE ticket_leg SET result='lost' WHERE rowid=(SELECT MIN(rowid) FROM ticket_leg WHERE ticket_id=?)", (ts[2]["id"],))
    rep = W.build(c, DAY, NOW + timedelta(hours=1))
    assert rep["tickets"] == 1 and rep["active"] == 7 and "w1" in rep


def test_waits_when_too_few_matches(monkeypatch):
    _patch_teams(monkeypatch)
    c = _db(days=1)  # o singură zi: cel mult 6 meciuri pe zi, deci nu ajung
    rep = W.build(c, DAY, NOW)
    assert rep["tickets"] == 0 and "skipped" in rep["w1"][0]


def test_upcoming_filters():
    c = _db(days=1, per_day=4)
    c.execute("UPDATE match SET kickoff_utc='2026-12-28T07:00:00Z' WHERE id=1")      # începe prea repede
    c.execute("UPDATE match SET kickoff_utc='2026-12-29T01:00:00Z' WHERE id=2")      # noaptea
    c.execute("UPDATE match SET league_id=900 WHERE id=3")                            # cupă națională
    assert [m.match_id for m in W.upcoming(c, NOW)] == [4]
    c.execute("UPDATE sb_offer SET observed_at='2026-12-27T01:00:00Z'")               # oferta e veche
    assert W.upcoming(c, NOW) == []


def _leg(mid, day, q, odds=1.5, sa=False, league=None):
    return {"m": SimpleNamespace(match_id=mid, day=day, league_id=league, kickoff_utc=f"{day}T15:00:00Z"), "selection": f"s{int(sa)}", "q": q, "odds": odds,
            "p": q / odds, "extra": 0.02 if sa else 0.0, "sa": sa}


def test_assemble_takes_the_most_valuable_combination():
    legs = [_leg(i, f"2026-12-{28 + i % 3}", 0.93 + 0.005 * i) for i in range(1, 13)]
    got = W.assemble(legs, (4, 4), (4.0, 6.0), per_day=2)
    assert [x["m"].match_id for x in sorted(got, key=lambda x: x["m"].match_id)] == [9, 10, 11, 12]
    # un singur meci pe zi: cel mai bun din fiecare zi; altfel nu iese nimic de patru
    assert {x["m"].match_id for x in W.assemble(legs, (3, 3), (3.0, 4.0), per_day=1)} == {10, 11, 12}
    assert W.assemble(legs, (4, 4), (4.0, 6.0), per_day=1) == []
    # o zi cu un meci slab intră și ea; dacă n-are cum, biletul se face fără
    weak = legs + [_leg(20, "2027-01-01", 0.93)]
    assert 20 in {x["m"].match_id for x in W.assemble(weak, (5, 5), (6.0, 9.0), per_day=3)}
    assert len(W.assemble(weak, (3, 3), (3.0, 4.0), per_day=3)) == 3


def test_assemble_limits():
    goals = [_leg(i, f"2026-12-{28 + i % 3}", 0.96) for i in range(1, 13)]
    sa = [_leg(i, f"2026-12-{28 + i % 3}", 1.0, 1.7, sa=True) for i in range(1, 13)]
    got = W.assemble(goals + sa, (8, 8), (20.0, 90.0))
    assert sum(x["sa"] for x in got) == 4 and len({x["m"].match_id for x in got}) == 8  # jumătate, un meci o dată
    other = set(range(1, 9))
    assert len(other & {x["m"].match_id for x in W.assemble(goals, (6, 6), (8.0, 15.0), [other])}) <= W.MAX_SHARED
    assert W.assemble([_leg(i, "2026-12-28", 0.96, league=5) for i in range(9)], (4, 4), (4.0, 6.0)) == []  # aceeași ligă


def test_superavantaj_wins_enter_with_a_common_limit(monkeypatch):
    from betpredict.builder import match_cap, sa_tickets as SA

    _patch_teams(monkeypatch)
    c = _db()
    ms = {m.match_id: m for m in W.upcoming(c, NOW)}
    monkeypatch.setattr(SA, "pool", lambda conn, now, lo=1.42: [
        {"m": ms[i], "selection": "HOME", "odds": 1.5, "p0": 0.64, "extra": 0.026, "p": 0.666, "q": 0.999, "team": "Gazde"} for i in range(1, 80, 3)])
    assert W.build(c, DAY, NOW)["tickets"] >= 5
    sa = c.execute("SELECT ticket_id, COUNT(*) FROM ticket_leg WHERE market='1x2|0' GROUP BY 1").fetchall()
    assert not c.execute("SELECT 1 FROM ticket WHERE variant='w5'").fetchone()  # cote de 1,50: prea mici pentru big win-ul SuperAvantaj
    n = dict(c.execute("SELECT ticket_id, COUNT(*) FROM ticket_leg GROUP BY 1").fetchall())
    assert len(sa) >= 4 and all(k <= (n[t] + 1) // 2 for t, k in sa)
    assert max(match_cap.sa_uses(c).values()) <= match_cap.MATCH_CAP
    assert "SuperAvantaj" in c.execute("SELECT notes FROM ticket WHERE variant='w1'").fetchone()[0]


def test_big_wins_share_at_most_a_quarter():
    """Un big win nou trebuie să încapă și în „Ce joc azi” (``day_plan.choose``): cel mult un sfert din meciurile celui mai scurt."""
    legs = [_leg(i, f"2026-12-{27 + i % 7:02d}", 0.97, league=i) for i in range(24)]
    live = set(range(12))  # un big win SuperAvantaj de 12 meciuri
    free = W.assemble(legs, (16, 16), (100.0, 1000.0), per_day=4)
    n = lambda xs: len(live & {x["m"].match_id for x in xs})  # noqa: E731
    assert len(free) == 16 and n(free) >= 4 and W.assemble(legs, (16, 16), (100.0, 1000.0), per_day=4, big=[live]) == []  # rămân doar 12 + 3
    kept = W.assemble(legs, (14, 14), (100.0, 1000.0), per_day=4, big=[live])
    assert len(kept) == 14 and n(kept) <= 3


def test_superavantaj_big_win_takes_no_room(monkeypatch):
    from betpredict.builder import match_cap, sa_tickets as SA

    _patch_teams(monkeypatch)
    c = _db()
    monkeypatch.setattr(W, "SLOTS", tuple(s for s in W.SLOTS if s.variant == "w5"))
    ms = {m.match_id: m for m in W.upcoming(c, NOW)}
    monkeypatch.setattr(SA, "pool", lambda conn, now, lo=1.42: [
        {"m": ms[i], "selection": "HOME", "odds": 1.8, "p0": 0.53, "extra": 0.026, "p": 0.55, "q": 0.99, "team": "Gazde"} for i in range(1, 80, 2)])
    other = c.execute("INSERT INTO ticket (kind, variant, created_by, status, day, created_at) VALUES ('acca_week','w4','robot','pending','2026-12-28','2026-12-28T05:00:00Z')").lastrowid
    c.executemany("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds) VALUES (?,?,'sb|0','x',1.5)", [(other, i) for i in range(1, 41)])
    before = match_cap.load(c, DAY, planned=False).uses, match_cap.sa_uses(c)
    rep = W.build(c, DAY, NOW)
    t = c.execute("SELECT * FROM ticket WHERE variant='w5'").fetchone()
    legs = c.execute("SELECT match_id, market, selection FROM ticket_leg WHERE ticket_id=?", (t["id"],)).fetchall()
    assert rep["tickets"] == 1 and 900 <= t["total_odds"] <= 1500 and len(legs) == 12 and {(x[1], x[2]) for x in legs} == {("1x2|0", "HOME")}
    assert sum(x[0] <= 40 for x in legs) <= W.MAX_SHARED                     # cu celelalte big win: cel mult 3 comune
    assert (match_cap.load(c, DAY, planned=False).uses, match_cap.sa_uses(c)) == before   # nu ocupă locuri la alte rubrici
    assert W._live_matches(c) == [set(range(1, 41))] and W.build(c, DAY, NOW)["tickets"] == 0


def test_ticket_json(monkeypatch, tmp_path):
    from betpredict.publish.outputs import ticket_json

    _patch_teams(monkeypatch)
    c = _db()
    W.build(c, DAY, NOW)
    d = ticket_json(c, c.execute("SELECT * FROM ticket WHERE variant='w2'").fetchone())
    assert d["bucket"] == "7 zile" and d["variant_label"] == "7 zile · SuperBonus" and not d["below_label"]
    ko = [x["kickoff_utc"] for x in d["legs"]]
    assert ko == sorted(ko) and all(x["reasons"] and x["label"].startswith("Câștigă") for x in d["legs"])


def test_no_super_cota_tip_on_superavantaj_or_bonus_tickets():
    from betpredict.publish.outputs import ticket_json

    c = _db(days=1)
    c.execute("CREATE TABLE IF NOT EXISTS sb_boost (match_id INTEGER, kind TEXT, name TEXT, price REAL)")
    c.execute("INSERT INTO sb_boost (match_id, kind, name, price) VALUES (1,'super_cota','SC-1',1.65)") if "uid" not in {r[1] for r in c.execute("PRAGMA table_info(sb_boost)")} \
        else c.execute("INSERT INTO sb_boost (uid, match_id, kind, name, price) VALUES ('x',1,'super_cota','SC-1',1.65)")
    c.execute("INSERT INTO ticket (id, kind, variant, created_by, total_odds, status, created_at, day, notes) VALUES (1,'acca_super','s10','robot',1.5,'pending','2026-12-28T05:00:00Z','2026-12-28','{}')")
    c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds, odds_source) VALUES (1,1,'1x2|0','HOME',1.5,'superbet')")
    leg = lambda: ticket_json(c, c.execute("SELECT * FROM ticket WHERE id=1").fetchone())["legs"][0]  # noqa: E731
    assert leg()["super_cota"] == 1.65
    c.execute("UPDATE ticket SET notes='{\"superbonus\": 0.04}'")
    assert "super_cota" not in leg()
    c.execute("UPDATE ticket SET notes='{}'")
    c.execute("INSERT INTO sb_flags (match_id, sa, observed_at) VALUES (1,1,'2026-12-28T05:00:00Z')")
    assert leg()["sa"] and "super_cota" not in leg()


def test_big_tickets_do_not_block_the_small_ones():
    from betpredict.builder import match_cap as MC

    c = _db(days=1, per_day=3)
    for i, (kind, v) in enumerate((("acca_super", "s1000"), ("acca_week", "w3"), ("claude", "e500"), ("claude", "e10")), 1):
        c.execute("INSERT INTO ticket (id, kind, variant, status, total_odds, day, created_at) VALUES (?,?,?,'pending',10,'2026-12-28','2026-12-28T05:00:00Z')", (i, kind, v))
        c.execute("INSERT INTO ticket_leg (ticket_id, match_id, market, selection, odds) VALUES (?,1,'1x2|0','HOME',1.5)", (i,))
    big, small = MC.load(c, DAY, planned=False), MC.load(c, DAY, planned=False, small=True)
    assert not big.free(1) and big.uses[1] == 4      # cele mari nu mai pot lua meciul
    assert small.free(1) and small.uses[1] == 1      # cel de ~10 îl poate lua: se numără doar celelalte de ~10
