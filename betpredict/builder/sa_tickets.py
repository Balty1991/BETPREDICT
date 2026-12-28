"""Biletul de probă SuperAvantaj (28.12.2026, aprobat de Alin): zilnic un bilet de ~10 doar din „1” sau „2” la meciurile din oferta
SuperAvantaj, unde pariul câștigă și dacă echipa conduce oricând cu 2 goluri. Se urmărește separat (rubrica Test).

Șansa selecției = șansa corectă Pinnacle + șansa ca echipa să conducă cu 2 goluri și să nu câștige. A doua se ia din distribuția
scorurilor: dintre toate ordinele în care pot cădea golurile unui scor h–a (h ≤ a), partea în care gazdele au avut un avans de 2 este
C(h+a, a+2) / C(h+a, h). Verificare: 1.037 de meciuri 13.11–27.12, la pauză conduseseră cu 2 fără să câștige 20 de echipe, din 37
așteptate pe tot meciul; iar din 43 de selecții pierdute de pe biletele noastre, 4 erau de fapt câștigate.

Pe 45 de zile un bilet de felul ăsta avea o valoare calculată de ~1,05–1,09 la 1 leu, dar doar 2–3 câștigate din ~25: prea puțin
ca să fie dovedit, de aceea e probă, cu miză mică. Un bilet salvat de SuperAvantaj nu mai primește SuperBonus."""
from __future__ import annotations

import itertools
import json
import math
import sqlite3
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from betpredict.builder import claude_markets as CM, match_cap, week_tickets as W
from betpredict.timeutil import canon_utc, ro_date_of

KIND, VARIANT, TARGET = "acca_sa", "sa10", 10.0
ODDS = (1.42, 2.40)
QMIN, QMAX = 0.95, 1.00      # cota Superbet față de prețul corect, fără SuperAvantaj; peste 1,00 sunt de obicei prețuri vechi
TOTAL = (8.5, 13.0)
LEGS = (3, 6)
POOL, LEAGUE_CAP = 14, 2
STAKE_U = 0.02


def _touch(h: int, a: int) -> float:
    """Din toate ordinele golurilor unui scor h–a pe care gazdele NU îl câștigă, partea în care au condus cu 2."""
    return math.comb(h + a, a + 2) / math.comb(h + a, h) if h <= a and a + 2 <= h + a else 0.0


TOUCH = (np.array([_touch(int(h), int(a)) for h, a in zip(CM.FH, CM.FA)]), np.array([_touch(int(a), int(h)) for h, a in zip(CM.FH, CM.FA)]))


def extra(g: np.ndarray) -> Tuple[float, float]:
    """(gazde, oaspeți): șansa să conducă oricând cu 2 goluri și să nu câștige."""
    return float(g @ TOUCH[0]), float(g @ TOUCH[1])


def pool(conn: sqlite3.Connection, now: datetime, cap: match_cap.MatchCap) -> List[Dict[str, Any]]:
    """La fiecare meci din ofertă, echipa cu valoarea cea mai mare."""
    sa = {r[0] for r in conn.execute("SELECT match_id FROM sb_flags WHERE sa=1")}
    used = {r[0] for r in conn.execute("SELECT l.match_id FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id WHERE t.kind=? AND t.status='pending'", (KIND,))}
    since, until = canon_utc((now - timedelta(hours=W.PIN_MAX_H)).isoformat()), canon_utc(now.isoformat())
    out = []
    for m in cap.keep(W.upcoming(conn, now)):
        if m.match_id not in sa or m.match_id in used:
            continue
        g = CM.pinnacle_dist(conn, m.match_id, since, until)
        if g is None:
            continue
        offer, ex, best = CM.current_offer(conn, m.match_id), extra(g), None
        for k, (oc, sel) in enumerate((("1", "HOME"), ("2", "AWAY"))):
            price, p = offer.get(("Final", oc)), float(g[CM.RES == 2 * k].sum())
            if not price or not ODDS[0] <= price <= ODDS[1] or not QMIN <= p * price <= QMAX:
                continue
            x = {"m": m, "selection": sel, "odds": price, "p0": p, "extra": ex[k], "p": p + ex[k], "q": (p + ex[k]) * price,
                 "team": m.home if k == 0 else m.away}
            if best is None or x["q"] > best["q"]:
                best = x
        if best:
            out.append(best)
    return out


def choose(cands: Sequence[Dict[str, Any]]) -> Optional[List[Dict[str, Any]]]:
    """3–6 selecții cu cota totală în jur de 10 și valoarea cea mai mare."""
    top, best, best_v = sorted(cands, key=lambda x: (-x["q"], x["m"].match_id))[:POOL], None, 0.0
    for n in range(LEGS[0], LEGS[1] + 1):
        for cb in itertools.combinations(top, n):
            if not TOTAL[0] <= math.prod(x["odds"] for x in cb) <= TOTAL[1]:
                continue
            lg = [x["m"].league_id or f"m{x['m'].match_id}" for x in cb]
            v = math.prod(x["q"] for x in cb)
            if v > best_v and max(map(lg.count, lg)) <= LEAGUE_CAP:
                best, best_v = list(cb), v
    return best


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Un bilet pe zi: întâi din meciurile de azi, apoi, dacă nu ajung, și din cele de mâine."""
    now = now or datetime.now(timezone.utc)
    if conn.execute("SELECT 1 FROM ticket WHERE kind=? AND day=? AND status!='replaced'", (KIND, today.isoformat())).fetchone():
        return {"tickets": 0, "have": True}
    cands = pool(conn, now, match_cap.load(conn, today))
    d0 = str(ro_date_of(canon_utc(now.isoformat())))
    d1 = str(ro_date_of(canon_utc((now + timedelta(days=1)).isoformat())))
    legs = choose([x for x in cands if x["m"].day == d0]) or choose([x for x in cands if x["m"].day in (d0, d1)])
    if not legs:
        return {"tickets": 0, "pool": len(cands), "skipped": "prea puține meciuri SuperAvantaj la preț bun azi și mâine"}
    return {"tickets": 1, "pool": len(cands), **_insert(conn, legs, today, now.isoformat(timespec="seconds").replace("+00:00", "Z"))}


def _insert(conn: sqlite3.Connection, legs: List[Dict[str, Any]], day: date, created: str) -> Dict[str, Any]:
    from betpredict.builder.calea100 import bonus_on

    legs = sorted(legs, key=lambda x: (x["m"].kickoff_utc, x["m"].match_id))
    total, p, p0 = (math.prod(x[k] for x in legs) for k in ("odds", "p", "p0"))
    bonus = bonus_on([x["odds"] for x in legs])
    payout = total + (total - 1) * bonus
    ev = p * total + p0 * (total - 1) * bonus - 1  # bonusul vine doar dacă toate câștigă la scorul final
    pc, fo = lambda x: f"{100 * x:.1f}%".replace(".", ","), W._fo
    notes = {"label": "SuperAvantaj ~10", "test": True, "sa": True, "paper": True, "risk_acknowledged": True, "superbonus": bonus, "payout_bonus": round(payout, 2),
             "leg_p": {f"{x['m'].match_id}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["m"].match_id, "s": x["selection"], "r": [
                 f"{x['team']} câștigă sau conduce oricând cu 2 goluri: șansă {pc(x['p'])}, din care {pc(x['extra'])} vine din SuperAvantaj. "
                 f"Cota corectă ar fi {fo(1 / x['p'])}, Superbet dă {fo(x['odds'])}."]} for x in legs],
             "reasons": [f"Probă: {len(legs)} meciuri din oferta SuperAvantaj, cota aproape de prețul corect Pinnacle.",
                         f"Șansa biletului: ~1 la {max(1, round(1 / p))}. Dacă îl salvează SuperAvantaj, plătește fără SuperBonus."]}
    with conn:
        tid = conn.execute(
            """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (KIND, VARIANT, "robot", TARGET, round(total, 2), round(p, 6), round(ev, 4), STAKE_U, "pending", created,
             json.dumps(notes, ensure_ascii=False), day.isoformat())).lastrowid
        for x in legs:
            conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                         (tid, None, x["m"].match_id, "1x2|0", x["selection"], x["odds"], "superbet"))
    return {"id": tid, "legs": len(legs), "odds": round(total, 2), "one_in": round(1 / p), "ev": round(ev, 3)}
