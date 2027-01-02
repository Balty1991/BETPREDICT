"""Biletele Claude — analiza lui Claude, scrisă de mână, meci cu meci.

Alegerile stau în ``betpredict/claude_picks.json`` (făcute citind dosarul din ``scripts/claude_dossier.py``: preț corect
Pinnacle, formă, clasament, absențe, întâlniri directe). Builderul doar le verifică și le inserează ca bilete
``kind='claude'`` (~10 / ~100 / ~500 / ~1.000); decontarea, istoricul și statistica folosesc mecanismele obișnuite.

Regulile de structură vin din reconstrucția 13.11–26.12.2026 (1.698 de meciuri, cote Superbet și Pinnacle la aceeași oră):
  Seria extinsă (e…, din 27.12.2026) alege la fiecare meci din toate piețele de goluri: vezi ``claude_markets``. Seria c…:
  * cotă pe selecție 1,60–2,45: la 1,70–2,40 șansa Pinnacle s-a confirmat (52,2% → 52,3%, 44,2% → 44,7%), peste 2,40 nu;
  * puține selecții: marja (~5%) se plătește la fiecare, deci ~7 selecții pentru cota 100, nu ~14;
  * fără selecții „prea bune” (raport ≥ 0,98 față de Pinnacle): au ieșit −9…−19%, sunt cote rămase în urmă dintr-un motiv.
Din 29.12.2026 (cerut de Alin) Claude alege selecțiile, iar ``combine`` le pune pe bilete în combinația care valorează cel mai mult la 1 leu:
cote de la 1,42 (prind SuperBonus), cel mult jumătate din oferta SuperAvantaj, fără piețe cu rambursare.
Nicio regulă nu face biletele profitabile pe termen lung: cresc doar șansa de a intra la aceeași cotă.
"""
from __future__ import annotations

import json
import math
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from betpredict.builder import match_cap
from betpredict.timeutil import canon_utc

KIND = "claude"
PICKS_PATH = Path(__file__).resolve().parent.parent / "claude_picks.json"
# c… = prima serie (doar 1X2 și total goluri); e… = seria extinsă: cea mai bună piață de goluri a fiecărui meci
TARGETS = (("e10", 10), ("e100", 100), ("e500", 500), ("e1000", 1000), ("c10", 10), ("c100", 100), ("c500", 500), ("c1000", 1000))
SINCE = "2026-12-27"
MIN_ODDS = 1.42       # sub 1,40 selecția nu prinde SuperBonus; 0,02 rezervă pentru o mică scădere
# varianta: (câte selecții, cota totală, primele câte zile). Domeniile sunt largi: câte selecții se pun decide valoarea biletului
SHAPES = {"e10": ((3, 6), (8.5, 13.0), 2), "e100": ((6, 11), (85.0, 140.0), 5), "e500": ((8, 14), (420.0, 700.0), 5), "e1000": ((9, 16), (850.0, 1400.0), 5)}
MIN_VALUE = 0.85      # sub atât, socotit prudent, biletul nu se face
OFFER_MAX_H = 6       # oferta Superbet a meciului trebuie recitită în ultimele 6 ore: la analiză, la scriere și la publicare
MAX_DRIFT = 0.12      # cota Superbet scăzută cu peste 12% față de analiză: biletul nu mai e cel analizat, nu se publică


def devig(prices: Sequence[float]) -> List[float]:
    """Șansele corecte dintr-o piață completă (metoda puterii: scoate mai multă marjă din cotele mari)."""
    lo, hi = 0.5, 2.0
    for _ in range(50):
        k = (lo + hi) / 2
        if sum((1 / x) ** k for x in prices) > 1:
            lo = k
        else:
            hi = k
    return [(1 / x) ** hi for x in prices]


def fair_board(conn: sqlite3.Connection, match_id: int, now: datetime, max_age_h: float = 8) -> List[Dict[str, Any]]:
    """Selecțiile cu cotă Superbet și șansă corectă din Pinnacle (1X2, șansă dublă, total goluri), la ultima citire."""
    last: Dict[tuple, tuple] = {}
    for src, mk, ln, oc, dec, at in conn.execute(
            """SELECT source, market, line, UPPER(outcome), decimal, observed_at FROM odds_snapshot
               WHERE match_id=? AND source IN ('superbet','bsd:pinnacle') AND period='FT' AND observed_at>=? AND observed_at<=?""",
            (match_id, canon_utc((now - timedelta(hours=max_age_h)).isoformat()), canon_utc(now.isoformat()))):
        k = (src, mk, float(ln or 0), oc)
        if dec and dec > 1 and (k not in last or at > last[k][0]):
            last[k] = (at, float(dec))
    pin = {k[1:]: v[1] for k, v in last.items() if k[0] == "bsd:pinnacle"}
    fair: Dict[tuple, float] = {}
    x = [pin.get(("1x2", 0.0, o)) for o in ("HOME", "DRAW", "AWAY")]
    if all(x):
        h, d, a = devig(x)
        fair.update({("1x2", 0.0, "HOME"): h, ("1x2", 0.0, "DRAW"): d, ("1x2", 0.0, "AWAY"): a,
                     ("double_chance", 0.0, "1X"): h + d, ("double_chance", 0.0, "12"): h + a, ("double_chance", 0.0, "X2"): d + a})
    for (mk, ln, oc), o in pin.items():
        u = pin.get((mk, ln, "UNDER"))
        if mk == "over_under" and oc == "OVER" and u and ln % 1 == 0.5:
            fair[(mk, ln, "OVER")], fair[(mk, ln, "UNDER")] = devig([o, u])
    out = []
    for (mk, ln, oc), p in sorted(fair.items()):
        sb = last.get(("superbet", mk, ln, oc))
        if sb:
            out.append({"market": mk, "line": ln, "selection": oc, "odds": sb[1], "p": round(p, 4), "q": round(p * sb[1], 4)})
    return out


def cautious_q(q: float, odds: float, sa: bool) -> float:
    """Cât socotim că se întoarce din 1 leu pe selecție: la jumătatea drumului între prețul corect de acum și media măsurată la cota ei.
    Selecțiile alese pentru că arată cel mai bine arată, de obicei, mai bine decât sunt."""
    from betpredict.builder.r2_tickets import _back

    return (min(1.0, q) + (1.0 if sa else _back(odds))) / 2


def combine(legs: Sequence[Dict[str, Any]], left: Optional[Dict[int, int]] = None, seen: Optional[Dict[int, int]] = None) -> Dict[str, List[Dict[str, Any]]]:
    """Biletele zilei din selecțiile alese de Claude (pot fi mai multe la un meci): ``m``, ``selection``, ``odds``, ``p``, ``q``, ``extra``, ``sa``.
    Meciurile de pe ~10 nu se repetă; celelalte stau pe cel mult două bilete (``left`` = câte
    locuri mai are meciul la limita pe meci). Unde nu iese o combinație, biletul lipsește.
    ``seen`` = pe câte bilete în joc e fiecare meci: întâi cele noi, dacă biletul rămâne aproape la fel de bun (match_cap.pick_fresh)."""
    from collections import Counter

    from betpredict.builder.r2_tickets import value
    from betpredict.builder.week_tickets import assemble

    pool = [{**x, "q": cautious_q(x["q"], x["odds"], x["sa"])} for x in legs if x["odds"] >= MIN_ODDS]
    days = sorted({x["m"].day for x in pool})
    out, uses, sets = {}, Counter(), []
    room = lambda i: min(2, (left or {}).get(i, 2))  # noqa: E731
    for v, (n, total, first) in SHAPES.items():
        rows = [x for x in pool if x["m"].day in days[:first] and uses[x["m"].match_id] < room(x["m"].match_id)]
        got = match_cap.pick_fresh(rows, Counter(seen or {}) + uses, lambda x: x["m"].match_id,
                                   lambda part: assemble(part, n, total, sets, per_day=99, every_day=False), value)
        if not got:
            continue
        out[v] = got
        ids = {x["m"].match_id for x in got}
        uses.update({i: 2 if v == "e10" else 1 for i in ids})
        sets.append(ids)
    return out


def _load_picks() -> Dict[str, Any]:
    try:
        return json.loads(PICKS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def offer_age_h(conn: sqlite3.Connection, match_id: int, now: datetime) -> Optional[float]:
    """De câte ore e ultima citire a ofertei Superbet la meci (None = nicio citire).

    Contează oferta întreagă (``sb_offer``), de unde vin prețurile piețelor „SB:”; cota simplă 1X2 se citește separat și mai des
    (pe 29.12.2026 făcea să pară proaspete piețe de goluri vechi de 12 ore)."""
    at = conn.execute("SELECT MAX(observed_at) FROM sb_offer WHERE match_id=?", (match_id,)).fetchone()[0] or conn.execute(
        "SELECT MAX(observed_at) FROM odds_snapshot WHERE match_id=? AND source='superbet'", (match_id,)).fetchone()[0]
    return (now - datetime.fromisoformat(canon_utc(at).replace("Z", "+00:00"))).total_seconds() / 3600 if at else None


def _price_now(conn: sqlite3.Connection, leg: Dict[str, Any]) -> Optional[float]:
    if leg["market"] == "sb":  # orice piață de goluri, cu cheia generală „SB:piață|ieșire”
        from betpredict.builder.claude_markets import current_offer
        from betpredict.builder.market_settle import split_key

        return current_offer(conn, leg["match_id"]).get(split_key(leg["selection"]))
    r = conn.execute("""SELECT decimal FROM odds_snapshot WHERE match_id=? AND source='superbet' AND period='FT' AND market=? AND line=?
                        AND UPPER(outcome)=? ORDER BY observed_at DESC LIMIT 1""",
                     (leg["match_id"], leg["market"], float(leg.get("line") or 0), leg["selection"])).fetchone()
    return float(r[0]) if r and r[0] else None


def _insert(conn: sqlite3.Connection, t: Dict[str, Any], target: float, legs: List[Dict[str, Any]], day: str, created: str) -> None:
    from betpredict.builder.calea100 import bonus_on

    total = math.prod(x["odds"] for x in legs)
    p = math.prod(x["p"] + x.get("refund", 0) for x in legs)  # rambursat = selecția nu pierde biletul
    back = math.prod((x["p"] * x["odds"] + x.get("refund", 0)) for x in legs)
    bonus = bonus_on([x["odds"] for x in legs], [str(x["market"]).startswith("boost") for x in legs])
    payout = total + (total - 1) * bonus
    clean = math.prod(1 - x.get("sa", 0) / x["p"] for x in legs)  # un bilet salvat de SuperAvantaj nu mai primește SuperBonus
    notes = {"claude": True, "superbonus": bonus, "payout_bonus": round(payout, 2),
             "leg_p": {f"{x['match_id']}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["match_id"], "s": x["selection"], "r": [x["reason"]]} for x in legs if x.get("reason")],
             "reasons": [r for r in (t.get("why"), f"Șansa biletului după prețul corect Pinnacle: ~1 la {max(1, round(1 / p))}.") if r]}
    with conn:
        tid = conn.execute(
            """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (KIND, t["variant"], "claude", target, round(total, 2), round(p, 8), round(back * (1 + clean * (payout / total - 1)) - 1, 4), 1.0, "pending", created,
             json.dumps(notes, ensure_ascii=False), day)).lastrowid
        for x in legs:
            conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                         (tid, None, x["match_id"], f"{x['market']}|{float(x.get('line') or 0):g}", x["selection"], x["odds"], "superbet"))


def _best(conn: sqlite3.Connection, leg: Dict[str, Any]) -> Dict[str, Any]:
    """Același pariu, la numele cel mai bine plătit de Superbet; o eroare aici lasă selecția cum e."""
    from betpredict.builder.same_bet import upgrade

    try:
        mk, sel, odds = upgrade(conn, leg["match_id"], leg["market"], leg["selection"], leg["odds"])
    except (sqlite3.Error, ValueError, KeyError):
        return leg
    return leg if odds == leg["odds"] else {**leg, "market": mk, "line": 0, "selection": sel, "odds": odds}


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Inserează biletele zilei (o singură dată pe zi și variantă). Un bilet cu un meci lipsă, nepotrivit, început sau cu cota
    căzută se sare întreg, cu motivul în raport: mai bine lipsește decât să apară altceva decât am analizat."""
    now = now or datetime.now(timezone.utc)
    targets = dict(TARGETS)
    made, skipped = 0, []
    cap = match_cap.load(conn)
    for t in ((_load_picks().get("days") or {}).get(today.isoformat()) or {}).get("tickets") or []:
        v = t.get("variant")
        if v not in targets or not t.get("legs"):
            continue
        if conn.execute("SELECT 1 FROM ticket WHERE kind=? AND variant=? AND day=?", (KIND, v, today.isoformat())).fetchone():
            continue
        legs, bad = [], None
        for leg in t["legs"]:
            m = conn.execute("SELECT home_name, away_name, kickoff_utc FROM match WHERE id=?", (leg["match_id"],)).fetchone()
            price, age = _price_now(conn, leg), offer_age_h(conn, leg["match_id"], now)
            name = f"{leg.get('home')} - {leg.get('away')}"
            if not m or (m[0], m[1]) != (leg.get("home"), leg.get("away")):
                bad = f"{name}: meciul nu se potrivește cu baza"
            elif canon_utc(m[2]) <= canon_utc(now.isoformat()):
                bad = f"{name}: a început"
            elif age is None or age > OFFER_MAX_H:  # se încearcă din nou la rularea următoare, după ce oferta e recitită
                bad = f"{name}: oferta Superbet e veche ({'necitită' if age is None else f'{age:.0f} h'})"
            elif not cap.free(leg["match_id"]):
                bad = f"{name}: meciul e deja pe {match_cap.MATCH_CAP} bilete în joc"
            elif not price or price < float(leg["odds"]) * (1 - MAX_DRIFT):
                bad = f"{name}: cota {leg['odds']} → {price}"
            if bad:
                break
            legs.append(_best(conn, {**leg, "odds": price, "p": float(leg["p"])}))
        if bad:
            skipped.append(f"{v}: {bad}")
            continue
        _insert(conn, t, targets[v], legs, today.isoformat(), now.isoformat(timespec="seconds").replace("+00:00", "Z"))
        cap.add(x["match_id"] for x in legs)
        made += 1
    return {"tickets": made, **({"skipped": skipped} if skipped else {})}


def claude_doc(conn: sqlite3.Connection, today: date) -> Dict[str, Any]:
    """api/claude.json: aceeași formă ca api/muse.json, cu Robotul numărat din aceeași zi de start."""
    from betpredict.builder.muse_tickets import _agg
    from betpredict.publish.outputs import ticket_json

    def tj(where: str, *args) -> List[Dict[str, Any]]:
        rows = conn.execute(f"SELECT * FROM ticket WHERE kind=? AND {where}", (KIND, *args)).fetchall()
        return [ticket_json(conn, t) for t in rows]

    tiers = [{"variant": v, "target": t, "expected": conn.execute(
        "SELECT ROUND(COALESCE(SUM(p_ticket),0),2) FROM ticket WHERE kind=? AND variant=? AND status IN ('won','lost')", (KIND, v)).fetchone()[0],
        **_agg(conn, v, KIND)} for v, t in (*TARGETS, ("week", 300))]
    robot = [{"variant": f"s{t}", "target": t, **_agg(conn, f"s{t}", "acca_super", SINCE)} for t in (10, 100, 500, 1000)]
    day = (_load_picks().get("days") or {}).get(today.isoformat()) or {}
    return {"schema": "betpredict.claude.v1", "date": today.isoformat(), "since": SINCE, "note": day.get("note"),
            "today": tj("(day=? OR status='pending') ORDER BY day DESC, variant LIKE 'c%', target_odds, id", today.isoformat()),
            "history": tj("status IN ('won','lost','void','partial') ORDER BY day DESC, id DESC LIMIT 400"),
            "stats": {"tiers": tiers, "total": _agg(conn, None, KIND)}, "robot": robot}
