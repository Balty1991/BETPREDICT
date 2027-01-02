"""Cât valorează fiecare selecție dintr-un bilet în joc, după prețul Pinnacle de acum (2.01.2027, pentru „Ce joc azi”).

Până acum toate selecțiile la aceeași cotă valorau la fel (0,92–0,95), așa că lista nu putea deosebi un bilet bine plătit de unul oarecare.
Verificare pe 1.755 de selecții diferite de pe bilete (14.11.2026–1.01.2027): cota Superbet × șansa corectă Pinnacle din clipa alegerii
spune cât valorează la start. ``FIT`` învățat până pe 14.12 și încercat pe următoarele 681: sfertul cel mai slab prezis 0,939 și ieșit
0,942, cel mai bun 0,991 și 0,993; treptele după cotă le dădeau la toate 0,945. Panta sub 1 taie din diferențele care dispar până la start.

Cornerele au prețul lor corect, din „Total cornere” și golurile Pinnacle (``best_price``); unde lipsește, rămân la 0,95. Pariurile pe goluri fără
SuperAvantaj se taie și mai mult: pe 2.175 de meciuri un preț peste 0,95 s-a confirmat doar pe jumătate (``goals_q``).
Fără preț, selecția rămâne pe treptele după cotă."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

from betpredict.timeutil import canon_utc

FIT = (0.825, 0.168)
RANGE = (0.88, 1.05)
TOP = 1.01                   # peste atât nicio grupă nu a rămas până la start
CORNERS = 0.95
PIN_H = 72
_dist: Dict[Tuple[int, int, int], Any] = {}


def _pinnacle(conn: sqlite3.Connection, match_id: int, now: datetime) -> Any:
    from betpredict.builder.claude_markets import pinnacle_dist

    k = (id(conn), conn.total_changes, match_id)
    if k not in _dist:
        if len(_dist) > 2000:
            _dist.clear()
        _dist[k] = pinnacle_dist(conn, match_id, canon_utc((now - timedelta(hours=PIN_H)).isoformat()), canon_utc(now.isoformat()))
    return _dist[k]


def _corners(conn: sqlite3.Connection, match_id: int) -> Any:
    from betpredict.builder.best_price import corner_dist

    k = (id(conn), conn.total_changes, -match_id)
    if k not in _dist:
        _dist[k] = corner_dist({("Total cornere", r[0]): float(r[1]) for r in conn.execute(
            "SELECT outcome, price FROM sb_offer WHERE match_id=? AND market_name='Total cornere'", (match_id,)) if r[1]})
    return _dist[k]


def shrink(q: float) -> float:
    return min(TOP, FIT[0] * min(RANGE[1], max(RANGE[0], q)) + FIT[1])


def leg_q(conn: sqlite3.Connection, leg: Dict[str, Any], now: Optional[datetime] = None) -> Optional[float]:
    """Cât valorează 1 leu pe selecție; None când nu avem preț de comparație."""
    from betpredict.builder.best_price import CORNER_CAP, corner_p, goals_q, split
    from betpredict.builder.claude_markets import SA_SIDE, sa_extra
    from betpredict.publish.close_value import _name, fair, key_of

    odds, k = float(leg.get("odds") or 0), key_of(leg)
    if leg.get("result") or not odds > 1 or k[1] == "boost":
        return None
    g = _pinnacle(conn, k[0], now or datetime.now(timezone.utc))
    if "cornere" in k[3]:
        cd = _corners(conn, k[0])
        p = corner_p(*split(k[3]), cd, g) if cd is not None else None
        return CORNERS if p is None else round(min(CORNER_CAP, p * odds), 4)
    p, back = fair(conn, g, k)
    if p is None:
        return None
    side = SA_SIDE.get(_name(k[1], k[2], k[3]) or ("", "")) if leg.get("sa") else None
    q = shrink((p + (sa_extra(g)[side] if side is not None else 0.0)) * odds + back)
    return round(q if side is not None else goals_q(q), 4)
