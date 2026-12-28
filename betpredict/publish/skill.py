"""„Unde ne ținem de cuvânt”: șansa afișată față de ce a ieșit, pe ligi și pe piețe → ``api/stats/skill.json``.

Se socotește cu regula de afișare de acum (cel mult ``MARKET_BAND`` față de piață), pe selecțiile care aveau preț de comparație.
Eroarea e pe meci, nu pe selecție: selecțiile aceluiași meci cad și ies împreună. Cu zeci de ligi, una-două trec de 2,5 erori doar din noroc,
de aceea „peste” / „sub” cere |z| ≥ ``Z_OK``."""
from __future__ import annotations

import math
import sqlite3
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

DAYS, MIN_LEAGUE, MIN_MARKET, Z_OK = 90, 40, 60, 3.0
MARKETS = {"1x2": "Final (1, X, 2)", "double_chance": "Șansă dublă", "draw_no_bet": "Fără egal", "btts": "Ambele marchează", "over_under": "Total goluri"}


def _row(name: str, v: Sequence[Tuple[int, float, float, float]]) -> Dict[str, Any]:
    """v: (meci, șansa, 1/0, cota)."""
    n = len(v)
    by: Dict[int, float] = defaultdict(float)
    for m, p, y, _o in v:
        by[m] += y - p
    said, hit = sum(x[1] for x in v) / n, sum(x[2] for x in v) / n
    mu = hit - said
    cnt: Dict[int, int] = defaultdict(int)
    for x in v:
        cnt[x[0]] += 1
    se = math.sqrt(sum((d - mu * cnt[m]) ** 2 for m, d in by.items())) / n
    z = mu / se if se else 0.0
    return {"name": name, "matches": len(by), "n": n, "said": round(said, 3), "hit": round(hit, 3), "se": round(se, 3), "z": round(z, 1),
            "back": round(sum(x[2] * x[3] for x in v) / n, 3), "verdict": "peste" if z >= Z_OK else "sub" if z <= -Z_OK else "cum"}


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    from betpredict.robot.engine import MARKET_BAND

    now = now or datetime.now(timezone.utc)
    lg: Dict[Any, List[Tuple]] = defaultdict(list)
    mk: Dict[str, List[Tuple]] = defaultdict(list)
    names: Dict[Any, str] = {}
    for mid, league, name, market, p, pm, odds, res in conn.execute(
            f"""SELECT p.match_id, m.league_id, l.name, p.market, p.p_calibrated, p.p_market_novig, p.odds_shown, p.result
                FROM prediction p JOIN match m ON m.id=p.match_id LEFT JOIN league l ON l.id=m.league_id
                WHERE p.day>=? AND p.shown_on_page='predictii' AND p.result IN ('won','lost') AND p.odds_shown>1
                  AND p.p_market_novig>0 AND p.p_market_novig<1 AND p.market IN ({','.join('?' * len(MARKETS))})""",
            ((now - timedelta(days=DAYS)).date().isoformat(), *MARKETS)):
        x = (mid, min(pm + MARKET_BAND, max(pm - MARKET_BAND, p)), 1.0 if res == "won" else 0.0, float(odds))
        mk[market].append(x)
        if league is not None:
            lg[league].append(x)
            names[league] = name or f"Liga #{league}"
    def rows(src: Dict[Any, List[Tuple]], label, floor: int) -> List[Dict[str, Any]]:
        out = [_row(label(k), v) for k, v in src.items() if len({x[0] for x in v}) >= floor]
        return sorted(out, key=lambda r: -r["z"])
    every = [x for v in mk.values() for x in v]
    return {"schema": "betpredict.skill.v1", "generated_at": now.isoformat(timespec="seconds"), "days": DAYS, "min_league": MIN_LEAGUE,
            "all": _row("Toate", every) if every else None, "markets": rows(mk, MARKETS.get, MIN_MARKET),
            "leagues": rows(lg, names.get, MIN_LEAGUE), "few": sum(1 for v in lg.values() if len({x[0] for x in v}) < MIN_LEAGUE)}
