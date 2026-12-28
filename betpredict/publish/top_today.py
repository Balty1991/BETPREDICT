"""„Top azi”: din toate biletele zilei, cele 3 cu cea mai mare șansă corectată pe tip (cel mult unul pe tip),
iar restul clasate după același scor.

Regula vine din analiza din 16.12.2026 (658 de bilete decontate, 27 de zile, test walk-forward: corecția pe tip folosește
doar biletele decontate ÎNAINTE de ziua respectivă):
- top 3: 31 câștigate din 81 (38%), cel puțin un câștig în 21 de zile din 27, ROI +1% (CI95 −41%…+55%);
- toate biletele zilei: ROI −73%; ordonarea după EV a fost cea mai slabă (umflă biletele lungi).
Alegerea regulii (3 bilete, unul pe tip, plafoanele 0,67–1,5) e făcută pe aceleași zile → IN-SAMPLE; topul crește
frecvența câștigurilor, nu scoate marja casei.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

SINCE = "2026-11-19"
TOP_N = 3
F_MIN, F_MAX = 0.67, 1.5
PRIOR = 2.0
NAMES = {"acca_super": "Robot", "acca_corners": "Cornere", "muse": "Muse", "claude": "Claude", "acca_week": "Pe zile", "acca_sa": "SuperAvantaj", "pyramid": "Piramidă"}
RULE = ("Din toate biletele zilei: șansa biletului × cât de bine și-a ținut tipul lui promisiunile până ieri "
        "(câștigate reale față de așteptate, plafonat 0,67–1,5). Primele 3, cel mult unul din fiecare tip; restul, clasate la fel.")
BACKTEST = {"days": 27, "top_won": 7, "top_n": 78, "days_with_win": 7, "roi_top": -0.25, "roi_all": -0.66,
            "note": "Test pe zilele 19.11–15.12, doar biletele Robotului și Cornerelor (fără piramide și Muse), fiecare zi "
                    "judecată doar cu ce se știa înainte. Regula a fost aleasă pe aceleași zile: e o ipoteză, nu o garanție."}


def ttype(kind: str, variant: Optional[str]) -> str:
    return f"{kind}:{variant or ''}"


def type_factors(conn: sqlite3.Connection, day: str) -> Dict[str, Tuple[float, int, float]]:
    """tip → (factor, câștigate, așteptate) din biletele decontate înainte de `day`."""
    out: Dict[str, Tuple[float, int, float]] = {}
    acc: Dict[str, List[float]] = {}
    for kind, variant, status, p in conn.execute(
            "SELECT kind, variant, status, p_ticket FROM ticket WHERE status IN ('won','lost','partial') "
            "AND day >= ? AND settled_at IS NOT NULL AND settled_at < ?", (SINCE, f"{day}T00:00:00")):
        a = acc.setdefault(ttype(kind, variant), [0.0, 0.0])
        a[0] += status == "won"
        a[1] += p or 0.0
    for k, (w, e) in acc.items():
        out[k] = (min(F_MAX, max(F_MIN, (w + PRIOR) / (e + PRIOR))), int(w), round(e, 2))
    return out


def rank_day(conn: sqlite3.Connection, day: str, n: int = TOP_N) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row  # doar pe cursorul ăsta: conexiunea pipeline-ului rămâne neatinsă
    # 16.12 (cerut): fără piramide și fără biletele Muse. 28.12 (cerut): intră și SuperAvantaj și Claude; Robot 2 e în probă, stă pe dinafară
    # 28.12: varianta de test R4-3 e oprită, nu mai intră nici în top
    cand = cur.execute("SELECT * FROM ticket WHERE day = ? AND status != 'replaced' AND kind NOT IN ('pyramid','muse','acca_r2') "
                       "AND COALESCE(variant,'') != 'r43'",
                       (day,)).fetchall()
    f = type_factors(conn, day)
    rows = []
    for t in cand:
        typ = ttype(t["kind"], t["variant"])
        fac, w, e = f.get(typ, (1.0, 0, 0.0))
        legs = conn.execute("SELECT COUNT(*) FROM ticket_leg WHERE ticket_id=?", (t["id"],)).fetchone()[0]
        p = t["p_ticket"] or 0.0
        rows.append({"row": t, "type": typ, "score": min(0.99, p * fac), "p": p, "factor": round(fac, 3),
                     "type_won": w, "type_expected": e, "legs": legs})
    rows.sort(key=lambda r: (-r["score"], r["legs"], r["row"]["total_odds"] or 0, r["row"]["id"]))
    top: List[Dict[str, Any]] = []
    seen = set()
    for r in rows:
        if r["type"] in seen:
            continue
        top.append(r)
        seen.add(r["type"])
        if len(top) == n:
            break
    ids = {r["row"]["id"] for r in top}
    return top, [r for r in rows if r["row"]["id"] not in ids]


LABELS = {"pyramid:psa": "Piramida SuperAvantaj · pasul zilei", "pyramid:p120": "Piramida 1,45 · pasul zilei"}


def _label(t: sqlite3.Row) -> str:
    if ttype(t["kind"], t["variant"]) in LABELS:
        return LABELS[ttype(t["kind"], t["variant"])]
    notes = json.loads(t["notes"] or "{}")
    lab = notes.get("label")
    if t["kind"] == "claude":
        return f"Claude ~{int(t['target_odds'] or 0)}" + (" clasic" if str(t["variant"] or "").startswith("c") else "")
    base = NAMES.get(t["kind"], t["kind"])
    return f"{'Test · ' if notes.get('test') else ''}{lab or base + ' ' + str(t['variant'] or '')}".strip()


def doc(conn: sqlite3.Connection, today: date) -> Dict[str, Any]:
    from betpredict.publish.outputs import ticket_json

    day = today.isoformat()
    top, rest = rank_day(conn, day)

    def item(r: Dict[str, Any], rank: int) -> Dict[str, Any]:
        t = r["row"]
        return {"rank": rank, "id": t["id"], "type": r["type"], "label": _label(t), "score": round(r["score"], 4),
                "p_ticket": round(r["p"], 4), "factor": r["factor"], "type_won": r["type_won"],
                "type_expected": r["type_expected"], "legs": r["legs"], "ticket": ticket_json(conn, t, with_reasons=False)}

    return {"date": day, "rule": RULE, "backtest": BACKTEST,
            "top": [item(r, i + 1) for i, r in enumerate(top)],
            "rest": [item(r, len(top) + i + 1) for i, r in enumerate(rest)]}


def publish(conn: sqlite3.Connection, out_root, today: date) -> Dict[str, Any]:
    from betpredict.publish.day import write_json

    d = doc(conn, today)
    write_json(out_root / "api" / "stats" / "top_today.json", d)
    return {"top": len(d["top"]), "rest": len(d["rest"])}
