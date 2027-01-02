"""„Robot 2”, în probă din 28.12.2026 (cerut de Alin): aceleași predicții ca Robotul, alt fel de a le pune pe bilet.

Robotul alege selecțiile după șansă; SuperBonusul și numărul de selecții ies cum ies. Robot 2 încearcă toate combinațiile dintre cele mai
bune ~18 selecții și o ia pe cea care valorează cel mai mult la 1 leu:
  * doar cote de la 1,42 (prind SuperBonus și după o mică scădere) la 2,40 (până unde am măsurat);
  * valoarea unei selecții = cota Superbet × șansa corectă Pinnacle. Combinația cu cornere nu are preț Pinnacle: se socotește la 0,95, cât
    au întors selecțiile la cotele ei;
  * victoriile din oferta SuperAvantaj la preț bun, cel mult jumătate din bilet: altfel ar ieși chiar biletul din rubrica SuperAvantaj.

Un meci poate sta și pe un bilet SuperAvantaj, și pe unul de aici: în prima rulare, cu meciurile separate, SuperAvantaj le luase pe toate cele
bune, iar biletul de ~50 valora doar 0,74. Biletele lui nu ocupă locuri la limita pe meci și nu o respectă: Robotul rămâne exact cum era, ca să-i putem compara (``compare_doc``)."""
from __future__ import annotations

import json
import math
import sqlite3
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

import numpy as np

from betpredict.builder import match_cap, sa_tickets as SA
from betpredict.builder.calea100 import bonus_on
from betpredict.builder.sa_tickets import Tier
from betpredict.timeutil import canon_utc, ro_date_of

KIND = "acca_r2"
SINCE = "2026-12-28"
COMPARE_SINCE = "2027-01-03"  # de atunci Robotul alege altfel (best_price): comparația începe din nou
ODDS = (1.42, 2.40)
QMIN, QMAX = 0.92, 1.00
Q_CORNERS = 0.95
TOP_ROBOT, TOP_SA = 10, 8
DAILY = 2                    # bilete de ~10 pe zi
MIN_VALUE = {"r2_10": 0.90, "r2_50": 0.85, "r2_100": 0.80}  # sub atât nu se face: proba e despre bilete bune, nu despre resturi
STAKE_U = 0.02
TIERS = (Tier("r2_10", 10.0, (8.5, 13.0), (3, 7), (0, 1), 18, 2, True),
         Tier("r2_50", 50.0, (45.0, 70.0), (5, 10), (2, 3), 18, 3, False),
         Tier("r2_100", 100.0, (90.0, 140.0), (6, 12), (3, 5), 18, 3, False))


def pool(conn: sqlite3.Connection, now: datetime, robot: Optional[Sequence] = None) -> List[Dict[str, Any]]:
    """Selecțiile Robotului cu valoarea lor la prețul corect, plus victoriile SuperAvantaj; cel mult una de fiecare fel pe meci."""
    from betpredict.builder import claude_markets as CM, super_tickets as S, week_tickets as W
    from betpredict.builder.same_bet import upgrade
    from betpredict.publish.close_value import fair

    if robot is None:
        robot = S.load_recommended(conn, now)
    since, until = canon_utc((now - timedelta(hours=W.PIN_MAX_H)).isoformat()), canon_utc(now.isoformat())
    dist: Dict[int, Any] = {}
    best: Dict[int, Dict[str, Any]] = {}
    for c in robot:
        if not (S.robot_ok(c) and S.leg_ok(c) and S.day_hours_ok(c)) or S.is_intl(c) or S.is_cup(c) or (c.extra or {}).get("sa"):
            continue
        if not ODDS[0] <= c.odds <= ODDS[1]:
            continue
        if S.is_corner_combo(c):
            p, back = Q_CORNERS / c.odds, 0.0
        else:
            if c.match_id not in dist:
                dist[c.match_id] = CM.pinnacle_dist(conn, c.match_id, since, until)
            p, back = fair(conn, dist[c.match_id], (c.match_id, c.market, f"{float(c.line or 0):g}", c.selection))
        if p is None:
            continue
        market, sel, odds = ("bb" if c.market == "bb" else f"{c.market}|{(c.line or 0):g}"), c.selection, c.odds
        if c.market in ("1x2", "over_under"):  # același pariu, la numele mai bine plătit
            try:
                mk, s, o = upgrade(conn, c.match_id, c.market, c.selection, c.odds)
                if o > odds and o <= ODDS[1]:
                    market, sel, odds = f"{mk}|0", s, o
            except (sqlite3.Error, ValueError, KeyError):
                pass
        q = p * odds + back
        x = {"mid": c.match_id, "ko": c.kickoff_utc, "day": str(ro_date_of(c.kickoff_utc)), "league": c.league_id or f"m{c.match_id}", "market": market,
             "selection": sel, "odds": odds, "p": p + back, "extra": 0.0, "q": min(QMAX, q), "sa": False, "corners": S.is_corner_combo(c)}
        if QMIN <= q and (c.match_id not in best or x["q"] > best[c.match_id]["q"]):
            best[c.match_id] = x
    out = list(best.values())
    for x in SA.pool(conn, now):
        m = x["m"]
        out.append({"mid": m.match_id, "ko": m.kickoff_utc, "day": m.day, "league": m.league_id or f"m{m.match_id}", "market": "1x2|0",
                    "selection": x["selection"], "odds": x["odds"], "p": x["p"], "extra": x["extra"], "q": min(QMAX, x["q"]), "sa": True, "corners": False})
    return out


def value(legs: Sequence[Dict[str, Any]]) -> float:
    """Cât valorează 1 leu pe bilet; un bilet salvat de SuperAvantaj se plătește fără SuperBonus."""
    total = math.prod(x["odds"] for x in legs)
    clean = math.prod(1 - x["extra"] / x["p"] for x in legs)
    return math.prod(x["q"] for x in legs) * (1 + bonus_on([x["odds"] for x in legs]) * (total - 1) / total * clean)


def choose(cands: Sequence[Dict[str, Any]], tier: Tier) -> Optional[List[Dict[str, Any]]]:
    """Combinația cu cota în jurul țintei și valoarea cea mai mare: un meci o dată, cel mult jumătate SuperAvantaj."""
    rank = lambda x: (-math.log(x["q"]) / math.log(x["odds"]), x["mid"])  # noqa: E731 — cât se pierde pentru cota adusă
    top = sorted((x for x in cands if not x["sa"]), key=rank)[:TOP_ROBOT] + sorted((x for x in cands if x["sa"]), key=rank)[:TOP_SA]
    if len(top) < tier.legs[0]:
        return None
    bits = ((np.arange(1 << len(top))[:, None] >> np.arange(len(top))) & 1).astype(np.float32)
    n, sa = bits.sum(1), bits @ np.array([x["sa"] for x in top], np.float32)
    total = np.exp(bits @ np.array([math.log(x["odds"]) for x in top], np.float32))
    ok = np.flatnonzero((n >= tier.legs[0]) & (n <= tier.legs[1]) & (2 * sa <= n + 1) & (total >= tier.total[0]) & (total <= tier.total[1]))
    if not len(ok):
        return None
    grid = np.array([bonus_on([1.5] * k) for k in range(len(top) + 1)])  # toate selecțiile prind bonusul: contează doar câte sunt
    clean = np.exp(bits[ok] @ np.array([math.log(1 - x["extra"] / x["p"]) for x in top], np.float32))
    v = np.exp(bits[ok] @ np.array([math.log(x["q"]) for x in top], np.float32)) * (1 + grid[n[ok].astype(int)] * (total[ok] - 1) / total[ok] * clean)
    for i in ok[np.argsort(-v, kind="stable")]:
        legs = [x for x, b in zip(top, bits[i]) if b]
        if len({x["mid"] for x in legs}) == len(legs) and max(Counter(x["league"] for x in legs).values()) <= tier.league_cap:
            return legs if value(legs) >= MIN_VALUE[tier.variant] else None
    return None


def _live(conn: sqlite3.Connection) -> Dict[int, Tuple[str, Set[int]]]:
    out: Dict[int, Tuple[str, Set[int]]] = {}
    for tid, v, mid in conn.execute(
            """SELECT t.id, t.variant, l.match_id FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
                WHERE t.kind=? AND t.status='pending'
                AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost')""", (KIND,)):
        out.setdefault(tid, (v, set()))[1].add(mid)
    return out


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None, robot: Optional[Sequence] = None) -> Dict[str, Any]:
    """~10: două pe zi. ~50 și ~100: mereu câte unul în joc. Meciurile nu se repetă între biletele lui."""
    now = now or datetime.now(timezone.utc)
    start = canon_utc(now.isoformat())
    with conn:  # biletele sub pragul de valoare, la care n-a început niciun meci, se refac
        for v, least in MIN_VALUE.items():
            conn.execute("""UPDATE ticket SET status='replaced' WHERE kind=? AND variant=? AND status='pending' AND ev<? AND NOT EXISTS
                            (SELECT 1 FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE l.ticket_id=ticket.id AND m.kickoff_utc<=?)""", (KIND, v, least - 1 - 1e-3, start))
    live = _live(conn)
    have = {v for v, _ in live.values()}
    need: List[Tier] = []
    for t in TIERS:
        if t.daily:
            n = conn.execute("SELECT COUNT(*) FROM ticket WHERE kind=? AND variant=? AND day=? AND status!='replaced'", (KIND, t.variant, today.isoformat())).fetchone()[0]
            need += [t] * max(0, DAILY - n)
        elif t.variant not in have:
            need.append(t)
    if not need:
        return {"tickets": 0, "have": True}
    used = {m for _, ids in live.values() for m in ids}
    uses = match_cap.sa_uses(conn)
    cands = [x for x in pool(conn, now, robot) if x["mid"] not in used and not (x["sa"] and uses[x["mid"]] >= match_cap.MATCH_CAP)]
    seen = match_cap.everywhere(conn, today)
    created = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    made, skipped = [], []
    for t in need:
        legs = None
        for d in t.days:
            days = {str(ro_date_of(canon_utc((now + timedelta(days=k)).isoformat()))) for k in range(d + 1)}
            rows = [x for x in cands if x["day"] in days and x["mid"] not in used]
            legs = match_cap.pick_fresh(rows, seen, lambda x: x["mid"], lambda part: choose(part, t), value)
            if legs:
                break
        if not legs:
            skipped.append(t.variant)
            continue
        made.append(_insert(conn, legs, today, created, t))
        used |= {x["mid"] for x in legs}
        seen.update(x["mid"] for x in legs)
    return {"tickets": len(made), "pool": len(cands), "made": made, "skipped": skipped}


def _insert(conn: sqlite3.Connection, legs: List[Dict[str, Any]], day: date, created: str, tier: Tier) -> Dict[str, Any]:
    legs = sorted(legs, key=lambda x: (x["ko"], x["mid"]))
    total, p = (math.prod(x[k] for x in legs) for k in ("odds", "p"))
    bonus, val = bonus_on([x["odds"] for x in legs]), value(legs)
    fo = lambda x: f"{x:.2f}".replace(".", ",")  # noqa: E731
    n_sa = sum(x["sa"] for x in legs)

    def why(x: Dict[str, Any]) -> str:
        if x["corners"]:
            return f"Cotă {fo(x['odds'])}, din piețele Robotului. Cornerele nu au preț Pinnacle: o socotim la cât au întors selecțiile la cota asta."
        return (f"1 leu valorează {fo(x['q'])} aici: Superbet dă {fo(x['odds'])}, prețul corect ar fi {fo(1 / x['p'])}."
                + (" Pariul câștigă și dacă echipa conduce oricând cu 2 goluri." if x["sa"] else ""))

    notes = {"label": f"Robot 2 ~{tier.target:.0f}", "test": True, "paper": True, "risk_acknowledged": True, "superbonus": bonus,
             "payout_bonus": round(total + (total - 1) * bonus, 2),
             "leg_p": {f"{x['mid']}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["mid"], "s": x["selection"], "r": [why(x)]} for x in legs],
             "reasons": ["Aceleași predicții ca Robotul, puse în combinația care valorează cel mai mult: "
                         f"{len(legs)} selecții de la 1,42 în sus, toate prind SuperBonus" + (f", {n_sa} din oferta SuperAvantaj." if n_sa else "."),
                         f"Șansa biletului: ~1 la {max(1, round(1 / p))}. După calcul, 1 leu valorează {fo(val)}."]}
    with conn:
        tid = conn.execute(
            """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (KIND, tier.variant, "robot", tier.target, round(total, 2), round(p, 6), round(val - 1, 4), STAKE_U, "pending", created,
             json.dumps(notes, ensure_ascii=False), day.isoformat())).lastrowid
        for x in legs:
            conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                         (tid, None, x["mid"], x["market"], x["selection"], x["odds"], "superbet"))
    return {"id": tid, "variant": tier.variant, "legs": len(legs), "sa": n_sa, "odds": round(total, 2), "one_in": round(1 / p), "value": round(val, 3)}


# ---- comparația cu Robotul -------------------------------------------------------------------------------------------------------------

PAIRS = ((10, "s10", "r2_10"), (50, "s50", "r2_50"), (100, "s100", "r2_100"))
MIN_TICKETS, Z = 20, 3.0


def _back(odds: float) -> float:
    """Cât s-a întors din 1 leu la cota asta (2.000 de meciuri, 13.11–28.12), pentru selecțiile fără preț la start."""
    return 0.95 if odds < 1.6 else 0.935 if odds < 1.9 else 0.923


def start_value(t: Dict[str, Any], values: Dict[Any, Tuple[float, float]]) -> Optional[float]:
    """Cât valora 1 leu pe bilet după cotele de la startul meciurilor, cu SuperBonus; None până se termină toate meciurile."""
    from betpredict.publish.close_value import key_of

    legs = t.get("legs") or []
    if not legs or any(not l.get("result") or l["result"] in ("pending", "void") or not l.get("odds") for l in legs):
        return None
    v = 1.0
    for l in legs:
        k = values.get(key_of(l))
        v *= k[0] * l["odds"] + k[1] if k else _back(l["odds"])
    total = t.get("total_odds") or math.prod(l["odds"] for l in legs)
    return v * (1 + (t.get("superbonus") or 0) * (total - 1) / total)


def compare_doc(tickets: Iterable[Dict[str, Any]], values: Dict[Any, Tuple[float, float]]) -> Dict[str, Any]:
    """Robot și Robot 2 pe aceleași zile și aceleași ținte. Verdictul vine din prețul de la start, nu din câte bilete au ieșit."""
    by: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    names = {v for _, a, b in PAIRS for v in (a, b)}
    for t in tickets:
        if t.get("variant") in names and (t.get("date") or "") >= COMPARE_SINCE and not t.get("extra") and (t.get("kind") == KIND or t.get("kind") == "acca_super" and not t.get("test")):
            by[t["variant"]].append(t)

    def side(v: str) -> Tuple[Dict[str, Any], List[float]]:
        ts = [t for t in by[v] if t.get("status") in ("won", "lost", "partial")]
        vals = [x for x in (start_value(t, values) for t in ts) if x is not None]
        return {"n": len(ts), "won": sum(t["status"] == "won" for t in ts), "val": round(sum(vals) / len(vals), 4) if vals else None, "val_n": len(vals)}, vals

    rows = []
    for target, a, b in PAIRS:
        (old, va), (new, vb) = side(a), side(b)
        verdict = "few"
        if min(len(va), len(vb)) >= MIN_TICKETS:
            d = float(np.mean(vb) - np.mean(va))
            se = math.sqrt(np.var(va, ddof=1) / len(va) + np.var(vb, ddof=1) / len(vb))
            verdict = "same" if abs(d) <= Z * se else "better" if d > 0 else "worse"
        rows.append({"target": target, "robot": old, "r2": new, "verdict": verdict})
    return {"schema": "betpredict.robot2.v1", "since": COMPARE_SINCE, "min_tickets": MIN_TICKETS, "rows": rows}
