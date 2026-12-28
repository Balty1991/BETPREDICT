"""Biletele „7 zile” (28.12.2026, cererea lui Alin): ~16–20 de meciuri întinse pe toate zilele din ofertă, cele mai bune
din fiecare zi (cel mult 6 pe zi), miză mică. Mereu în joc: două la Robot (``acca_week``) și unul la Claude
(``claude``/``week``). Când unul se pierde sau se termină, următoarea rulare face altul în locul lui.

O singură selecție pe meci, cea mai bună din intervalul de cote al biletului:
  * la biletele Robotului întâi piețele lui recomandate, apoi orice piață de goluri Superbet cu marja cea mai mică față de
    prețul corect Pinnacle (``claude_markets``); la Claude doar a doua metodă;
  * fără cupe naționale, internaționale și meciuri de noapte; fără prețuri „prea bune” (peste QMAX), care sunt de obicei vechi.

De ce aceste cote (simulare zi de zi, 13.11–26.12.2026, bilete pe 7 zile, cel mult 6 pe zi):
  * 20 de selecții la 1,15–1,30 → cotă ~55, 1 din ~70 (la 1,18–1,35: ~104, 1 din ~130); selecții intrate 81%, cât s-a promis;
  * 16 selecții la 1,35–1,50 → cotă ~265, 1 din ~320 (cu 20 de selecții: ~1.000, 1 din ~1.200); intrate 67% față de 70% promis;
  * SuperBonusul cere cote de la 1,35: la 16 selecții +55% din profit, de aceea al doilea bilet stă acolo.
  Pe cele 74 de bilete simulate din fiecare fel n-a ieșit niciunul (așteptate: 1 și 0,2). Un bilet ține în medie ~2 zile.
Nicio variantă nu e pe plus dovedit; scopul e o șansă reală la miză mică, urmărită separat.
"""
from __future__ import annotations

import json
import math
import sqlite3
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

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
# (kind, variantă, creat de, cote pe selecție, câte selecții, minimum, țintă, etichetă, cu piețele Robotului)
SLOTS: Tuple[Tuple[str, str, str, Tuple[float, float], int, int, float, str, bool], ...] = (
    (KIND, "w1", "robot", (1.15, 1.30), 20, 15, 50.0, "7 zile · cotă mică", True),
    (KIND, "w2", "robot", (1.35, 1.50), 16, 13, 300.0, "7 zile · SuperBonus", True),
    ("claude", CLAUDE_VARIANT, "claude", (1.35, 1.50), 16, 13, 300.0, "7 zile", False),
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
            out.append({"m": m, "market": "sb|0", "selection": b["key"], "odds": b["odds"], "p": b["p"], "q": b["q"], "robot": False,
                        "why": f"Șansă {_pct(b['p'])}; cota corectă după Pinnacle ar fi {_fo(1 / b['p'])}, Superbet dă {_fo(b['odds'])}. "
                               "Cea mai bine plătită piață de goluri a meciului la cote de felul ăsta."})
    return out


def robot_legs(conn: sqlite3.Connection, pool: Sequence, matches: Sequence[SimpleNamespace], now: datetime, lo: float, hi: float) -> List[Dict[str, Any]]:
    """La fiecare meci, cea mai bună selecție din piețele recomandate ale Robotului. La victoria unei echipe șansa e cea a prețului
    corect Pinnacle, când există (aceeași riglă ca restul biletului); altfel cea estimată de Robot."""
    from betpredict.builder import super_tickets as S
    from betpredict.builder.claude_markets import price_pick

    since, until = canon_utc((now - timedelta(hours=PIN_MAX_H)).isoformat()), canon_utc(now.isoformat())

    by = {m.match_id: m for m in matches}
    best: Dict[int, Any] = {}
    for c in pool:
        if c.match_id in by and lo <= c.odds <= hi and S.leg_ok(c) and S.robot_ok(c) \
                and (c.match_id not in best or S._rank(c) < S._rank(best[c.match_id])):
            best[c.match_id] = c
    out = []
    for mid, c in best.items():
        p, why = S.shown_p(c.p_honest), " ".join(S.leg_reasons(c)[:1])
        f = price_pick(conn, mid, f"SB:Final|{'1' if c.selection == 'HOME' else '2'}", since, until) if c.market == "1x2" and c.selection != "DRAW" else None
        if f:
            if f["q"] < QMIN:
                continue
            p = f["p"]
            why = f"Șansă {_pct(p)}; cota corectă după Pinnacle ar fi {_fo(1 / p)}, Superbet dă {_fo(c.odds)}. Piață recomandată de Robot."
        out.append({"m": by[mid], "market": "bb" if c.market == "bb" else f"{c.market}|{(c.line or 0):g}", "selection": c.selection, "odds": c.odds,
                    "p": p, "q": p * c.odds, "robot": True, "why": why})
    return out


def assemble(legs: Sequence[Dict[str, Any]], n: int, others: Sequence[Set[int]] = (), per_day: int = PER_DAY) -> List[Dict[str, Any]]:
    """Cele mai bune din fiecare zi, pe rând: întâi numărul 1 al fiecărei zile, apoi numărul 2… cel mult ``per_day`` pe zi."""
    seen, days = set(), {}
    for x in sorted(legs, key=lambda x: (not x["robot"], -x["q"], x["m"].match_id)):
        if x["m"].match_id not in seen:  # piața Robotului are întâietate pe meciul ei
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

    kind, variant, by, (lo, hi), _n, _min, target, label, _robot = slot
    total, p = math.prod(x["odds"] for x in legs), math.prod(x["p"] for x in legs)
    bonus = superbonus(sum(1 for x in legs if x["odds"] >= 1.35))
    payout = total + (total - 1) * bonus
    days = len({x["m"].day for x in legs})
    how = ("Făcut automat după metoda Claude (piața cu marja cea mai mică față de Pinnacle), nu citit meci cu meci." if kind == "claude"
           else f"{sum(x['robot'] for x in legs)} selecții din piețele recomandate ale Robotului, restul din piața cu marja cea mai mică față de Pinnacle.")
    notes = {"label": label, "week": True, "paper": True, "risk_acknowledged": True, **({"claude": True} if kind == "claude" else {}),
             "superbonus": bonus, "payout_bonus": round(payout, 2),
             "leg_p": {f"{x['m'].match_id}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["m"].match_id, "s": x["selection"], "r": [x["why"]]} for x in legs],
             "reasons": [f"{len(legs)} meciuri din {days} {'zi' if days == 1 else 'zile'}, cele mai bune din fiecare zi (cel mult {PER_DAY}), "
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


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None, pool: Optional[Sequence] = None) -> Dict[str, Any]:
    """Completează biletele care lipsesc; dacă toate sunt în joc, nu face nimic."""
    now = now or datetime.now(timezone.utc)
    todo = [s for s in SLOTS if not active(conn, s[0], s[1])]
    rep: Dict[str, Any] = {"tickets": 0, "active": len(SLOTS) - len(todo)}
    if not todo:
        return rep
    matches = upcoming(conn, now)
    rep["matches"] = len(matches)
    if pool is None and any(s[8] for s in todo) and len(matches) >= min(s[5] for s in todo):
        from betpredict.builder.super_tickets import load_recommended

        try:
            pool = load_recommended(conn, now)
        except Exception as exc:  # noqa: BLE001 — fără piețele Robotului rămân cele față de Pinnacle
            rep["pool_error"] = f"{type(exc).__name__}: {exc}"
    created = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    for s in todo:
        lo, hi = s[3]
        legs = market_legs(conn, matches, now, lo, hi) + (robot_legs(conn, pool or (), matches, now, lo, hi) if s[8] else [])
        pick = assemble(legs, s[4], _live_matches(conn))
        if len(pick) < s[5]:
            rep[s[1]] = {"skipped": f"doar {len(pick)} meciuri potrivite din {s[5]}"}
            continue
        rep[s[1]] = _insert(conn, s, pick, today, created)
        rep["tickets"] += 1
    return rep
