"""Concursul între metode: comparăm selecțiile, nu biletele, și nu declarăm un câștigător din noroc."""
import random
from datetime import date

from betpredict.publish import contest as C

TODAY = date(2026, 12, 28)


def _t(kind, legs, status="lost", **kw):
    return {"kind": kind, "created_at": "2026-12-01T08:00:00Z", "status": status, "total_odds": 10.0, "legs": [
        {"match_id": m, "market": "1x2", "line": None, "selection": s, "odds": o, "result": r, "kickoff_utc": "2026-12-20T15:00:00Z"} for m, s, o, r in legs], **kw}


def _row(d, m):
    return next(r for r in d["methods"] if r["id"] == m)


def test_methods_and_ticket_money():
    ts = [_t("acca_super", [(1, "HOME", 2.0, "won")], "won", superbonus=0.1),
          _t("acca_super", [(1, "HOME", 2.2, "won"), (2, "HOME", 2.0, "lost")]),                       # aceeași selecție: o dată, la prima cotă
          _t("acca_super", [(3, "HOME", 2.0, "void"), (4, "HOME", 3.0, "half_lost")], test=True, variant="s100"),  # selecția da, biletul nu
          _t("acca_super", [(5, "HOME", 2.0, "won")], test=True, variant="r43"),
          _t("acca_super", [(6, "HOME", 2.0, "won")], created_at="2026-11-01T08:00:00Z"),
          _t("acca_sa", [(7, "HOME", 2.0, "won")], "pending", test=True),
          _t("muse", [(8, "HOME", 2.0, "lost"), (9, "HOME", 2.0, None)], "pending"),                   # pierdut deja, deși mai are un meci
          _t("acca_boost", [(10, "HOME", 2.0, "won")], "won")]
    d = C.contest_doc(ts, TODAY)
    r = _row(d, "robot")
    assert (r["n"], r["won"], r["sel"], r["matches"]) == (2, 1, 3, 3)
    assert abs(r["ret"] - 2.5 / 3) < 1e-3 and abs(r["paid"] - 10.9) < 1e-9 and abs(r["roi"] - 4.45) < 1e-9
    assert _row(d, "sa")["pending"] == 1 and _row(d, "sa")["sel"] == 1
    assert _row(d, "muse")["n"] == 1 and _row(d, "muse")["won"] == 0
    assert all(x["verdict"] == "few" for x in d["methods"]) and d["all"]["matches"] == 5


def _sim(rnd, kind, start, n, value):
    p = value / 1.5
    return [_t(kind, [(start + i, "HOME", 1.5, "won" if rnd.random() < p else "lost")]) for i in range(n)]


def test_real_edge_is_found_and_luck_is_not():
    rnd = random.Random(7)
    d = C.contest_doc(_sim(rnd, "acca_super", 0, 3000, 0.95) + _sim(rnd, "acca_corners", 10_000, 3000, 1.12), TODAY)
    assert _row(d, "cornere")["verdict"] == "better" and _row(d, "robot")["verdict"] == "worse" and d["methods"][0]["id"] == "cornere"
    false = 0
    for _ in range(60):  # patru metode la fel de bune: aproape niciodată un „câștigător”
        ts = [t for k, kind in enumerate(("acca_super", "acca_corners", "muse", "claude")) for t in _sim(rnd, kind, k * 10_000, 250, 0.95)]
        false += any(r["verdict"] in ("better", "worse") for r in C.contest_doc(ts, TODAY)["methods"])
    assert false <= 3


def test_matches_still_needed_is_a_fixed_target():
    rnd = random.Random(3)
    small, big = (C.contest_doc(_sim(rnd, "acca_super", 0, n, 0.95) + _sim(rnd, "acca_corners", 10_000, 4000, 0.95), TODAY) for n in (200, 4000))
    a, b = _row(small, "robot"), _row(big, "robot")
    assert a["verdict"] == "open" and a["more"] == a["need"] - 200 and a["days"] > 0
    assert 1200 < a["need"] < 4000 and b["more"] == 0 and b["verdict"] == "same"
    assert C.contest_doc([], TODAY)["all"]["matches"] == 0


def test_only_one_big_robot_ticket():
    from betpredict.builder import super_tickets as S

    assert S.BIG_MAX == 1 and sum(n for v, n in S.LONG_COMP.items() if v in S.BIG) == 1
    assert not any(v in S.BIG for v in {**S.TEST_COMP, **S.EXTRA_COMP})


def test_same_verdict_counts_the_error_of_the_others_and_common_picks():
    """1.500 de meciuri ajungeau pentru „la fel de bun”, deși eroarea celorlalte metode făcea diferența de 5 bani invizibilă."""
    rnd = random.Random(5)
    r = _row(C.contest_doc(_sim(rnd, "acca_super", 0, 1600, 0.95) + _sim(rnd, "acca_corners", 10_000, 900, 0.95), TODAY), "robot")
    assert r["verdict"] == "open" and r["more"] > 0
    same = [(i, 1.5 if rnd.random() < 0.6 else 0.0) for i in range(400)]
    assert C._diff_se(same, same) == 0.0  # aceleași selecții: diferența e zero, fără eroare
    assert C._diff_se(same, [(i + 9999, f) for i, f in same]) > C._returns(same)[3]


def test_draw_no_bet_refund_is_a_result():
    t = {"kind": "muse", "status": "won", "created_at": "2026-12-01T00:00:00Z", "total_odds": 1.0, "legs": [
        {"match_id": 1, "market": "draw_no_bet", "selection": "HOME", "odds": 1.5, "result": "void", "score": "1-1", "kickoff_utc": "2026-12-20T15:00:00Z"},
        {"match_id": 2, "market": "draw_no_bet", "selection": "HOME", "odds": 1.5, "result": "void", "score": None, "kickoff_utc": "2026-12-20T15:00:00Z"}]}
    r = _row(C.contest_doc([t], TODAY), "muse")
    assert r["sel"] == 1 and r["ret"] == 1.0
