"""Concursul între metode (28.12.2026, cerut de Alin): care rubrică alege cel mai bine și cât mai trebuie până știm sigur.

Biletele câștigate spun puțin: la cota 10 diferența dintre două metode se vede abia după sute de bilete. De aceea comparăm
SELECȚIILE: câți lei s-ar fi întors la 1 leu pus pe fiecare, la cota de pe bilet, fără SuperBonus. O selecție pusă pe mai multe
bilete ale aceleiași metode se numără o dată, iar marja de eroare se calculează pe meciuri (selecțiile din același meci merg împreună).

„Variantele în plus” și „Test 100+” folosesc exact regulile Robotului și ale Cornerelor, așa că selecțiile lor se adună acolo (pe 28.12
Test 100+ părea aproape „clar mai bun” cu aceleași reguli: noroc curat). La bilete rămân cifrele rubricii.

O metodă e declarată mai bună sau mai slabă doar când diferența față de media celorlalte trece de ``Z`` erori standard: 3, nu 2,
fiindcă se compară 7 metode și ne uităm în fiecare zi. ``need`` = câte meciuri trebuie ca o diferență de ``DIFF`` să se vadă așa clar;
ținta nu depinde de diferența de azi, altfel ar sări de la o zi la alta. Eroarea e a DIFERENȚEI, pe aceleași meciuri: ține cont și de
celelalte metode, și de selecțiile comune (pe 28.12, 427 din cele 977 de la Cornere erau și la Robot).

Prețul de la start (``close_value``): cota de pe bilet × șansa corectă după ultima cotă Pinnacle. Arată același lucru ca rezultatele
(28.12, pe 2.164 de selecții: 0,952 la start, 0,951 după rezultate), dar fără noroc, deci verdictul vine de zeci de ori mai repede.
Poate greși cu 1–2 bani de la o piață la alta, așa că o diferență se declară doar peste ``SYS``. Un avantaj pe care nici Pinnacle nu-l
vede apare numai în rezultate: de aceea verdictul din rezultate rămâne și el. Plata la 2 goluri avans (SuperAvantaj) e inclusă în preț."""
from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Optional, Tuple

RESET = "2026-11-19T06:45:00Z"   # ca în aplicație (lib/sections.ts): biletele Robotului de dinainte nu se numără
METHODS = ("robot", "cornere", "zile", "claude", "muse", "piramida", "sa")
MIN_MATCHES, Z = 30, 3.0
DIFF = 0.05                       # 5 bani la 1 leu pe selecție: pe un bilet cu 7 meciuri, cu 40% mai mult înapoi (1,05^7)
VAR = 0.42                        # cât variază rezultatul unui meci, pentru metodele fără date încă (Robot + Cornere, 28.12)
PACE_DAYS = 14
SYS = 0.02                        # cât se poate înșela prețul de la start între două feluri de piețe
VAR_V = 0.003                     # cât variază prețul de la start pe un meci, pentru metodele fără date încă


def method_of(t: Dict[str, Any]) -> Optional[str]:
    """Metoda care a ales selecțiile; R4-3 (oprit) nu concurează."""
    kind = t.get("kind")
    if kind in ("claude", "muse"):
        return kind
    if kind == "pyramid":
        return "piramida"
    if kind == "acca_week":
        return "zile"
    if (t.get("created_at") or "") < RESET or t.get("variant") == "r43":
        return None
    if kind == "acca_sa":
        return "sa"
    return {"acca_super": "robot", "acca_corners": "cornere"}.get(kind)


def factor(result: Optional[str], odds: float) -> Optional[float]:
    """Cât se întoarce la 1 leu pe selecție; None = nedecontată sau anulată."""
    return {"won": odds, "lost": 0.0, "half_won": (1 + odds) / 2, "half_lost": 0.5}.get(result or "")


def _outcome(t: Dict[str, Any]) -> Optional[float]:
    """Cât s-a încasat la 1 leu pe bilet, ca în aplicație (cota plătită + SuperBonus); None = încă în joc sau anulat."""
    st = t.get("status")
    if st == "won":
        if t.get("paid") is not None:
            return t["paid"]
        o = t.get("settled_odds") or t.get("total_odds") or 0
        return o + (t.get("superbonus") or 0) * max(0.0, o - 1)
    if st == "partial":
        return t.get("paid") or 0.0
    if st == "lost" or (st in (None, "pending") and not t.get("systems") and any(l.get("result") == "lost" for l in t.get("legs") or [])):
        return 0.0
    return None


def _returns(legs: Iterable[Tuple[int, float]]) -> Tuple[int, int, float, float]:
    """(selecții, meciuri, întors la 1 leu, eroare standard pe meciuri)."""
    by: Dict[int, List[float]] = defaultdict(lambda: [0.0, 0.0])
    for mid, f in legs:
        by[mid][0] += f
        by[mid][1] += 1
    n = sum(v[1] for v in by.values())
    if not n:
        return 0, 0, 0.0, 0.0
    r = sum(v[0] for v in by.values()) / n
    return int(n), len(by), r, math.sqrt(sum((s - r * k) ** 2 for s, k in by.values())) / n


def _diff_se(a: Iterable[Tuple[int, float]], b: Iterable[Tuple[int, float]]) -> float:
    """Eroarea standard a diferenței dintre două medii, adunată pe meciuri (selecțiile comune se anulează singure)."""
    d: Dict[int, float] = defaultdict(float)
    for legs, sign in ((list(a), 1), (list(b), -1)):
        if not legs:
            return 0.0
        mean = sum(f for _, f in legs) / len(legs)
        for mid, f in legs:
            d[mid] += sign * (f - mean) / len(legs)
    return math.sqrt(sum(x * x for x in d.values()))


def verdict(matches: int, ret: float, rest: float, se: float, need: int, pace: float) -> Dict[str, Any]:
    """better / worse = diferență clară; same = destule meciuri și nicio diferență mare; open = mai trebuie meciuri; few = sub 30."""
    more = max(0, need - matches)
    left = {"need": need, "more": more, "days": math.ceil(more / pace) if more and pace > 0 else None}
    if matches < MIN_MATCHES:
        return {"verdict": "few", **left}
    if abs(ret - rest) >= Z * se:
        return {"verdict": "better" if ret > rest else "worse", **left}
    return {"verdict": "open" if more else "same", **left}


def value_verdict(matches: int, val: float, rest: float, se: float, need: int, pace: float) -> Dict[str, Any]:
    """Același verdict, din prețul de la start: o diferență de ``DIFF`` se vede când 3 erori standard încap în ``DIFF`` − ``SYS``."""
    v = verdict(matches, val, rest, se, need, pace)
    if v["verdict"] in ("better", "worse") and abs(val - rest) < Z * se + SYS:
        v["verdict"] = "open" if v["more"] else "same"
    return v


def contest_doc(tickets: List[Dict[str, Any]], today: date, values: Optional[Dict[tuple, Tuple[float, float]]] = None) -> Dict[str, Any]:
    from betpredict.publish.close_value import key_of

    vals: Dict[str, Dict[tuple, Tuple[int, float]]] = {m: {} for m in METHODS}
    legs: Dict[str, Dict[tuple, Tuple[int, float]]] = {m: {} for m in METHODS}
    kick: Dict[str, Dict[int, str]] = {m: {} for m in METHODS}
    tk = {m: {"n": 0, "won": 0, "pending": 0, "paid": 0.0, "even": 0.0} for m in METHODS}
    for t in sorted(tickets, key=lambda x: str(x.get("created_at") or "")):  # cota primului bilet cu selecția
        m = method_of(t)
        if m is None:
            continue
        out, s = _outcome(t), tk[m]
        if t.get("extra") or t.get("test"):
            pass  # doar selecțiile lor intră aici
        elif out is not None:
            s["n"] += 1
            s["won"] += t.get("status") == "won"
            s["paid"] += out
            o = t.get("total_odds") or 0
            s["even"] += 1 / (o + (t.get("superbonus") or 0) * (o - 1)) if o > 1 else 0
        elif t.get("status") in (None, "pending"):
            s["pending"] += 1
        for l in t.get("legs") or []:
            f = factor(l.get("result"), float(l.get("odds") or 0))
            if l.get("result") == "void" and l.get("market") == "draw_no_bet" and l.get("score"):
                f = 1.0  # egal la DNB: banii înapoi sunt un rezultat, nu un meci lipsă
            if f is None or l.get("match_id") is None:
                continue
            legs[m].setdefault((l["match_id"], l.get("market"), l.get("line"), l.get("selection")), (l["match_id"], f))
            fair = (values or {}).get(key_of(l))
            if fair:
                vals[m].setdefault(key_of(l), (l["match_id"], fair[0] * float(l.get("odds") or 0) + fair[1]))
            kick[m][l["match_id"]] = str(l.get("kickoff_utc") or "")[:10]
    _, tot_m, tot_r, tot_se = _returns([x for k in METHODS for x in legs[k].values()])
    pooled = tot_se ** 2 * tot_m if tot_m >= MIN_MATCHES else VAR
    _, v_m, v_r, v_se = _returns([x for k in METHODS for x in vals[k].values()])
    v_pool = v_se ** 2 * v_m if v_m >= MIN_MATCHES else VAR_V
    rows = []
    since = (today - timedelta(days=PACE_DAYS)).isoformat()
    for m in METHODS:
        n, matches, ret, se = _returns(legs[m].values())
        others = [x for k in METHODS if k != m for x in legs[k].values()]
        rest = _returns(others)[2]
        dse = _diff_se(legs[m].values(), others) or se
        recent = [d for d in kick[m].values() if d >= since]
        span = min(PACE_DAYS, max(1, (today - date.fromisoformat(min(recent))).days)) if recent else PACE_DAYS
        s = tk[m]
        row = {"id": m, **s, "paid": round(s["paid"], 2), "even": round(s["even"], 2), "roi": round(s["paid"] / s["n"] - 1, 4) if s["n"] else None,
               "sel": n, "matches": matches, "ret": round(ret, 4) if n else None, "err": round(Z * se, 4) if n else None,
               **verdict(matches, ret, rest, dse, math.ceil((dse ** 2 * matches if matches >= MIN_MATCHES else pooled) * (Z / DIFF) ** 2), len(recent) / span)}
        if values:
            _, vm, val, vse = _returns(vals[m].values())
            v_others = [x for k in METHODS if k != m for x in vals[k].values()]
            vd = _diff_se(vals[m].values(), v_others) or vse
            need = max(MIN_MATCHES, math.ceil((vd ** 2 * vm if vm >= MIN_MATCHES else v_pool) * (Z / (DIFF - SYS)) ** 2))
            vv = value_verdict(vm, val, _returns(v_others)[2], vd, need, len(recent) / span)
            row.update({"val": round(val, 4) if vm else None, "val_err": round(Z * vse + SYS, 4) if vm else None, "val_matches": vm})
            if row["verdict"] not in ("better", "worse"):  # ce au dovedit rezultatele rămâne
                row.update(vv)
        rows.append(row)
    rows.sort(key=lambda r: (r["verdict"] == "few", -(r.get("val") or r["ret"] or 0) if r["verdict"] != "few" else -r["matches"]))
    return {"schema": "betpredict.contest.v1", "min_matches": MIN_MATCHES, "diff": DIFF,
            "all": {"matches": tot_m, "ret": round(tot_r, 4), "err": round(Z * tot_se, 4), "val": round(v_r, 4) if v_m else None, "val_matches": v_m},
            "methods": rows}
