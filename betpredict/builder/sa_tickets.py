"""Rubrica SuperAvantaj (28.12.2026, cerută de Alin): bilete de ~10, ~50, ~100 și (din 2.01.2027) ~300–500, doar din „1” sau „2” la meciurile din oferta
SuperAvantaj, unde pariul câștigă și dacă echipa conduce oricând cu 2 goluri.

Șansa selecției = șansa corectă Pinnacle + șansa ca echipa să conducă cu 2 goluri și să nu câștige. A doua se ia din distribuția
scorurilor: dintre toate ordinele în care pot cădea golurile unui scor h–a (h ≤ a), partea în care gazdele au avut un avans de 2 este
C(h+a, a+2) / C(h+a, h).

Verificare pe 1.069 de meciuri din ofertă (19.11–28.12), selecții la cote de 1,30–2,40 și cota de închidere: din 1 leu s-au întors
0,998 ± 0,034, față de 0,959 la scorul final; calculul de aici spunea 1,005. Pe bilete întregi sunt doar 35 de zile de date, prea puțin
ca să fie dovedit. Un bilet salvat de SuperAvantaj nu mai primește SuperBonus, așa că bonusul se socotește doar pe șansa simplă.

Verificat din nou pe 2.01.2027: 712 selecții la 1,42–2,40 au întors 1,00 ± 0,04 din 1 leu, față de ~0,94 la selecțiile obișnuite din aceeași plajă.
La ~100 și peste, biletele refăcute pe zilele trecute au ieșit mai rar decât spunea calculul, deci acolo avantajul nu e confirmat."""
from __future__ import annotations

import itertools
import json
import math
import sqlite3
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from betpredict.builder import claude_markets as CM, match_cap, week_tickets as W
from betpredict.builder.calea100 import bonus_on
from betpredict.builder.claude_markets import sa_extra as extra
from betpredict.timeutil import canon_utc, ro_date_of

KIND = "acca_sa"
ODDS = (1.42, 2.40)
QMIN, QMAX = 0.95, 1.00      # cota Superbet față de prețul corect, fără SuperAvantaj; peste 1,00 sunt de obicei prețuri vechi
# 2.01.2027 (aprobat de Alin): pe biletele rubricii nu intră echipa pe care clasamentul o arată mult mai bună decât o arată cota. Diferența de
# puncte pe meci față de adversar minus cea așteptată din șanse (1,71 × diferența lor, ±0,22 terenul) ≥ 0,35: casa știe ceva ce clasamentul nu
# arată. Pe meciurile din ofertă, 19.11–1.01, cu plata SuperAvantaj: 77 astfel de selecții au întors 0,91 din 1 leu, celelalte 355 1,02.
FORM_MAX, FORM_K, FORM_HOME, FORM_MIN_N = 0.35, 1.71, 0.22, 5
QSA = 0.98                   # valoarea minimă a unei selecții, cu SuperAvantaj
STAKE_U = 0.02
LIST_LO = 1.30               # în lista din Predicții intră și cotele mici; pe bilete nu, că nu prind SuperBonusul


@dataclass(frozen=True)
class Tier:
    variant: str
    target: float
    total: Tuple[float, float]
    legs: Tuple[int, int]
    days: Tuple[int, ...]    # ferestrele încercate pe rând: 0 = doar azi, 1 = azi și mâine…
    pool: int
    league_cap: int
    daily: bool              # True = unul pe zi; False = unul în joc, refăcut când se termină


TIERS = (Tier("sa10", 10.0, (8.5, 13.0), (3, 6), (0, 1), 14, 2, True),
         Tier("sa50", 50.0, (45.0, 70.0), (5, 9), (1, 2), 16, 3, False),
         Tier("sa100", 100.0, (90.0, 140.0), (6, 11), (1, 2, 3), 16, 3, False),
         Tier("sa400", 400.0, (280.0, 500.0), (8, 13), (2, 3, 4), 16, 3, False))
DAY_MAX, DAY_Q = 3, 1.00     # ~10: în zilele cu multe meciuri bune se mai fac două, doar din meciurile de azi și doar dacă biletul valorează cel puțin cât costă
DAY_COMMON = 2               # câte meciuri pot avea acestea în comun cu un bilet lung al rubricii: lungile se fac cu zile înainte și ocupau toată sâmbăta
LONG = "sa400"               # iese o dată la câteva sute: își lasă meciurile celorlalte trepte când altfel nu s-ar putea face


def pool(conn: sqlite3.Connection, now: datetime, lo: float = ODDS[0]) -> List[Dict[str, Any]]:
    """La fiecare meci din ofertă, echipa cu valoarea cea mai mare."""
    sa = {r[0] for r in conn.execute("SELECT match_id FROM sb_flags WHERE sa=1")}
    since, until = canon_utc((now - timedelta(hours=W.PIN_MAX_H)).isoformat()), canon_utc(now.isoformat())
    out = []
    for m in W.upcoming(conn, now):
        if m.match_id not in sa:
            continue
        g = CM.pinnacle_dist(conn, m.match_id, since, until)
        if g is None:
            continue
        offer, ex, best = CM.current_offer(conn, m.match_id), extra(g), None
        for k, (oc, sel) in enumerate((("1", "HOME"), ("2", "AWAY"))):
            price, p = offer.get(("Final", oc)), float(g[CM.RES == 2 * k].sum())
            if not price or not lo <= price <= ODDS[1] or not QMIN <= p * price <= QMAX:
                continue
            x = {"m": m, "selection": sel, "odds": price, "p0": p, "rival": float(g[CM.RES == 2 * (1 - k)].sum()), "extra": ex[k], "p": p + ex[k], "q": (p + ex[k]) * price,
                 "team": m.home if k == 0 else m.away}
            if x["q"] >= QSA and (best is None or x["q"] > best["q"]):
                best = x
        if best:
            out.append(best)
    return out


def inflated(conn: sqlite3.Connection, cands: Sequence[Dict[str, Any]], now: datetime) -> Set[int]:
    """Meciurile la care echipa aleasă stă în clasament mult mai bine decât spune cota (``FORM_MAX``); cu prea puține meciuri jucate nu judecăm."""
    out: Set[int] = set()
    iso = canon_utc(now.isoformat())

    def ppg(season: Any, team: Any) -> Optional[float]:
        rows = conn.execute("SELECT home_id, ft_home, ft_away FROM match WHERE season_id=? AND (home_id=? OR away_id=?) AND status='finished' "
                            "AND ft_home IS NOT NULL AND ft_away IS NOT NULL AND kickoff_utc<?", (season, team, team, iso)).fetchall()
        pts = [3 if d > 0 else int(d == 0) for d in ((r[1] - r[2]) * (1 if r[0] == team else -1) for r in rows)]
        return sum(pts) / len(pts) if len(pts) >= FORM_MIN_N else None

    for x in cands:
        r = conn.execute("SELECT season_id, home_id, away_id FROM match WHERE id=?", (x["m"].match_id,)).fetchone()
        if r is None or r[0] is None or x.get("rival") is None:
            continue
        home, away = ppg(r[0], r[1]), ppg(r[0], r[2])
        if home is None or away is None:
            continue
        side = 1 if x["selection"] == "HOME" else -1
        if side * (home - away) - FORM_K * (x["p0"] - x["rival"]) + side * FORM_HOME >= FORM_MAX:
            out.add(x["m"].match_id)
    return out


def list_doc(conn: sqlite3.Connection, now: datetime) -> Dict[str, Any]:
    """api/superavantaj.json: selecțiile la preț bun (de la 1,30, unde s-a măsurat) și toate meciurile viitoare din ofertă, pentru semnul din aplicație."""
    iso = canon_utc(now.isoformat())
    ids = {r[0]: (r[1], r[2]) for r in conn.execute("SELECT m.id, m.home_id, m.away_id FROM match m JOIN sb_flags f ON f.match_id=m.id WHERE f.sa=1 AND m.kickoff_utc>?", (iso,))}
    rows = [{"match_id": x["m"].match_id, "kickoff_utc": x["m"].kickoff_utc, "day": x["m"].day, "home": x["m"].home, "away": x["m"].away, "league": x["m"].league,
             "home_id": ids.get(x["m"].match_id, (None, None))[0], "away_id": ids.get(x["m"].match_id, (None, None))[1],
             "sel": x["selection"], "odds": x["odds"], "p": round(x["p"], 4), "extra": round(x["extra"], 4), "q": round(x["q"], 4)} for x in pool(conn, now, LIST_LO)]
    return {"schema": "betpredict.superavantaj.v1", "generated_at": iso, "rows": rows, "matches": sorted(ids)}


def value(legs: Sequence[Dict[str, Any]]) -> float:
    """Cât valorează 1 leu pus pe bilet: cota întreagă pe șansa cu SuperAvantaj, plus SuperBonusul doar când toate câștigă la scorul final."""
    total, p, p0 = (math.prod(x[k] for x in legs) for k in ("odds", "p", "p0"))
    return p * total + p0 * (total - 1) * bonus_on([x["odds"] for x in legs])


def choose(cands: Sequence[Dict[str, Any]], tier: Tier = TIERS[0], others: Sequence[Set[int]] = (), common: int = 0) -> Optional[List[Dict[str, Any]]]:
    """Combinația cu cota în jurul țintei și valoarea cea mai mare, cu cel mult ``common`` meciuri din fiecare bilet din ``others``."""
    top = sorted(cands, key=lambda x: (-x["q"], x["m"].match_id))[:tier.pool]
    best, best_v = None, 0.0
    for n in range(tier.legs[0], tier.legs[1] + 1):
        for cb in itertools.combinations(top, n):
            if not tier.total[0] <= math.prod(x["odds"] for x in cb) <= tier.total[1]:
                continue
            v = value(cb)
            if v <= best_v or any(sum(x["m"].match_id in o for x in cb) > common for o in others):
                continue
            lg = Counter(x["m"].league_id or f"m{x['m'].match_id}" for x in cb)
            if max(lg.values()) <= tier.league_cap:
                best, best_v = list(cb), v
    return best


def _live(conn: sqlite3.Connection) -> Dict[int, Tuple[str, Set[int]]]:
    """Biletele rubricii încă în joc: id → (tipul, meciurile)."""
    out: Dict[int, Tuple[str, Set[int]]] = {}
    for tid, v, mid in conn.execute("SELECT t.id, t.variant, l.match_id FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id WHERE t.kind=? AND t.status='pending' "
                                    "AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost')", (KIND,)):
        out.setdefault(tid, (v, set()))[1].add(mid)
    return out


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """~10: unul pe zi, iar în zilele cu ofertă bună până la ``DAY_MAX`` (2.01.2027, cerut de Alin): pe 35 de zile, în 12 erau meciuri pentru 2–3
    bilete, în 9 nici pentru unul. Cele în plus se fac ultimele, fără meciuri comune între ele și cu cel mult ``DAY_COMMON`` din fiecare bilet lung. ~50, ~100 și ~300–500: mereu câte unul în joc; altul vine după ce se termină. Un meci stă pe un singur bilet din rubrică;
    doar meciurile biletului lung (``LONG``) se pot folosi a doua oară, dacă fără ele un bilet mai mic nu s-ar putea face.

    Rubrica nu intră la limita comună de 3 bilete pe meci (match_cap): cele câteva zeci de meciuri din ofertă sunt aproape toate ocupate de
    Robot și Claude, iar biletele de ~50 și ~100 n-ar mai ieși. Aceeași victorie nu stă însă pe mai mult de 3 bilete din toată aplicația (``match_cap.sa_uses``)."""
    now = now or datetime.now(timezone.utc)
    with conn:  # biletul de probă din 28.12 intră în rubrică
        conn.execute("UPDATE ticket SET notes=json_remove(notes,'$.test') WHERE kind=? AND json_extract(notes,'$.test') IS NOT NULL", (KIND,))
    live = _live(conn)
    have = {v for v, _ in live.values()}
    need = [t for t in TIERS if (conn.execute("SELECT 1 FROM ticket WHERE kind=? AND variant=? AND day=? AND status!='replaced'",
                                              (KIND, t.variant, today.isoformat())).fetchone() is None if t.daily else t.variant not in have)]
    first = next((t for t in TIERS if t.daily), None)
    made_today = conn.execute("SELECT COUNT(*) FROM ticket WHERE kind=? AND variant=? AND day=? AND status!='replaced'", (KIND, first.variant, today.isoformat())).fetchone()[0] if first else DAY_MAX
    if not need and made_today >= DAY_MAX:
        return {"tickets": 0, "have": True}
    used = {m for v, ids in live.values() if v != LONG for m in ids}
    long_ids = {m for v, ids in live.values() if v == LONG for m in ids}
    uses = match_cap.sa_uses(conn)  # aceeași victorie, cel mult 3 bilete în toate rubricile
    good = [x for x in pool(conn, now) if uses[x["m"].match_id] < match_cap.MATCH_CAP]
    form = inflated(conn, good, now)
    good = [x for x in good if x["m"].match_id not in form]
    cands = [x for x in good if x["m"].match_id not in used]
    created = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    seen = match_cap.everywhere(conn, today)
    fresh = lambda rows, make: match_cap.pick_fresh(rows, seen, lambda x: x["m"].match_id, make, value)  # noqa: E731
    made, skipped = [], []
    for t in need:
        legs = None
        for taken, d in itertools.product((used | long_ids, used) if long_ids else (used,), t.days):
            days = {str(ro_date_of(canon_utc((now + timedelta(days=k)).isoformat()))) for k in range(d + 1)}
            rows = [x for x in cands if x["m"].day in days and x["m"].match_id not in taken]
            legs = fresh(rows, lambda part: choose(part, t))
            if legs:
                break
        if not legs:
            skipped.append(t.variant)
            continue
        made.append(_insert(conn, legs, today, created, t))
        used |= {x["m"].match_id for x in legs}
        seen.update(x["m"].match_id for x in legs)
        made_today += t is first
    while first and 1 <= made_today < DAY_MAX:
        now_live = list(_live(conn).values())
        small, longs = {m for v, ids in now_live if v == first.variant for m in ids}, [ids for v, ids in now_live if v != first.variant]
        rows = [x for x in good if x["m"].day == str(ro_date_of(canon_utc(now.isoformat()))) and x["m"].match_id not in small]
        legs = fresh(rows, lambda part: next((g for k in range(DAY_COMMON + 1) for g in [choose(part, first, longs, k)] if g and value(g) >= DAY_Q), None))
        if not legs:
            break
        made.append(_insert(conn, legs, today, created, first))
        seen.update(x["m"].match_id for x in legs)
        made_today += 1
    return {"tickets": len(made), "pool": len(cands), "form_out": len(form), "made": made, "skipped": skipped}


def _insert(conn: sqlite3.Connection, legs: List[Dict[str, Any]], day: date, created: str, tier: Tier) -> Dict[str, Any]:
    legs = sorted(legs, key=lambda x: (x["m"].kickoff_utc, x["m"].match_id))
    total, p = (math.prod(x[k] for x in legs) for k in ("odds", "p"))
    bonus = bonus_on([x["odds"] for x in legs])
    payout = total + (total - 1) * bonus
    ev = value(legs) - 1
    pc, fo = lambda x: f"{100 * x:.1f}%".replace(".", ","), W._fo
    notes = {"label": f"SuperAvantaj ~{tier.target:.0f}", "sa": True, "paper": True, "risk_acknowledged": True, "superbonus": bonus, "payout_bonus": round(payout, 2),
             "leg_p": {f"{x['m'].match_id}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["m"].match_id, "s": x["selection"], "r": [
                 f"{x['team']} câștigă sau conduce oricând cu 2 goluri: șansă {pc(x['p'])}, din care {pc(x['extra'])} vine din SuperAvantaj. "
                 f"Cota corectă ar fi {fo(1 / x['p'])}, Superbet dă {fo(x['odds'])}."]} for x in legs],
             "reasons": [f"{len(legs)} meciuri din oferta SuperAvantaj, cota aproape de prețul corect Pinnacle.",
                         f"Șansa biletului: ~1 la {max(1, round(1 / p))}. Dacă îl salvează SuperAvantaj, plătește fără SuperBonus."]}
    with conn:
        tid = conn.execute(
            """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (KIND, tier.variant, "robot", tier.target, round(total, 2), round(p, 6), round(ev, 4), STAKE_U, "pending", created,
             json.dumps(notes, ensure_ascii=False), day.isoformat())).lastrowid
        for x in legs:
            conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                         (tid, None, x["m"].match_id, "1x2|0", x["selection"], x["odds"], "superbet"))
    return {"id": tid, "variant": tier.variant, "legs": len(legs), "odds": round(total, 2), "one_in": round(1 / p), "ev": round(ev, 3)}
