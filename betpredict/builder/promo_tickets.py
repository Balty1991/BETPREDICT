"""Biletul pentru promoția „SuperLiga 26+27” de la Superbet (cerut de Alin, 2.01.2027).

Regulamentul (superbet.ro/wiki/superliga-26-27-pariu-gratuit-2026, 14.07.2026–30.05.2027): la fiecare etapă, după ce apeși „Activează
promoția”, primul bilet de minimum 26 de lei, bani reali, cota totală minimum 2,50, cu măcar un SuperPariu sau Bet Builder din etapa aceea,
fără sistem, Cote Mărite sau Cash Out. Dacă pierde, primești un Pariu Gratuit de 27 de lei, de jucat în 7 zile; din câștigul lui se scade miza.
Biletul trebuie să se termine până la încheierea etapei.

Biletul = un SuperPariu de goluri din SuperLiga, la prețul cel mai bun față de șansa corectă Pinnacle, plus cel mult două selecții (alte
SuperPariuri din etapă sau victorii SuperAvantaj). Cota 2,60–3,60: sub 2,60 o scădere mică îl scoate din promoție, peste 3,60 iese prea rar.
Valoarea vine din pariul gratuit, nu din bilet: pe 36 de zile (19.11–31.12.2026, toate ligile) calculul dă ~0,95 din bilet și ~0,6 din pariul
gratuit la fiecare leu, adică vreo 13–15 lei în plus pe etapă în medie. Biletul însuși iese cam 1 din 3."""
from __future__ import annotations

import itertools
import json
import math
import sqlite3
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence

from betpredict.builder import claude_markets as CM, market_settle as MS, week_tickets as W
from betpredict.builder.calea100 import bonus_on
from betpredict.timeutil import canon_utc

KIND, VARIANT = "acca_promo", "sl"
SUPERLIGA = 23
UNTIL = "2027-05-30"
STAKE, FREE, MIN_ODDS = 26, 27, 2.50
SP_ODDS = (1.30, 3.60)
TOTAL = (2.60, 3.60)
QMIN = 0.94
AHEAD_D = 3                  # biletul se face cu cel mult atâtea zile înainte de primul meci al etapei
GAP_D = 2.6                  # meciuri la mai mult de atât unul de altul = altă etapă
ROUND_MIN = 4                # mai puține = meciuri restante, nu o etapă
FREE_D = 7                   # zile cât ține pariul gratuit
FREE_BACK = 0.85             # cât întoarce în medie 1 leu de pariu gratuit pus la cota ~10 (miza se scade)
_dt = lambda s: datetime.fromisoformat(canon_utc(s).replace("Z", "+00:00"))  # noqa: E731


def current_round(conn: sqlite3.Connection, now: datetime) -> Optional[Dict[str, Any]]:
    """Etapa din care mai sunt meciuri de jucat: {label, first, last, ids}. Meciurile restante izolate nu fac o etapă."""
    rows = conn.execute("""SELECT id, kickoff_utc, round FROM match WHERE league_id=? AND kickoff_utc>=? AND kickoff_utc<=?
                           AND (status IS NULL OR lower(status) NOT IN ('postponed','cancelled','canceled','abandoned')) ORDER BY kickoff_utc, id""",
                        (SUPERLIGA, canon_utc((now - timedelta(days=5)).isoformat()), canon_utc((now + timedelta(days=45)).isoformat()))).fetchall()
    # întâi după numărul etapei: o restanță jucată chiar înainte nu e din etapa nouă, iar etapele de la mijlocul săptămânii nu se lipesc
    groups: List[List[tuple]] = []
    for name in dict.fromkeys(r[2] for r in rows):
        part: List[List[tuple]] = []
        for r in (r for r in rows if r[2] == name):
            if part and _dt(r[1]) - _dt(part[-1][-1][1]) <= timedelta(days=GAP_D):
                part[-1].append(r)
            else:
                part.append([r])
        groups += part
    for g in sorted(groups, key=lambda g: g[0][1]):
        if len(g) >= ROUND_MIN and _dt(g[-1][1]) > now and g[-1][1][:10] <= UNTIL:
            label = Counter(r[2] for r in g if r[2]).most_common(1)
            n = label[0][0].rsplit("Matchday ", 1)[-1] if label else ""
            play_off = bool(label) and not label[0][0].startswith("Regular")
            return {"label": "etapa de play-off și play-out" if play_off else f"etapa {n}" if n.isdigit() else "etapa asta", "first": g[0][1], "last": g[-1][1],
                    "matches": len(g), "ids": [r[0] for r in g]}
    return None


def combos(conn: sqlite3.Connection, m: Any, since: str, until: str) -> List[Dict[str, Any]]:
    """SuperPariurile meciului care țin doar de goluri, cu șansa corectă."""
    g = CM.pinnacle_dist(conn, m.match_id, since, until)
    if g is None:
        return []
    out = []
    for (mn, oc), price in CM.current_offer(conn, m.match_id).items():
        if ";" not in mn or oc != mn or not SP_ODDS[0] <= price <= SP_ODDS[1]:
            continue
        v = CM.payoff(mn, oc)
        if v is None:
            continue
        p = float(g @ v[0])
        if p * price >= QMIN:
            out.append({"m": m, "market": "sb|0", "selection": MS.key_of(mn, oc), "odds": price, "p": p, "q": min(1.0, p * price), "sp": True, "sl": m.league_id == SUPERLIGA,
                        "why": f"SuperPariu din SuperLiga, cerut de promoție. Șansă {W._pct(p)}; cota corectă după Pinnacle ar fi {W._fo(1 / p)}, Superbet dă {W._fo(price)}."})
    return sorted(out, key=lambda x: (-x["q"], x["selection"]))


def choose(sl: Sequence[Dict[str, Any]], others: Sequence[Dict[str, Any]]) -> Optional[List[Dict[str, Any]]]:
    """Cel mai bine plătit bilet cu cota în ``TOTAL``: un SuperPariu din SuperLiga și cel mult două selecții de la alte meciuri."""
    best, key = None, None
    for s in sl:
        rest = [x for x in (*sl, *others) if x["m"].match_id != s["m"].match_id]
        for n in range(3):
            for cb in itertools.combinations(rest, n):
                legs = [s, *cb]
                if len({x["m"].match_id for x in legs}) < len(legs) or not TOTAL[0] <= math.prod(x["odds"] for x in legs) <= TOTAL[1]:
                    continue
                k = (round(math.prod(x["q"] for x in legs), 4), -len(legs), math.prod(x["p"] for x in legs))
                if key is None or k > key:
                    best, key = legs, k
    return best


def value(total: float, p: float) -> float:
    """Câți lei aduce în medie promoția, peste miza de ``STAKE`` lei."""
    return STAKE * (p * total - 1) + (1 - p) * FREE * FREE_BACK


def _total_now(conn: sqlite3.Connection, tid: int) -> Optional[float]:
    """Cota biletului la prețurile de acum; None dacă o selecție nu mai e în ofertă."""
    total = 1.0
    for mid, mk, sel, off in conn.execute("""SELECT l.match_id, l.market, l.selection, COALESCE(lower(m.status),'') IN ('postponed','cancelled','canceled','abandoned')
                                             FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE l.ticket_id=?""", (tid,)).fetchall():
        if off:
            return None
        offer = CM.current_offer(conn, mid)
        x = offer.get(MS.split_key(sel) if mk == "sb|0" else ("Final", "1" if sel == "HOME" else "2"))
        if not x:
            return None
        total *= x
    return total


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Un bilet pe etapă. Cât timp n-a început și cota lui a coborât sub minimul promoției, se face altul în loc."""
    from betpredict.builder import sa_tickets as SA

    now = now or datetime.now(timezone.utc)
    rd = current_round(conn, now)
    if rd is None or _dt(rd["first"]) - now > timedelta(days=AHEAD_D):
        return {"tickets": 0, "round": rd and rd["label"]}
    old = None
    for tid, status, notes, kick in conn.execute("""SELECT t.id, t.status, t.notes, (SELECT MIN(m.kickoff_utc) FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE l.ticket_id=t.id)
                                                    FROM ticket t WHERE t.kind=? AND t.status!='replaced'""", (KIND,)).fetchall():
        if json.loads(notes or "{}").get("round_first", "")[:10] != rd["first"][:10] and not conn.execute(
                f"SELECT 1 FROM ticket_leg WHERE ticket_id=? AND match_id IN ({','.join('?' * len(rd['ids']))})", (tid, *rd["ids"])).fetchone():
            continue
        x = _total_now(conn, tid) if status == "pending" and kick and _dt(kick) > now else MIN_ODDS
        if x is not None and x >= MIN_ODDS:
            return {"tickets": 0, "have": tid}
        old = tid
    since, iso = canon_utc((now - timedelta(hours=W.PIN_MAX_H)).isoformat()), canon_utc(now.isoformat())
    stop = canon_utc((_dt(rd["last"]) - timedelta(hours=2)).isoformat())     # biletul se termină înaintea ultimului meci al etapei
    ids = set(rd["ids"])
    sl = [x for m in W.upcoming(conn, now) if m.match_id in ids and m.kickoff_utc <= stop for x in combos(conn, m, since, iso)[:12]]
    others = [{**x, "market": "1x2|0", "q": min(1.0, x["q"]), "sp": False, "sl": x["m"].league_id == SUPERLIGA,
               "why": f"{x['team']} câștigă sau conduce oricând cu 2 goluri (SuperAvantaj): șansă {W._pct(x['p'])}."} for x in SA.pool(conn, now) if x["m"].kickoff_utc <= stop]
    legs = choose(sl, sorted(others, key=lambda x: -x["q"])[:20])
    if not legs:
        return {"tickets": 0, "round": rd["label"], "pool": len(sl)}
    made = _insert(conn, legs, rd, today, now, old)
    return {"tickets": 1, "round": rd["label"], "pool": len(sl), "made": made, "replaced": old}


def _insert(conn: sqlite3.Connection, legs: List[Dict[str, Any]], rd: Dict[str, Any], day: date, now: datetime, old: Optional[int]) -> Dict[str, Any]:
    legs = sorted(legs, key=lambda x: (x["m"].kickoff_utc, x["m"].match_id))
    total, p = (math.prod(x[k] for x in legs) for k in ("odds", "p"))
    bonus = bonus_on([x["odds"] for x in legs])
    notes = {"label": f"Promoția SuperLiga · {rd['label']}", "promo": True, "round": rd["label"], "round_first": rd["first"], "round_last": rd["last"], **({"replaces": old} if old else {}), "risk_acknowledged": True,
             "superbonus": bonus, "promo_value": round(value(total, math.prod(x["q"] for x in legs) / total), 1), "leg_p": {f"{x['m'].match_id}|{x['selection']}": round(x["p"], 4) for x in legs},
             "leg_reasons": [{"m": x["m"].match_id, "s": x["selection"], "r": [x["why"]]} for x in legs],
             "reasons": [f"Făcut pentru promoția SuperLiga: {STAKE} lei pe cota minimă {W._fo(MIN_ODDS)}; dacă pierde, primești un Pariu Gratuit de {FREE} de lei."]}
    with conn:
        if old:
            conn.execute("UPDATE ticket SET status='replaced' WHERE id=? AND status='pending'", (old,))
        tid = conn.execute("""INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
                              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                           (KIND, VARIANT, "robot", 3.0, round(total, 2), round(p, 6), round(p * total - 1, 4), 0.02, "pending",
                            now.isoformat(timespec="seconds").replace("+00:00", "Z"), json.dumps(notes, ensure_ascii=False), day.isoformat())).lastrowid
        for x in legs:
            conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                         (tid, None, x["m"].match_id, x["market"], x["selection"], x["odds"], "superbet"))
    return {"id": tid, "legs": len(legs), "odds": round(total, 2), "p": round(p, 3), "value": notes["promo_value"]}


def _free_bet(conn: sqlite3.Connection, now: datetime) -> Optional[Dict[str, Any]]:
    """Ultimul bilet pierdut de sub 7 zile, adică pariul gratuit care mai poate fi jucat. Se uită și la biletele înlocuite: poate ai pus-o pe aceea."""
    from betpredict.settle import leg_result_from_match

    for tid, status, settled, notes in conn.execute("SELECT id, status, settled_at, notes FROM ticket WHERE kind=? AND status IN ('lost','replaced') ORDER BY id DESC LIMIT 8", (KIND,)).fetchall():
        at = settled
        if status == "replaced":
            legs = conn.execute("""SELECT l.market AS mk, l.selection AS sel, m.* FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE l.ticket_id=?
                                   ORDER BY m.kickoff_utc""", (tid,))
            cols = [c[0] for c in legs.description]
            lost = [r for r in (dict(zip(cols, x)) for x in legs.fetchall()) if r["ft_home"] is not None and leg_result_from_match(r["mk"], r["sel"], r, now) == "lost"]
            at = (_dt(lost[0]["kickoff_utc"]) + timedelta(hours=2)).isoformat() if lost else None
        if at and timedelta(0) <= now - _dt(at) < timedelta(days=FREE_D):
            return {"id": tid, "round": json.loads(notes or "{}").get("round"), "until": canon_utc((_dt(at) + timedelta(days=FREE_D)).isoformat())}
    return None


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """api/promo.json: etapa, biletul ei și ce s-a ales de cele trecute."""
    from betpredict.publish.outputs import ticket_json

    now = now or datetime.now(timezone.utc)
    rd = current_round(conn, now)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    rows = cur.execute("SELECT * FROM ticket WHERE kind=? AND status!='replaced' ORDER BY id DESC", (KIND,)).fetchall()
    past = [{"id": r["id"], "day": r["day"], "round": json.loads(r["notes"] or "{}").get("round"), "odds": r["total_odds"], "status": r["status"], "settled_at": r["settled_at"]} for r in rows]
    # biletul rămâne pe card până se termină etapa și încă 7 zile dacă a pierdut (cât ține pariul gratuit)
    keep = None
    if rows:
        r, n = rows[0], json.loads(rows[0]["notes"] or "{}")
        if r["status"] == "pending" or now - _dt(r["settled_at"] or n["round_last"]) < timedelta(days=FREE_D if r["status"] == "lost" else 1):
            keep = {"ticket": ticket_json(conn, r), "round": n["round"], "last": n["round_last"], "value": n.get("promo_value"), "settled_at": r["settled_at"], "replaces": n.get("replaces")}
    return {"schema": "betpredict.promo.v1", "generated_at": canon_utc(now.isoformat()), "stake": STAKE, "free": FREE, "min_odds": MIN_ODDS, "until": UNTIL,
            "next": rd and {k: rd[k] for k in ("label", "first", "last", "matches")}, "now": keep, "free_bet": _free_bet(conn, now), "past": past[:20]}
