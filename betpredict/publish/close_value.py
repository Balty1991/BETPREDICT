"""Prețul de la startul meciului pentru selecțiile de pe bilete (28.12.2026): șansa corectă a fiecărei selecții după ultima cotă
Pinnacle dinaintea meciului. Înmulțită cu cota de pe bilet arată cât valora pariul, fără norocul rezultatului, așa că metodele se
deosebesc de peste 10 ori mai repede decât după meciuri câștigate și pierdute.

Golurile (și reprizele) vin din distribuția de scoruri care redă 1X2 și „peste” de la Pinnacle. Pinnacle nu dă cornere: acolo folosim
ultima cotă Superbet fără marjă, iar golurile și cornerele se socotesc independente. La „Final” 1/2 din oferta SuperAvantaj se
adaugă șansa ca echipa să conducă cu 2 goluri și să nu câștige (calculat 1,005 din 1 leu, ieșit 0,998 pe 1.069 de meciuri). Se calculează o dată, după meci, în ``leg_close``."""
from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timedelta
from typing import Any, Dict, Iterable, List, Optional, Tuple

import numpy as np

from betpredict.timeutil import canon_utc

AGE_H = 72          # Pinnacle se scrie doar când se schimbă
PER_RUN = 400       # meciuri pe rulare: istoricul se completează în câteva rulări, nu ține publicarea
Key = Tuple[int, str, str, str]
PART = re.compile(r"(Peste|Sub) ([\d.]+) (goluri|cornere)")


def key_of(leg: Dict[str, Any]) -> Key:
    line = leg.get("line")
    return leg["match_id"], str(leg.get("market") or ""), "" if line is None else f"{float(line):g}", str(leg.get("selection") or "")


def _name(market: str, line: str, sel: str) -> Optional[Tuple[str, str]]:
    """Piața și ieșirea cum le scrie Superbet, cu echipele {H}/{A}."""
    from betpredict.builder import market_settle as MS
    from betpredict.builder.same_bet import MAIN

    if market == "sb":
        return MS.split_key(sel)
    if (market, sel) in MAIN:
        return MAIN[(market, sel)]
    if market == "1x2" and sel == "DRAW":
        return "Final", "X"
    if market == "draw_no_bet":
        return MS.DNB, "{H}" if sel == "HOME" else "{A}"
    if market == "btts":
        return "Ambele echipe marchează (GG)", "Da" if sel == "YES" else "Nu"
    if market == "over_under":
        return "Total goluri", f"{'Peste' if sel == 'OVER' else 'Sub'} {line}"
    if market == "interval":
        return "Interval goluri", sel
    if market == "ss":
        from betpredict.experimental.supersocial import MARKETS

        return next((k for k, v in MARKETS.items() if v == sel), None)
    if market.startswith("bb") and "|" in sel:
        return tuple(MS.split_key("SB:" + sel))  # type: ignore[return-value]
    return None


def _corner_p(conn: sqlite3.Connection, match_id: int, side: str, line: str) -> Optional[float]:
    from betpredict.builder.claude_tickets import devig

    try:
        d = dict(conn.execute("SELECT outcome, price FROM sb_offer_close WHERE match_id=? AND market_name='Total cornere' AND outcome IN (?,?)",
                              (match_id, f"Peste {line}", f"Sub {line}")).fetchall())
    except sqlite3.OperationalError:  # bază fără nicio cotă de închidere încă
        return None
    if len(d) < 2:
        return None
    return devig([d[f"{side} {line}"], d[f"{'Sub' if side == 'Peste' else 'Peste'} {line}"]])[0]


def fair(conn: sqlite3.Connection, g: Optional[np.ndarray], k: Key) -> Tuple[Optional[float], float]:
    """(șansa să intre, șansa să se ramburseze) după cotele de la start; None când nu se poate socoti."""
    from betpredict.builder.claude_markets import payoff

    if g is None:
        return None, 0.0
    mid, market, line, sel = k
    parts = [PART.fullmatch(x.strip()) for x in sel.split("|")[0].split(";")] if market.startswith("bb") else []
    if len(parts) > 1 and all(parts) and any(x[3] == "cornere" for x in parts if x):
        ok, pc = np.ones(len(g), bool), 1.0
        for x in parts:
            if x[3] == "goluri":
                v = payoff("Total goluri", f"{x[1]} {x[2]}")
                if v is None:
                    return None, 0.0
                ok &= v[0] > 0.5
            else:
                c = _corner_p(conn, mid, x[1], x[2])
                if c is None:
                    return None, 0.0
                pc *= c
        return float(g[ok].sum()) * pc, 0.0
    if market == "sb" and "cornere" in sel:
        from betpredict.builder.best_price import corner_dist, corner_p, split

        try:
            cd = corner_dist({("Total cornere", o): float(x) for o, x in conn.execute(
                "SELECT outcome, price FROM sb_offer_close WHERE match_id=? AND market_name='Total cornere'", (mid,)) if x})
        except sqlite3.OperationalError:
            cd = None
        return (corner_p(*split(sel), cd, g) if cd is not None else None), 0.0
    name = _name(market, line, sel)
    v = payoff(*name) if name else None
    return (float(g @ v[0]), float(g @ v[1])) if v is not None else (None, 0.0)


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS leg_close (match_id INTEGER NOT NULL, market TEXT NOT NULL, line TEXT NOT NULL,
                    selection TEXT NOT NULL, p REAL, back REAL, PRIMARY KEY (match_id, market, line, selection)) WITHOUT ROWID""")
    conn.execute("CREATE TABLE IF NOT EXISTS sa_close (match_id INTEGER PRIMARY KEY, home REAL, away REAL)")


def update(conn: sqlite3.Connection, tickets: Iterable[Dict[str, Any]], per_run: int = PER_RUN) -> Dict[Key, Tuple[float, float]]:
    """Completează ``leg_close`` pentru selecțiile terminate și întoarce tot ce se știe."""
    from betpredict.builder.claude_markets import SA_SIDE, pinnacle_dist, sa_extra

    ensure(conn)
    sa = {r[0] for r in conn.execute("SELECT match_id FROM sb_flags WHERE sa=1")}
    ex = {r[0]: (r[1], r[2]) for r in conn.execute("SELECT match_id, home, away FROM sa_close")}
    side = lambda k: SA_SIDE.get(_name(k[1], k[2], k[3]) or ("", "")) if k[0] in sa else None  # noqa: E731
    known = {(r[0], r[1], r[2], r[3]): (r[4], r[5]) for r in conn.execute("SELECT match_id, market, line, selection, p, back FROM leg_close")}
    todo: Dict[int, List[Key]] = {}
    kick: Dict[int, str] = {}
    for t in tickets:
        for leg in t.get("legs") or []:
            if leg.get("match_id") is None or not leg.get("result") or leg["result"] == "pending" or not leg.get("kickoff_utc"):
                continue
            k = key_of(leg)
            if (k not in known or (k[0] not in ex and side(k) is not None)) and k not in todo.get(k[0], []):
                todo.setdefault(k[0], []).append(k)
                kick[k[0]] = leg["kickoff_utc"]
    rows, new_ex = [], []
    for mid in sorted(todo, key=lambda m: kick[m], reverse=True)[:per_run]:
        ko = datetime.fromisoformat(kick[mid].replace("Z", "+00:00"))
        g = pinnacle_dist(conn, mid, canon_utc((ko - timedelta(hours=AGE_H)).isoformat()), canon_utc(ko.isoformat()))
        if mid in sa and mid not in ex:
            ex[mid] = sa_extra(g) if g is not None else (0.0, 0.0)
            new_ex.append((mid, *(round(x, 5) for x in ex[mid])))
        for k in todo[mid]:
            p, back = fair(conn, g, k)
            known[k] = (p, back)
            rows.append((*k, None if p is None else round(p, 5), round(back, 5)))
    if rows:
        with conn:
            conn.executemany("INSERT OR REPLACE INTO leg_close VALUES (?,?,?,?,?,?)", rows)
            conn.executemany("INSERT OR REPLACE INTO sa_close VALUES (?,?,?)", new_ex)
    out = {}
    for k, (p, back) in known.items():
        if p is not None:
            s = side(k)
            out[k] = (p + ex.get(k[0], (0.0, 0.0))[s] if s is not None else p, back)
    return out
