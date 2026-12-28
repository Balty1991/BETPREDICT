"""Toate piețele de goluri Superbet, măsurate cu aceeași riglă: prețul corect Pinnacle.

Din 1X2 și total goluri (Pinnacle, fără marjă) iese distribuția scorurilor pe reprize; fiecare selecție din oferta Superbet
se decontează pe toate scorurile cu ``market_settle``, deci orice piață de goluri primește o șansă corectă comparabilă.

Verificare 13.11–26.12.2026 (2.028 de meciuri, selecții la cote 1,50–2,60 decontate pe rezultate reale); q = cât se întoarce,
după model, din 1 leu:
  * q < 0,85 → −16%; 0,85–0,90 → −11%; 0,90–0,94 → −8%; 0,94–1,00 → −6…−7%. Prețul prost chiar pierde mai mult;
  * cea mai bună piață a fiecărui meci: −4…−6% (eroare ±2%), față de −7,7% la o selecție oarecare. Alegerea pieței micșorează
    pierderea, nu o face câștig;
  * o corecție pe familii de piețe, învățată pe prima jumătate, a mers mai prost pe a doua: nu se folosește.
Cornerele, cartonașele și șuturile nu au preț de referință (la închidere au pierdut 7–15%): nu trec pe aici.
"""
from __future__ import annotations

import itertools
import math
import re
import sqlite3
from functools import lru_cache
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from betpredict.builder import market_settle as MS

N, HT_SHARE = 6, 0.45
ST = np.array(list(itertools.product(range(N), repeat=4)))  # gazde R1, oaspeți R1, gazde R2, oaspeți R2
FH, FA = ST[:, 0] + ST[:, 2], ST[:, 1] + ST[:, 3]
TOT, RES = FH + FA, np.where(FH > FA, 0, np.where(FH == FA, 1, 2))
SCORES = [{"fh": int(a + c), "fa": int(b + d), "hh": int(a), "ha": int(b), "ch": None, "ca": None, "chh": None, "cha": None,
           "kh": None, "ka": None} for a, b, c, d in ST]
# Au pierdut 10–24% la verificare, indiferent de preț: combinațiile cu șansă dublă, Bet Builder, „golul 1”, „fiecare echipă”.
AVOID = re.compile(r";|Șansă dublă|Golul 1|Fiecare echipă|minute|Scor corect")


OFFER_STALE_MIN = 20


def family(market: str) -> str:
    return re.sub(r" \(\d\.5\)", "", market)


@lru_cache(maxsize=4096)
def payoff(market: str, outcome: str) -> Optional[Tuple[np.ndarray, np.ndarray]]:
    """(cât câștigă, cât se rambursează) pe fiecare scor; None dacă piața nu depinde doar de goluri."""
    w, r = np.zeros(len(SCORES)), np.zeros(len(SCORES))
    for i, m in enumerate(SCORES):
        try:
            s = MS.settle(market, outcome, m)
        except Exception:  # noqa: BLE001 — piață necunoscută
            return None
        if s is None:
            return None
        w[i], r[i] = s
    return w, r


def _grid(lh: float, la: float) -> np.ndarray:
    def pois(lam: float) -> np.ndarray:
        return np.array([math.exp(-lam) * lam ** k / math.factorial(k) for k in range(N)])

    g = (pois(lh * HT_SHARE)[ST[:, 0]] * pois(la * HT_SHARE)[ST[:, 1]] * pois(lh * (1 - HT_SHARE))[ST[:, 2]] * pois(la * (1 - HT_SHARE))[ST[:, 3]])
    return g / g.sum()


@lru_cache(maxsize=1)
def _table() -> np.ndarray:
    lam = np.arange(0.2, 3.9, 0.1)
    return np.array([_grid(x, y) for x in lam for y in lam])


def score_dist(p1x2: Sequence[float], overs: Dict[float, float]) -> np.ndarray:
    """Distribuția scorurilor care redă exact 1X2 și „peste” de la Pinnacle."""
    G = _table()
    err = sum((G[:, RES == k].sum(1) - p1x2[k]) ** 2 for k in range(3)) + sum((G[:, TOT > ln].sum(1) - p) ** 2 for ln, p in overs.items())
    g = G[int(np.argmin(err))].copy()
    for _ in range(25):
        for k in range(3):
            g[RES == k] *= p1x2[k] / g[RES == k].sum()
        for ln, p in overs.items():
            m = TOT > ln
            s = g[m].sum()
            g[m] *= p / s
            g[~m] *= (1 - p) / (g.sum() - g[m].sum())
    return g / g.sum()


def _touch(h: int, a: int) -> float:
    """Din toate ordinele golurilor unui scor h–a pe care gazdele NU îl câștigă, partea în care au condus cu 2."""
    return math.comb(h + a, a + 2) / math.comb(h + a, h) if h <= a and a + 2 <= h + a else 0.0


TOUCH = (np.array([_touch(int(h), int(a)) for h, a in zip(FH, FA)]), np.array([_touch(int(a), int(h)) for h, a in zip(FH, FA)]))
SA_SIDE = {("Final", "1"): 0, ("Final", "2"): 1}


def sa_extra(g: np.ndarray) -> Tuple[float, float]:
    """(gazde, oaspeți): șansa să conducă oricând cu 2 goluri și să nu câștige; se plătește la „Final” 1/2 în oferta SuperAvantaj."""
    return float(g @ TOUCH[0]), float(g @ TOUCH[1])


def in_sa(conn: sqlite3.Connection, match_id: int) -> bool:
    r = conn.execute("SELECT sa FROM sb_flags WHERE match_id=?", (match_id,)).fetchone()
    return bool(r and r[0])


def _sa_add(conn: sqlite3.Connection, match_id: int, g: np.ndarray, mn: str, oc: str) -> float:
    k = SA_SIDE.get((mn, oc))
    return sa_extra(g)[k] if k is not None and in_sa(conn, match_id) else 0.0


def current_offer(conn: sqlite3.Connection, match_id: int) -> Dict[Tuple[str, str], float]:
    """Oferta Superbet de acum, cu echipele ca {H}/{A} (cheile din ``market_settle``)."""
    # rândurile necitite la ultima citire a meciului sunt piețe scoase, cu preț vechi (păreau „peste prețul corect”)
    rows = conn.execute("""SELECT market_name, outcome, price FROM sb_offer WHERE match_id=? AND julianday(observed_at)>=
                           (SELECT julianday(MAX(observed_at)) FROM sb_offer WHERE match_id=?) - ?""", (match_id, match_id, OFFER_STALE_MIN / 1440)).fetchall()
    raw = {(r[0], r[1]): float(r[2]) for r in rows if r[2]}
    t = MS.teams(raw, MS.home_of(conn, match_id))
    return {(MS.norm(MS.canon(a, t)), MS.norm(MS.canon(b, t))): p for (a, b), p in raw.items()} if t else {}


def pinnacle_dist(conn: sqlite3.Connection, match_id: int, since: str, until: str) -> Optional[np.ndarray]:
    from betpredict.builder.claude_tickets import devig

    d: Dict[tuple, float] = {}
    for mk, ln, oc, x in conn.execute(
            """SELECT market, line, UPPER(outcome), decimal FROM odds_snapshot WHERE match_id=? AND source='bsd:pinnacle' AND period='FT'
               AND observed_at>=? AND observed_at<=? ORDER BY observed_at""", (match_id, since, until)):
        d[(mk, float(ln or 0), oc)] = float(x)
    x3 = [d.get(("1x2", 0.0, o)) for o in ("HOME", "DRAW", "AWAY")]
    overs = {ln: devig([d[("over_under", ln, "OVER")], d[("over_under", ln, "UNDER")]])[0] for ln in (1.5, 2.5, 3.5)
             if ("over_under", ln, "OVER") in d and ("over_under", ln, "UNDER") in d}
    return score_dist(devig(x3), overs) if all(x3) and overs else None


def price_pick(conn: sqlite3.Connection, match_id: int, key: str, since: str, until: str) -> Optional[Dict[str, Any]]:
    """Cota Superbet de acum și șansa corectă a unei selecții „SB:piață|ieșire”."""
    mn, oc = MS.split_key(key)
    price, g, v = current_offer(conn, match_id).get((mn, oc)), pinnacle_dist(conn, match_id, since, until), payoff(mn, oc)
    if not price or g is None or v is None or AVOID.search(mn):
        return None
    x = _sa_add(conn, match_id, g, mn, oc)
    p, back = float(g @ v[0]) + x, float(g @ v[1])
    return {"odds": price, "p": round(p, 4), "refund": round(back, 4), "q": round(p * price + back, 4), **({"sa": round(x, 4)} if x else {})}


def best_markets(conn: sqlite3.Connection, match_id: int, since: str, until: str, lo: float = 1.5, hi: float = 2.6,
                 top: int = 10) -> List[Dict[str, Any]]:
    """Cele mai bine plătite selecții ale meciului, cel mult una pe familie de piață."""
    g = pinnacle_dist(conn, match_id, since, until)
    if g is None:
        return []
    best: Dict[str, Dict[str, Any]] = {}
    for (mn, oc), price in current_offer(conn, match_id).items():
        if not lo <= price <= hi or AVOID.search(mn):
            continue
        v = payoff(mn, oc)
        if v is None:
            continue
        f = family(mn)
        x = _sa_add(conn, match_id, g, mn, oc)
        p, back = float(g @ v[0]) + x, float(g @ v[1])
        q = p * price + back
        if f not in best or q > best[f]["q"]:
            best[f] = {"market": mn, "selection": oc, "key": MS.key_of(mn, oc), "odds": price, "p": round(p, 4), "refund": round(back, 4), "q": round(q, 4), **({"sa": round(x, 4)} if x else {})}
    return sorted(best.values(), key=lambda x: -x["q"])[:top]
