"""Biletele pe mai multe zile (28.12.2026, cererea lui Alin): cele mai bune meciuri din fiecare zi, miză mică. Mereu în joc, cerut de Alin
pe 29.12 („1-3 în paralel”): la Robot (``acca_week``) până la 2 pe 3 zile, 3 pe 7 zile și trei big win (~5.000, ~1.500 și unul SuperAvantaj); la Claude (``claude``/``week``) până la 3. Când unul se pierde sau se termină, următoarea rulare face altul.

O singură selecție pe meci: piața de goluri Superbet cu marja cea mai mică față de prețul corect Pinnacle (``claude_markets``) sau, din
28.12 seara, o victorie din oferta SuperAvantaj. Dintre toate combinațiile se ia cea care valorează cel mai mult la 1 leu (``assemble``).
Pe oferta din 28.12, 13:25, după calcul: 3 zile 0,97 → 1,16, 7 zile 1,12 → 1,24, big win 1,14 → 1,17; biletele cu SuperAvantaj sunt încă nedovedite.
Fără cupe naționale, internaționale și meciuri de noapte; fără prețuri „prea bune” (peste QMAX), care sunt de obicei vechi.

De ce doar prețul (verificat 28.12.2026):
  * modelul Robotului (Dixon-Coles + Elo + LightGBM) nu adaugă nimic peste Pinnacle pe 2.072 de meciuri (pondere 0,07 ± 0,07), iar
    Elo nu adaugă nimic peste cota medie pe 9.119 meciuri de test din ultimele două sezoane; de aceea nu mai are întâietate pe bilet;
  * „Pinnacle și media caselor de acord, cota nu crește” a arătat +2,7% la cote 1,50–1,75, dar nu s-a ținut la cotele vecine:
    noroc, deci nu se folosește.
De ce toate selecțiile de la 1,42: SuperBonusul (din 3 selecții de la 1,40; +25% din profit la 10, apoi +5% pe selecție, cel mult
100%) e singurul lucru care acoperă o parte din marjă. Regulamentul numără doar cotele de la 1,40 (citit 28.12.2026; în prima zi
biletele se făceau de la 1,36 și jumătate din selecții nu intrau la bonus). De la 1,42, ca o scădere mică să nu scoată selecția.
La cea mai bună selecție pe meci (13.11–26.12, 1.630 de meciuri) din 1 leu se întorc 0,96–0,98: nu e un câștig dovedit.
  * ~11 selecții → cotă ~70, +30%; ~14 → cotă ~300, +45%; cel puțin 21 („big win”, cerut de Alin) → cotă ~5.000, +80%.
"""
from __future__ import annotations

import json
import math
import sqlite3
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from betpredict.builder import match_cap
from betpredict.timeutil import canon_utc, ro_date_of

KIND = "acca_week"
CLAUDE_VARIANT = "week"
DAYS = 7
PER_DAY = 6
LEAGUE_CAP = 3
MAX_SHARED = 3        # meciuri comune între oricare două bilete „7 zile” în joc
START_MIN = 90        # primul meci la cel puțin 90 de minute: rularea și publicarea durează, iar biletul trebuie și pus
OFFER_MAX_H = 12      # oferta Superbet a meciului, citită de cel mult atât
PIN_MAX_H = 72        # Pinnacle se scrie doar când se schimbă, deci o citire mai veche e încă valabilă
QMIN, QMAX = 0.93, 0.99
STAKE_U = 0.02
SA_ODDS = (1.60, 2.40)
GOALS = (1.42, 1.56)  # cotele la piețele de goluri; victoriile SuperAvantaj merg până la 2,40


@dataclass(frozen=True)
class Slot:
    kind: str
    variant: str
    by: str
    legs: Tuple[int, int]
    total: Tuple[float, float]
    target: float
    label: str
    per_day: int
    days: int            # primele câte zile cu meciuri
    live: int = 1        # câte bilete de felul ăsta stau în joc deodată
    sa_only: bool = False  # doar victorii din oferta SuperAvantaj, la cotele SA_ODDS


SLOTS: Tuple[Slot, ...] = (
    # 1.01.2027: biletele pe care Alin le urmărește în primul rând, mereu două în joc; aleg primele, 2–5 meciuri pe zi
    Slot(KIND, "w3", "robot", (21, 24), (4000.0, 8000.0), 5000.0, "7 zile · big win 4.000+", 5, DAYS),
    Slot(KIND, "w4", "robot", (20, 22), (1000.0, 1800.0), 1500.0, "7 zile · big win 1.000+", 5, DAYS),
    # al treilea big win (cerut de Alin, 1.01.2027): mai puține meciuri, toate plătite și la 2 goluri avans, deci iese de peste două ori mai des
    Slot(KIND, "w5", "robot", (10, 14), (900.0, 1500.0), 1200.0, "7 zile · big win SuperAvantaj", 5, DAYS, sa_only=True),
    Slot(KIND, "w1", "robot", (8, 12), (50.0, 95.0), 70.0, "3 zile · cotă mică", 4, 3, live=2),
    Slot(KIND, "w2", "robot", (12, 16), (200.0, 400.0), 300.0, "7 zile · SuperBonus", PER_DAY, DAYS, live=3),
    Slot("claude", CLAUDE_VARIANT, "claude", (12, 16), (200.0, 400.0), 300.0, "7 zile", PER_DAY, DAYS, live=3),
)


def active(conn: sqlite3.Connection, kind: str, variant: str) -> int:
    """Câte bilete de felul ăsta sunt în joc, fără nicio selecție pierdută."""
    return conn.execute("""SELECT COUNT(*) FROM ticket t WHERE t.kind=? AND t.variant=? AND t.status='pending'
                           AND NOT EXISTS (SELECT 1 FROM ticket_leg l WHERE l.ticket_id=t.id AND l.result='lost')""",
                        (kind, variant)).fetchone()[0]


BIG = ("w3", "w4", "w5")


def _live_matches(conn: sqlite3.Connection, big: bool = False) -> List[Set[int]]:
    """Meciurile biletelor în joc. Big win-ul SuperAvantaj (w5) contează doar între big win-uri (``big``): altfel nu ține loc pentru nimeni."""
    only = "t.kind='acca_week' AND t.variant IN ('w3','w4','w5')" if big else "t.variant!='w5'"
    per: Dict[int, Set[int]] = {}
    for tid, mid in conn.execute(f"""SELECT t.id, l.match_id FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
                                    WHERE t.status='pending' AND {only} AND (t.kind=? OR (t.kind='claude' AND t.variant=?))
                                      AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost')""", (KIND, CLAUDE_VARIANT)):
        per.setdefault(tid, set()).add(mid)
    return list(per.values())


def upcoming(conn: sqlite3.Connection, now: datetime) -> List[SimpleNamespace]:
    """Meciurile de cluburi din următoarele 7 zile, între 10 și 24 ora României, cu oferta Superbet citită de curând."""
    from betpredict.builder import super_tickets as S

    iso = lambda d: canon_utc(d.isoformat())  # noqa: E731
    out, names = [], set()
    for mid, ko, h, a, lid, lg in conn.execute(
            """SELECT m.id, m.kickoff_utc, m.home_name, m.away_name, m.league_id, l.name FROM match m LEFT JOIN league l ON l.id=m.league_id
               WHERE m.kickoff_utc>? AND m.kickoff_utc<=? AND (m.status IS NULL OR m.status IN ('notstarted','upcoming','scheduled'))
                 AND EXISTS (SELECT 1 FROM sb_offer o WHERE o.match_id=m.id AND o.observed_at>=?) ORDER BY m.kickoff_utc, m.id""",
            (iso(now + timedelta(minutes=START_MIN)), iso(now + timedelta(days=DAYS)), iso(now - timedelta(hours=OFFER_MAX_H)))).fetchall():
        m = SimpleNamespace(match_id=mid, kickoff_utc=ko, home=h, away=a, league_id=lid, league=lg, day=str(ro_date_of(ko)))
        if not S.day_hours_ok(m) or S.is_intl(m) or S.is_cup(m) or (h, a) in names:
            continue
        names.add((h, a))
        out.append(m)
    return out


def _pct(x: float) -> str:
    return f"{x:.0%}"


def _fo(x: float) -> str:
    return f"{x:.2f}".replace(".", ",")


def market_legs(conn: sqlite3.Connection, matches: Sequence[SimpleNamespace], now: datetime, lo: float, hi: float) -> List[Dict[str, Any]]:
    """La fiecare meci, piața de goluri Superbet cu marja cea mai mică față de prețul corect Pinnacle."""
    from betpredict.builder.claude_markets import best_markets

    since, until = canon_utc((now - timedelta(hours=PIN_MAX_H)).isoformat()), canon_utc(now.isoformat())
    out = []
    for m in matches:
        # selecțiile cu rambursare arată o „șansă” umflată (banii înapoi nu fac biletul), deci rămân pe dinafară
        b = next((x for x in best_markets(conn, m.match_id, since, until, lo, hi, 40) if x["refund"] <= 0.01 and QMIN <= x["q"] <= QMAX), None)
        if b:
            out.append({"m": m, "market": "sb|0", "selection": b["key"], "odds": b["odds"], "p": b["p"], "extra": 0.0, "q": b["q"], "sa": False,
                        "why": f"Șansă {_pct(b['p'])}; cota corectă după Pinnacle ar fi {_fo(1 / b['p'])}, Superbet dă {_fo(b['odds'])}. "
                               "Cea mai bine plătită piață de goluri a meciului la cote de felul ăsta."})
    return out


def sa_legs(conn: sqlite3.Connection, now: datetime, free: bool = False) -> List[Dict[str, Any]]:
    """Victoriile din oferta SuperAvantaj la preț bun. Aceeași victorie stă pe cel mult două bilete de aici, ca să rămână loc și la SuperAvantaj;
    ``free`` = fără limita asta, doar cotele ``SA_ODDS`` (pentru w5, care nu ocupă locuri)."""
    from betpredict.builder import sa_tickets as SA

    uses = match_cap.sa_uses(conn)
    return [{"m": x["m"], "market": "1x2|0", "selection": x["selection"], "odds": x["odds"], "p": x["p"], "extra": x["extra"], "q": min(1.0, x["q"]), "sa": True,
             "why": f"{x['team']} câștigă sau conduce oricând cu 2 goluri (SuperAvantaj): șansă {_pct(x['p'])}. Cota corectă ar fi {_fo(1 / x['p'])}, "
                    f"Superbet dă {_fo(x['odds'])}."} for x in SA.pool(conn, now)
            if (SA_ODDS[0] <= x["odds"] <= SA_ODDS[1] if free else uses[x["m"].match_id] < match_cap.MATCH_CAP - 1)]


def assemble(legs: Sequence[Dict[str, Any]], n: Tuple[int, int], total: Tuple[float, float], others: Sequence[Set[int]] = (),
             per_day: int = PER_DAY, every_day: bool = True, sa_only: bool = False, big: Sequence[Set[int]] = ()) -> List[Dict[str, Any]]:
    """Combinația care valorează cel mai mult la 1 leu: cota în interval, un meci o dată, cel mult ``per_day`` pe zi și, dacă se poate,
    cel puțin unul din fiecare zi (``every_day``); cel mult jumătate SuperAvantaj, cel mult 3 dintr-o ligă și 3 comune cu alt bilet în joc.
    ``big`` = big win-urile în joc: cu ele, cel mult un sfert din meciurile celui mai scurt, ca în ``day_plan.choose`` (altfel nu intră în listă)."""
    import numpy as np
    from scipy.optimize import Bounds, LinearConstraint, milp

    from betpredict.builder.r2_tickets import value

    legs = sorted(legs, key=lambda x: (x["m"].kickoff_utc, x["m"].match_id, x["selection"]))
    if len(legs) < n[0]:
        return []
    row = lambda f: np.array([float(f(x)) for x in legs])  # noqa: E731
    keys = lambda f: sorted({f(x) for x in legs}, key=str)  # noqa: E731
    league = lambda x: x["m"].league_id or f"m{x['m'].match_id}"  # noqa: E731
    gain = -row(lambda x: math.log(x["q"]))
    base = [(row(lambda x: math.log(x["odds"])), math.log(total[0]), math.log(total[1]))]
    base += [(row(lambda x: x["m"].match_id == k), 0, 1) for k in keys(lambda x: x["m"].match_id)]
    base += [(row(lambda x: league(x) == k), 0, LEAGUE_CAP) for k in keys(league)]
    base += [(row(lambda x: x["m"].match_id in o), 0, MAX_SHARED) for o in others]
    for least in ((1, 0) if every_day else (0,)):  # fără „cel puțin unul pe zi” doar dacă altfel nu iese niciun bilet
        best, best_v = [], 0.0
        for k in range(n[0], n[1] + 1):
            rules = base + [(row(lambda x: x["m"].day == d), least, per_day) for d in keys(lambda x: x["m"].day)]
            rules += [(row(lambda x: x["m"].match_id in o), 0, min(MAX_SHARED, max(1, min(k, len(o)) // 4))) for o in big]
            rules += [(np.ones(len(legs)), k, k), (row(lambda x: x["sa"]), 0, k if sa_only else (k + 1) // 2)]
            a, lo, hi = zip(*rules)
            r = milp(gain, constraints=LinearConstraint(np.array(a), lo, hi), integrality=np.ones(len(legs)), bounds=Bounds(0, 1), options={"time_limit": 2, "mip_rel_gap": 0.01})
            pick = [x for x, v in zip(legs, r.x) if v > 0.5] if r.x is not None else []
            if pick and value(pick) > best_v:
                best, best_v = pick, value(pick)
        if best:
            return best
    return []


def _insert(conn: sqlite3.Connection, slot: Slot, legs: Sequence[Dict[str, Any]], day: date, created: str) -> Dict[str, Any]:
    from betpredict.builder.calea100 import bonus_on

    from betpredict.builder.r2_tickets import value

    kind = slot.kind
    total, p = math.prod(x["odds"] for x in legs), math.prod(x["p"] for x in legs)
    bonus = bonus_on([x["odds"] for x in legs])
    payout = total + (total - 1) * bonus
    days = len({x["m"].day for x in legs})
    n_sa, val = sum(x["sa"] for x in legs), value(legs)
    how = "Doar victorii din oferta SuperAvantaj: pariul se plătește și dacă echipa conduce oricând cu 2 goluri." if slot.sa_only else ("Făcut automat, nu citit meci cu meci: " if kind == "claude" else "Dintre toate combinațiile, cea care valorează cel mai mult: ") + (
        "piețele de goluri cu marja cea mai mică față de prețul corect Pinnacle" + (f" și {n_sa} victorii din oferta SuperAvantaj." if n_sa else "."))
    notes = {"label": slot.label, "week": True, "paper": True, "risk_acknowledged": True, **({"claude": True} if kind == "claude" else {}),
             "superbonus": bonus, "payout_bonus": round(payout, 2),
             "leg_p": {f"{x['m'].match_id}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["m"].match_id, "s": x["selection"], "r": [x["why"]]} for x in legs],
             "reasons": [f"{len(legs)} meciuri din {days} {'zi' if days == 1 else 'zile'}, cel mult {slot.per_day} pe zi, "
                         f"toate la cote de la {_fo(GOALS[0])} în sus, ca să prindă SuperBonus.", how,
                         f"Șansa biletului: ~1 la {max(1, round(1 / p)):,}.".replace(",", ".") + (f" SuperBonus +{bonus:.0%} din profit." if bonus else "")]}
    with conn:
        tid = conn.execute(
            """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (kind, slot.variant, slot.by, slot.target, round(total, 2), round(p, 8), round(val - 1, 4), 1.0 if kind == "claude" else STAKE_U, "pending", created,
             json.dumps(notes, ensure_ascii=False), day.isoformat())).lastrowid
        for x in legs:
            conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                         (tid, None, x["m"].match_id, x["market"], x["selection"], x["odds"], "superbet"))
    return {"id": tid, "legs": len(legs), "days": days, "sa": n_sa, "value": round(val, 3), "odds": round(total, 2), "one_in": round(1 / p), "pays": round(payout, 2)}


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Completează biletele care lipsesc; dacă toate sunt în joc, nu face nimic."""
    now = now or datetime.now(timezone.utc)
    have = {s: active(conn, s.kind, s.variant) for s in SLOTS}
    # întâi câte unul din fiecare fel, apoi al doilea și al treilea, din meciurile rămase
    todo = [(s, k) for k in range(max(s.live for s in SLOTS)) for s in SLOTS if have[s] <= k < s.live]
    rep: Dict[str, Any] = {"tickets": 0, "active": sum(have.values())}
    if not todo:
        return rep
    cap = match_cap.load(conn, today)
    seen = match_cap.everywhere(conn, today)
    from betpredict.builder.r2_tickets import value

    matches = upcoming(conn, now)
    rep["matches"] = len(matches)
    created = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    for s, k in todo:  # al doilea și al treilea lasă un loc liber pe meci pentru biletele zilei
        legs = sa_legs(conn, now, free=True) if s.sa_only else market_legs(conn, cap.keep(matches, reserve=min(k, 1)), now, *GOALS) + sa_legs(conn, now)
        bigs = _live_matches(conn, big=True) if s.variant in BIG else []
        others = [] if s.sa_only else _live_matches(conn)
        days = sorted({x["m"].day for x in legs})
        pick: List[Dict[str, Any]] = []
        for i in range(max(1, len(days) - s.days + 1)):  # primele zile cu meciuri; dacă nu iese, următoarele la rând
            rows = [x for x in legs if x["m"].day in days[i:i + s.days]]
            pick = match_cap.pick_fresh(rows, seen, lambda x: x["m"].match_id,
                                        lambda part: assemble(part, s.legs, s.total, others, s.per_day, sa_only=s.sa_only, big=bigs), value)
            if pick:
                break
        if not pick and s.days < DAYS and not k:  # zile sărace: primul se întinde pe toată săptămâna
            pick = assemble(legs, s.legs, s.total, others, s.per_day, big=bigs)
        if not pick:
            rep.setdefault(s.variant, []).append({"skipped": f"din {len(legs)} selecții nu iese un bilet de {s.legs[0]}+ meciuri"})
            continue
        rep.setdefault(s.variant, []).append(_insert(conn, s, pick, today, created))
        seen.update(x["m"].match_id for x in pick)
        if not s.sa_only:
            cap.add(x["m"].match_id for x in pick)
        rep["tickets"] += 1
    return rep
