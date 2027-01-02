"""Cel mai bine plătit pariu al fiecărui meci, pentru biletele Robotului și ale Cornerelor (2.01.2027, aprobat de Alin).

Până acum cele două rubrici luau mereu aceleași piețe, la cote mici (~1,49), oricât de prost plătea Superbet la meciul acela: la ~10 ieșeau
6 meciuri și 1 leu valora 0,79 la Robot și 0,71 la Cornere. Acum, la fiecare meci se ia pariul care pierde cel mai puțin pentru cota pe care o
aduce (``loss``), iar biletul e combinația care valorează cel mai mult, cu SuperBonus.

Test pe cotele de închidere Superbet 13.11.2026–1.01.2027, decontate pe rezultate reale:
  * cornere (2.551 de meciuri, 30.839 de selecții): prețul corect vine din „Total cornere” (linia cea mai echilibrată, fără marjă) și din golurile
    Pinnacle. Se potrivește cu realitatea pe fiecare treaptă: 0,912 prezis → 0,887 întors; 0,930 → 0,931; 0,951 → 0,954; 0,968 → 0,973. Peste 1,00
    nu se confirmă (0,968 ± 0,08), de aici plafonul. Biletul de ~10: 0,78 → 0,92 la 1 leu, 4 meciuri în loc de 6;
  * goluri (2.175 de meciuri, 363.209 selecții): cel mai bun pariu al meciului, cotă ~1,86, a întors 0,960 ± 0,03, cât întorc și selecțiile vechi la
    1,49 (0,951), deci cota se strânge din mai puține meciuri. Un preț peste 0,95 se confirmă doar în parte (panta 0,28 ± 0,33) → ``goals_q``.
Cota mai mare singură nu ajută (marja crește cu cota); ajută alegerea prețului. Câte bilete ies rămâne o loterie: valorile sunt medii calculate."""
from __future__ import annotations

import math
import re
import sqlite3
from collections import Counter
from datetime import datetime, timedelta
from functools import lru_cache
from typing import Any, Dict, List, NamedTuple, Optional, Sequence, Tuple

import numpy as np

from betpredict.timeutil import canon_utc

ODDS = (1.42, 2.30)                  # de la 1,42 prinde SuperBonus și după o mică scădere; peste 2,30 marja e ~9%
Q_MIN, Q_ODD = 0.90, 1.05            # peste 1,05 e mai des o cotă citită greșit decât un cadou
GOALS = frozenset({"Final", "Total goluri", "Interval goluri", "Egal - Pariul se rambursează (DNB)", "Total goluri asiatice", "Handicap asiatic"})
CORNER_CAP, GOALS_CAP = 0.98, 0.97
TOP = 16
PIN_H = 72
LEAGUE_CAP = 3


class Spec(NamedTuple):
    total: Tuple[float, float]
    legs: Tuple[int, int]


SPECS = {10: Spec((9.0, 13.0), (3, 8)), 50: Spec((45.0, 70.0), (5, 13)), 100: Spec((90.0, 140.0), (6, 15)), 500: Spec((420.0, 700.0), (8, 18))}


def goals_q(q: float) -> float:
    """Cât valorează de fapt 1 leu pe un pariu pe goluri fără SuperAvantaj, după prețul lui față de Pinnacle."""
    return min(GOALS_CAP, 0.945 + 0.5 * (q - 0.95)) if q > 0.94 else q


# ---- cornere ---------------------------------------------------------------------------------------------------------------------------

K = np.arange(31)
SIZE = 40.0                          # cât variază totalul de cornere peste Poisson
PART = re.compile(r"(Peste|Sub) (\d+\.5) (goluri|cornere)")
LINE = re.compile(r"(Peste|Sub) (\d+\.5)")


@lru_cache(maxsize=1)
def _grid() -> np.ndarray:
    from math import lgamma

    def pmf(mu: float) -> List[float]:
        return [math.exp(lgamma(k + SIZE) - lgamma(SIZE) - lgamma(k + 1) + SIZE * math.log(SIZE / (SIZE + mu)) + k * math.log(mu / (SIZE + mu))) for k in K]

    return np.array([pmf(mu) for mu in np.arange(4.0, 17.0, 0.1)])


def corner_dist(prices: Dict[Tuple[str, str], float]) -> Optional[np.ndarray]:
    """Câte cornere se dau, din „Total cornere” Superbet fără marjă; None când lipsește o linie cu ambele cote."""
    best = None
    for line in np.arange(5.5, 14):
        o, u = prices.get(("Total cornere", f"Peste {line}")), prices.get(("Total cornere", f"Sub {line}"))
        if o and u and o > 1 and u > 1:
            p = (1 / o) / (1 / o + 1 / u)
            if best is None or abs(p - 0.5) < abs(best[1] - 0.5):
                best = (line, p)
    if best is None:
        return None
    return _grid()[int(np.abs(_grid()[:, K > best[0]].sum(1) - best[1]).argmin())]


def corner_p(market: str, outcome: str, corners: np.ndarray, goals: Optional[np.ndarray]) -> Optional[float]:
    """Șansa unei selecții cu cornere: „Total cornere” sau „Peste/Sub X goluri; Peste/Sub Y cornere” (de la 90 de minute, pe tot meciul)."""
    from betpredict.builder.claude_markets import TOT

    if market == "Total cornere":
        m = LINE.fullmatch(outcome)
        return float(corners[(K > float(m[2])) == (m[1] == "Peste")].sum()) if m else None
    parts = [PART.fullmatch(x.strip()) for x in market.split(";")]
    if len(parts) < 2 or not all(parts) or market != outcome or not any(x[3] == "cornere" for x in parts if x) or goals is None:
        return None
    gk, ck = np.ones(len(TOT), bool), np.ones(len(K), bool)
    for x in parts:
        if x[3] == "goluri":
            gk &= (TOT > float(x[2])) == (x[1] == "Peste")
        else:
            ck &= (K > float(x[2])) == (x[1] == "Peste")
    return float(goals[gk].sum() * corners[ck].sum())


def split(selection: str) -> Tuple[str, str]:
    """Piața și ieșirea de pe o selecție de bilet cu cornere („bb” sau „SB:”)."""
    s = selection[3:] if selection.startswith("SB:") else selection
    a, _, b = s.partition("|")
    return a.strip(), (b or a).strip()


# ---- alegerea --------------------------------------------------------------------------------------------------------------------------

def loss(q: float, odds: float) -> float:
    return -math.log(min(q, 1.0)) / math.log(odds)


def _rows(conn: sqlite3.Connection, now: datetime, hours: float) -> List[sqlite3.Row]:
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return cur.execute("""SELECT m.id, m.kickoff_utc, m.league_id, l.name league, m.home_name, m.away_name FROM match m LEFT JOIN league l ON l.id=m.league_id
                          WHERE m.kickoff_utc>? AND m.kickoff_utc<=? AND lower(COALESCE(m.status,'')) NOT IN ('postponed','cancelled','canceled','abandoned','suspended')
                          AND EXISTS (SELECT 1 FROM sb_offer o WHERE o.match_id=m.id)""",
                       (canon_utc((now + timedelta(minutes=10)).isoformat()), canon_utc((now + timedelta(hours=hours)).isoformat()))).fetchall()


def _pin(conn: sqlite3.Connection, mid: int, now: datetime) -> Optional[np.ndarray]:
    from betpredict.builder.claude_markets import pinnacle_dist

    return pinnacle_dist(conn, mid, canon_utc((now - timedelta(hours=PIN_H)).isoformat()), canon_utc(now.isoformat()))


def pool(conn: sqlite3.Connection, now: datetime, hours: float, corners: bool) -> List[Dict[str, Any]]:
    """Câte un pariu pe meci, cel mai bine plătit, doar la meciurile de la 10:00 la 24:00; ordonate de la cel mai bun."""
    from betpredict.builder import claude_markets as CM, market_settle as MS
    from betpredict.builder.super_tickets import SHORT_FROM_HOUR_RO
    from betpredict.timeutil import RO_TZ

    blind: Any = ()
    if corners:
        from betpredict.ingest.corners import blind_leagues

        blind = blind_leagues(conn, now)
    out = []
    for r in _rows(conn, now, hours):
        if r["league_id"] in blind or datetime.fromisoformat(canon_utc(r["kickoff_utc"]).replace("Z", "+00:00")).astimezone(RO_TZ).hour < SHORT_FROM_HOUR_RO:
            continue
        offer = CM.current_offer(conn, r["id"])
        g = _pin(conn, r["id"], now) if offer else None
        cd = corner_dist(offer) if corners else None
        if cd is None if corners else g is None:
            continue
        sa, best = not corners and CM.in_sa(conn, r["id"]), None
        for (mn, oc), price in offer.items():
            if not ODDS[0] <= price <= ODDS[1]:
                continue
            if corners:
                p = corner_p(mn, oc, cd, g)
                raw = None if p is None else p * price
                q = None if raw is None else min(CORNER_CAP, raw)
            else:
                if CM.family(mn) not in GOALS or sa and (mn, oc) in CM.SA_SIDE:   # victoriile SuperAvantaj au rubrica lor
                    continue
                v = CM.payoff(mn, oc)
                raw = None if v is None else float(g @ v[0]) * price + float(g @ v[1])
                q = None if raw is None else goals_q(raw)
            if q is None or not Q_MIN <= raw <= Q_ODD:
                continue
            if best is None or loss(q, price) < best["loss"]:
                best = {"match_id": r["id"], "kickoff": r["kickoff_utc"], "league_id": r["league_id"], "league": r["league"], "home": r["home_name"],
                        "away": r["away_name"], "market": mn, "outcome": oc, "key": MS.key_of(mn, oc), "odds": price, "q": q, "p": q / price, "loss": loss(q, price)}
        if best:
            out.append(best)
    return sorted(out, key=lambda x: (x["loss"], x["match_id"]))


def value(legs: Sequence[Dict[str, Any]]) -> float:
    from betpredict.builder.calea100 import bonus_on

    total = math.prod(x["odds"] for x in legs)
    return math.prod(x["q"] for x in legs) * (1 + bonus_on([x["odds"] for x in legs]) * (total - 1) / total)


def choose(rows: Sequence[Dict[str, Any]], target: float) -> Optional[List[Dict[str, Any]]]:
    """Combinația cu cota în jurul țintei care valorează cel mai mult: un meci o dată, cel mult ``LEAGUE_CAP`` din aceeași ligă."""
    from betpredict.builder.calea100 import bonus_on

    (lo, hi), (kmin, kmax) = SPECS[int(target)]
    top = sorted(rows, key=lambda x: (x["loss"], x["match_id"]))[:TOP]
    if len(top) < kmin:
        return None
    bits = ((np.arange(1 << len(top))[:, None] >> np.arange(len(top))) & 1).astype(np.float32)
    n, total = bits.sum(1), np.exp(bits @ np.array([math.log(x["odds"]) for x in top], np.float32))
    for a, b in ((lo, hi), (lo * 0.85, hi * 1.35)):   # când pariurile bune au toate cam aceeași cotă, fereastra se lărgește puțin
        ok = np.flatnonzero((n >= kmin) & (n <= kmax) & (total >= a) & (total <= b))
        if len(ok):
            break
    else:
        return None
    grid = np.array([bonus_on([1.5] * k) for k in range(len(top) + 1)])   # toate selecțiile prind bonusul: contează doar câte sunt
    v = np.exp(bits[ok] @ np.array([math.log(x["q"]) for x in top], np.float32)) * (1 + grid[n[ok].astype(int)] * (total[ok] - 1) / total[ok])
    for i in ok[np.argsort(-v, kind="stable")[:4000]]:
        legs = [x for x, b in zip(top, bits[i]) if b]
        if max(Counter(x["league_id"] or f"m{x['match_id']}" for x in legs).values()) <= LEAGUE_CAP:
            return legs
    return None


NATIVE = {("Final", "1"): ("1x2", 0.0, "HOME"), ("Final", "X"): ("1x2", 0.0, "DRAW"), ("Final", "2"): ("1x2", 0.0, "AWAY")}


def native(market: str, outcome: str) -> Optional[Tuple[str, float, str]]:
    """Piețele simple se scriu ca în restul aplicației (scor live, cotă reîmprospătată); restul rămân „SB:”."""
    m = LINE.fullmatch(outcome) if market == "Total goluri" else None
    return ("over_under", float(m[2]), "OVER" if m[1] == "Peste" else "UNDER") if m else NATIVE.get((market, outcome))


def why(x: Dict[str, Any]) -> str:
    fo = lambda v: f"{v:.2f}".replace(".", ",")  # noqa: E731
    return f"Cel mai bine plătit pariu al meciului: din 100 de lei se întorc în medie cam {x['q'] * 100:.0f}, la cota {fo(x['odds'])}."
