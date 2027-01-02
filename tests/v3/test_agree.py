"""Potrivirea analizelor: aceeași selecție sub orice nume, numărată o dată, separat la SuperAvantaj."""
from datetime import datetime, timezone

from betpredict.publish import agree as A
from betpredict.store.db import connect, init_db

NOW = datetime(2027, 1, 4, 12, tzinfo=timezone.utc)


def _t(kind, legs, at="2027-01-03T05:00:00Z", **x):
    return {"kind": kind, "created_at": at, "status": "pending", "legs": [{"match_id": m, "market": mk, "line": ln, "selection": s, "odds": o, "kickoff_utc": ko, "result": r}
                                                                         for m, mk, ln, s, o, ko, r in legs], **x}


def test_same_pick_under_two_names_counts_once_and_gets_the_mark():
    conn = connect(":memory:")
    init_db(conn)
    conn.execute("INSERT INTO sb_flags(match_id, sa, observed_at) VALUES (1, 1, '2027-01-03T00:00:00Z')")
    past, soon, old = "2027-01-03T15:00:00Z", "2027-01-04T18:00:00Z", "2027-01-02T18:00:00Z"
    ts = [_t("acca_sa", [(1, "1x2", None, "HOME", 1.60, past, "won"), (2, "over_under", 2.5, "OVER", 1.5, soon, None), (4, "1x2", None, "HOME", 2.0, old, "won")]),
          _t("acca_week", [(1, "1x2", None, "HOME", 1.70, past, "won")], at="2027-01-03T09:00:00Z"),  # a doua oară, altă cotă: nu se numără iar
          _t("claude", [(1, "sb", None, "SB:Final|1", 1.65, past, "won"), (2, "sb", None, "SB:Total goluri|Peste 2.5", 1.52, soon, None), (3, "sb", None, "SB:Final|2", 1.8, past, "lost"),
                        (4, "1x2", None, "HOME", 2.0, old, "won")]),
          _t("claude", [(5, "sb", None, "SB:Interval goluri|1-3", 1.6, soon, None)], variant="week"), _t("acca_r2", [(5, "sb", None, "SB:Interval goluri|1-3", 1.6, soon, None)]),
          _t("muse", [(3, "1x2", None, "DRAW", 3.3, past, "void")]), _t("acca_super", [(3, "1x2", None, "AWAY", 1.8, past, "lost")], test=True)]
    d = A.doc(conn, ts, {(1, "1x2", "", "HOME"): (0.64, 0.0), (3, "sb", "", "SB:Final|2"): (0.5, 0.0)}, NOW)
    assert d["who"] == {"2|over_under|2.5|OVER": ["app", "claude"], "2|sb|0|SB:Total goluri|Peste 2.5": ["app", "claude"]}
    sa, rest = d["groups"]["sa"], d["groups"]["rest"]
    assert sa["app_claude"]["n"] == 1 and sa["app_claude"]["start"]["avg"] == 1.024 and sa["app_claude"]["back"]["avg"] == 1.6 and sa["app"]["n"] == 0
    assert rest["claude"]["n"] == 1 and rest["claude"]["won"] == 0 and rest["claude"]["start"]["avg"] == 0.9 and rest["muse"]["n"] == 0
