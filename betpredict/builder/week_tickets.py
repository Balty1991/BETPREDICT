"""Biletele pe mai multe zile (28.12.2026, cererea lui Alin): cele mai bune meciuri din fiecare zi, miză mică. Mereu în joc: trei
la Robot (``acca_week``) și unul la Claude (``claude``/``week``). Când unul se pierde sau se termină, următoarea rulare face altul.

O singură selecție pe meci: piața de goluri Superbet cu marja cea mai mică față de prețul corect Pinnacle (``claude_markets``).
Fără cupe naționale, internaționale și meciuri de noapte; fără prețuri „prea bune” (peste QMAX), care sunt de obicei vechi.

De ce doar prețul (verificat 28.12.2026):
  * modelul Robotului (Dixon-Coles + Elo + LightGBM) nu adaugă nimic peste Pinnacle pe 2.072 de meciuri (pondere 0,07 ± 0,07), iar
    Elo nu adaugă nimic peste cota medie pe 9.119 meciuri de test din ultimele două sezoane; de aceea nu mai are întâietate pe bilet;
  * „Pinnacle și media caselor de acord, cota nu crește” a arătat +2,7% la cote 1,50–1,75, dar nu s-a ținut la cotele vecine:
    noroc, deci nu se folosește.
De ce toate selecțiile de la 1,36: SuperBonusul (din 3 selecții ≥1,35; +25% din profit la 10, apoi +5% pe selecție, cel mult 100%)
e singurul lucru care acoperă marja. La cea mai bună selecție pe meci (13.11–26.12, 1.630 de meciuri) din 1 leu se întorc
0,96–0,98; 0,98 la puterea 12 × 1,35 ≈ 1,06, dar la 0,96 iese 0,83, deci nu e un câștig dovedit.
  * 12 selecții la 1,36–1,46 → cotă ~65–75, 1 din ~65–77, cu bonus plătește ~80–100 (înainte: 20 la 1,15–1,30, 1 din ~70, plătea ~55);
  * 16 selecții la 1,36–1,50 → cotă ~265–400, 1 din ~320–400, cu bonus plătește de ~1,55 ori mai mult.
  * 25 de selecții la 1,36–1,50 („big win”, cerut de Alin) → cotă ~5.000, 1 din ~10.000; bonusul e la maxim, +100%.
Pornim de la 1,36, nu de la 1,35: dacă scade cota puțin până se pune biletul, selecția rămâne la bonus.
"""
from __future__ import annotations

import json
import math
import sqlite3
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
# (kind, variantă, creat de, cote pe selecție, câte selecții, minimum, țintă, etichetă, câte pe zi, primele câte zile cu meciuri)
SLOTS: Tuple[Tuple[str, str, str, Tuple[float, float], int, int, float, str, int, int], ...] = (
    (KIND, "w1", "robot", (1.36, 1.46), 12, 10, 70.0, "3 zile · cotă mică", 4, 3),
    (KIND, "w2", "robot", (1.36, 1.50), 16, 13, 300.0, "7 zile · SuperBonus", PER_DAY, DAYS),
    ("claude", CLAUDE_VARIANT, "claude", (1.36, 1.50), 16, 13, 300.0, "7 zile", PER_DAY, DAYS),
    (KIND, "w3", "robot", (1.36, 1.50), 25, 20, 5000.0, "7 zile · big win", PER_DAY, DAYS),  # ultimul: celelalte aleg primele meciurile
)


def active(conn: sqlite3.Connection, kind: str, variant: str) -> bool:
    """Mai e un bilet de felul ăsta în joc, fără nicio selecție pierdută?"""
    return conn.execute("""SELECT 1 FROM ticket t WHERE t.kind=? AND t.variant=? AND t.status='pending'
                           AND NOT EXISTS (SELECT 1 FROM ticket_leg l WHERE l.ticket_id=t.id AND l.result='lost') LIMIT 1""",
                        (kind, variant)).fetchone() is not None


def _live_matches(conn: sqlite3.Connection) -> List[Set[int]]:
    per: Dict[int, Set[int]] = {}
    for tid, mid in conn.execute("""SELECT t.id, l.match_id FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
                                    WHERE t.status='pending' AND (t.kind=? OR (t.kind='claude' AND t.variant=?))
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
            out.append({"m": m, "market": "sb|0", "selection": b["key"], "odds": b["odds"], "p": b["p"], "q": b["q"],
                        "why": f"Șansă {_pct(b['p'])}; cota corectă după Pinnacle ar fi {_fo(1 / b['p'])}, Superbet dă {_fo(b['odds'])}. "
                               "Cea mai bine plătită piață de goluri a meciului la cote de felul ăsta."})
    return out


def assemble(legs: Sequence[Dict[str, Any]], n: int, others: Sequence[Set[int]] = (), per_day: int = PER_DAY) -> List[Dict[str, Any]]:
    """Cele mai bune din fiecare zi, pe rând: întâi numărul 1 al fiecărei zile, apoi numărul 2… cel mult ``per_day`` pe zi."""
    seen, days = set(), {}
    for x in sorted(legs, key=lambda x: (-x["q"], x["m"].match_id)):
        if x["m"].match_id not in seen:
            seen.add(x["m"].match_id)
            days.setdefault(x["m"].day, []).append(x)
    out: List[Dict[str, Any]] = []
    leagues: Dict[Any, int] = {}
    count: Dict[str, int] = {}
    ids: Set[int] = set()
    for allow in (0, MAX_SHARED):  # întâi doar meciuri care nu sunt pe celelalte bilete; comune numai dacă nu ajung
        for r in range(per_day):
            for d in sorted(days):
                if len(out) >= n or count.get(d, 0) > r:
                    continue
                for x in days[d]:
                    mid, lg = x["m"].match_id, x["m"].league_id or f"m{x['m'].match_id}"
                    if mid in ids or leagues.get(lg, 0) >= LEAGUE_CAP or any(mid in o and len(o & ids) >= allow for o in others):
                        continue
                    out.append(x)
                    ids.add(mid)
                    leagues[lg] = leagues.get(lg, 0) + 1
                    count[d] = count.get(d, 0) + 1
                    break
    return sorted(out, key=lambda x: (x["m"].kickoff_utc, x["m"].match_id))


def _insert(conn: sqlite3.Connection, slot: Tuple, legs: Sequence[Dict[str, Any]], day: date, created: str) -> Dict[str, Any]:
    from betpredict.builder.calea100 import superbonus

    kind, variant, by, (lo, hi), _n, _min, target, label, per_day, _days = slot
    total, p = math.prod(x["odds"] for x in legs), math.prod(x["p"] for x in legs)
    bonus = superbonus(sum(1 for x in legs if x["odds"] >= 1.35))
    payout = total + (total - 1) * bonus
    days = len({x["m"].day for x in legs})
    how = ("Făcut automat după metoda Claude (piața cu marja cea mai mică față de Pinnacle), nu citit meci cu meci." if kind == "claude"
           else "La fiecare meci, piața de goluri Superbet cu marja cea mai mică față de prețul corect Pinnacle.")
    notes = {"label": label, "week": True, "paper": True, "risk_acknowledged": True, **({"claude": True} if kind == "claude" else {}),
             "superbonus": bonus, "payout_bonus": round(payout, 2),
             "leg_p": {f"{x['m'].match_id}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["m"].match_id, "s": x["selection"], "r": [x["why"]]} for x in legs],
             "reasons": [f"{len(legs)} meciuri din {days} {'zi' if days == 1 else 'zile'}, cele mai bune din fiecare zi (cel mult {per_day}), "
                         f"cote {_fo(lo)}–{_fo(hi)}.", how,
                         f"Șansa biletului: ~1 la {max(1, round(1 / p)):,}.".replace(",", ".") + (f" SuperBonus +{bonus:.0%} din profit." if bonus else "")]}
    with conn:
        tid = conn.execute(
            """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (kind, variant, by, target, round(total, 2), round(p, 8), round(p * payout - 1, 4), 1.0 if kind == "claude" else STAKE_U, "pending", created,
             json.dumps(notes, ensure_ascii=False), day.isoformat())).lastrowid
        for x in legs:
            conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                         (tid, None, x["m"].match_id, x["market"], x["selection"], x["odds"], "superbet"))
    return {"id": tid, "legs": len(legs), "days": days, "odds": round(total, 2), "one_in": round(1 / p), "pays": round(payout, 2)}


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Completează biletele care lipsesc; dacă toate sunt în joc, nu face nimic."""
    now = now or datetime.now(timezone.utc)
    todo = [s for s in SLOTS if not active(conn, s[0], s[1])]
    rep: Dict[str, Any] = {"tickets": 0, "active": len(SLOTS) - len(todo)}
    if not todo:
        return rep
    cap = match_cap.load(conn, today)
    matches = upcoming(conn, now)
    rep["matches"] = len(matches)
    created = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    for s in todo:
        legs, others = market_legs(conn, cap.keep(matches), now, *s[3]), _live_matches(conn)
        near = set(sorted({x["m"].day for x in legs})[:s[9]])
        pick = assemble([x for x in legs if x["m"].day in near], s[4], others, s[8])
        if len(pick) < s[4] and s[9] < DAYS:  # zile sărace: se întinde pe toată săptămâna
            pick = assemble(legs, s[4], others, s[8])
        if len(pick) < s[5]:
            rep[s[1]] = {"skipped": f"doar {len(pick)} meciuri potrivite din {s[5]}"}
            continue
        rep[s[1]] = _insert(conn, s, pick, today, created)
        cap.add(x["m"].match_id for x in pick)
        rep["tickets"] += 1
    return rep
