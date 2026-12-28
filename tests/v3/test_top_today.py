import json
import sqlite3

from betpredict.publish import top_today as T
from betpredict.store import db as DB


def _db():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    DB.init_db(c)
    return c


def _t(c, kind, variant, p, odds, day, status="pending", settled=None):
    cur = c.execute("INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, "
                    "created_at, settled_at, notes, day) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (kind, variant, "robot", odds, odds, p, 0, 1, status, f"{day}T08:00:00Z", settled, json.dumps({}), day))
    return cur.lastrowid


def test_top_one_per_type_and_type_factor_uses_only_past():
    c = _db()
    # istoric: tipul s10 a ieșit peste promisiune (2 din ~0,2) → factor plafonat 1,5; s100 sub promisiune (0 din ~2)
    for _ in range(2):
        _t(c, "acca_super", "s10", 0.1, 10, "2026-12-01", "won", "2026-12-01T22:00:00")
    for _ in range(4):
        _t(c, "acca_super", "s100", 0.5, 2, "2026-12-01", "lost", "2026-12-01T22:00:00")
    # o decontare de AZI nu are voie să conteze
    _t(c, "acca_super", "s50", 0.02, 50, "2026-12-10", "won", "2026-12-10T21:00:00")
    a = _t(c, "acca_super", "s100", 0.45, 2.2, "2026-12-10")
    b = _t(c, "acca_super", "s100", 0.44, 2.3, "2026-12-10")
    s = _t(c, "acca_super", "s10", 0.12, 10, "2026-12-10")
    top, rest = T.rank_day(c, "2026-12-10")
    ids = [r["row"]["id"] for r in top]
    assert a in ids and s in ids and b not in ids          # un singur s100 în top
    assert b in [r["row"]["id"] for r in rest]
    f = T.type_factors(c, "2026-12-10")
    assert f["acca_super:s10"][0] == 1.5 and f["acca_super:s100"][0] < 1
    assert "acca_super:s50" not in f                       # decontat azi → nu intră în corecție
    assert c.row_factory is sqlite3.Row


def test_top_excludes_pyramids_and_muse():
    c = _db()
    x43 = _t(c, "acca_super", "r43", 0.45, 2.2, "2026-12-10")  # varianta oprită pe 28.12
    p = _t(c, "pyramid", "psa", 0.8, 1.3, "2026-12-10")
    m = _t(c, "muse", "m10", 0.3, 8, "2026-12-10")
    r = _t(c, "acca_super", "s10", 0.1, 10, "2026-12-10")
    top, rest = T.rank_day(c, "2026-12-10")
    ids = {x["row"]["id"] for x in top + rest}
    assert r in ids and p not in ids and m not in ids and x43 not in ids


def test_top_takes_superavantaj_and_claude_but_not_the_trial_robot():
    c = _db()
    sa = _t(c, "acca_sa", "sa10", 0.12, 9, "2026-12-29")
    cl = _t(c, "claude", "e10", 0.09, 10, "2026-12-29")
    r2 = _t(c, "acca_r2", "r2_10", 0.2, 10, "2026-12-29")
    top, rest = T.rank_day(c, "2026-12-29")
    assert [x["row"]["id"] for x in top] == [sa, cl] and r2 not in {x["row"]["id"] for x in rest}
    assert T._label(top[1]["row"]) == "Claude ~10"
