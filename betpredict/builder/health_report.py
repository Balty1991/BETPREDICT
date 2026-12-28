"""Raportul de „sănătate” al predicțiilor (cerut 08.12): se strică ceva în timp?

1. Predicțiile Robotului de pe bilete (de la noul început): șansa afișată vs cât a intrat, pe piață — scor Brier, raport
   intrat/promis și calibrarea pe trepte de șansă (ECE).
2. Piețele recomandate la cotele de închidere Superbet (cluburi, ziua), pe ultimele 30 de zile: ROI cu interval de
   încredere 90% (bootstrap pe meciuri) și cele două jumătăți ale perioadei, ca să se vadă dacă un rezultat ține.
3. Alertele: o piață cu tot intervalul sub pragul de oprire, sau o șansă promisă clar peste ce iese.
Doar informativ: nu oprește nimic singur (pentru asta există rec_monitor și verificarea săptămânală a regulilor)."""

from __future__ import annotations

import json
import random
import sqlite3
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

DAYS = 30
BOOT = 200
SEED = 7
ALERT_ROI = -0.06          # ca la rec_monitor: sub atât o piață „pierde clar”
CALIB_ALERT = 0.90         # intră sub 90% din cât promitem → șansa e supraevaluată
MIN_N = 40
BINS = (0.0, 0.5, 0.6, 0.7, 0.8, 1.01)


def _fmt_day(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def leg_hit(result: Optional[str], odds: Optional[float]) -> Optional[float]:
    """Cât din câștig a dat selecția: 1 / 0, iar la jumătăți cât se întoarce din cotă (șansa promisă la liniile asiatice e tot
    „întors ÷ cotă”). Fără ele „Peste 2.25” părea să intre 77,5% la 62% promis, fiindcă dispăreau doar jumătățile pierdute."""
    if result in ("won", "lost"):
        return 1.0 if result == "won" else 0.0
    if result in ("half_won", "half_lost") and odds and odds > 1:
        return ((1 + odds) / 2 if result == "half_won" else 0.5) / odds
    return None


def ticket_calibration(conn: sqlite3.Connection, since: str) -> Dict[str, Any]:
    """Selecțiile de pe biletele Robotului (acca_super) cu șansa salvată la construire (notes.leg_p) și rezultat."""
    from betpredict.builder.super_tickets import KIND, SEL_LABEL

    per: Dict[str, List[Tuple[float, float]]] = defaultdict(list)
    seen = set()
    for notes, tid in conn.execute("SELECT notes, id FROM ticket WHERE kind=? AND status!='replaced' AND created_at>=?", (KIND, since)):
        try:
            lp = json.loads(notes or "{}").get("leg_p") or {}
        except ValueError:
            continue
        if not lp:
            continue
        for mid, sel, res, odds in conn.execute("SELECT match_id, selection, result, odds FROM ticket_leg WHERE ticket_id=?", (tid,)):
            p = lp.get(f"{mid}|{sel}")
            y = leg_hit(res, odds)
            if p is None or y is None or (mid, sel) in seen:
                continue
            seen.add((mid, sel))
            per[SEL_LABEL.get(sel, "Altele" if not str(sel).startswith("SB:") else "Piețe găsite de Robot")].append((float(p), y))
    def stats(rows: List[Tuple[float, float]]) -> Dict[str, Any]:
        n = len(rows)
        pm = sum(p for p, _ in rows) / n
        hit = sum(y for _, y in rows) / n
        return {"n": n, "promis": round(pm, 4), "intrat": round(hit, 4), "raport": round(hit / pm, 3) if pm else None,
                "brier": round(sum((p - y) ** 2 for p, y in rows) / n, 4)}
    allrows = [r for v in per.values() for r in v]
    out: Dict[str, Any] = {"markets": [{"label": k, **stats(v)} for k, v in sorted(per.items(), key=lambda kv: -len(kv[1])) if len(v) >= 10]}
    if allrows:
        out["total"] = stats(allrows)
        bins = []
        for lo, hi in zip(BINS, BINS[1:]):
            b = [r for r in allrows if lo <= r[0] < hi]
            if b:
                bins.append({"de_la": lo, "pana_la": min(1.0, hi), **stats(b)})
        out["trepte"] = bins
        out["ece"] = round(sum(x["n"] * abs(x["promis"] - x["intrat"]) for x in bins) / len(allrows), 4)
    return out


def market_roi(conn: sqlite3.Connection, now: datetime, days: int = DAYS) -> List[Dict[str, Any]]:
    """ROI la închiderea Superbet pe piețele recomandate (cluburi, ziua), cu interval 90% bootstrap pe meciuri și pe jumătăți."""
    from betpredict.builder import rec_monitor as RM
    from betpredict.builder.super_tickets import REC, SEL_LABEL

    lo = _fmt_day(now - timedelta(days=days))
    mid_t = _fmt_day(now - timedelta(days=days / 2))
    hi = _fmt_day(now - timedelta(hours=3))
    try:
        rows = conn.execute(
            """SELECT s.match_id, s.market_name, s.outcome, MAX(s.price), m.ft_home, m.ft_away, m.ht_home, m.ht_away,
                      m.corners_home, m.corners_away, m.kickoff_utc, l.name
               FROM sb_offer_close s JOIN match m ON m.id=s.match_id LEFT JOIN league l ON l.id=m.league_id
               WHERE m.status='finished' AND m.ft_home IS NOT NULL AND m.kickoff_utc>=? AND m.kickoff_utc<? AND """ + RM.sql_markets(REC) + """
               GROUP BY s.match_id, s.market_name, s.outcome""", (lo, hi)).fetchall()
    except sqlite3.OperationalError:
        return []
    per: Dict[str, List[Tuple[str, float]]] = defaultdict(list)  # piață → (kickoff, profit la 1 leu)
    keys: Dict[str, Any] = {}
    for mid, mn, oc, pr, fh, fa, hh, ha, ch, ca, ko, lg in rows:
        if not pr or RM.is_intl_league(lg) or RM.is_night(ko):
            continue
        key, a, b = RM._key(mn, oc, REC, (1.40, 1.60))
        if key is None or not a <= pr <= b:
            continue
        won = RM.settle(mn, oc, fh, fa, hh, ha, ch, ca)
        if won is None:
            continue
        label = "0.5 goluri + 7.5 cornere" if key == RM.COMBO else SEL_LABEL.get(REC[key][1], REC[key][1])
        per[label].append((ko or "", (pr - 1.0) if won else -1.0))
        keys[label] = key
    rng = random.Random(SEED)
    out = []
    for label, xs in sorted(per.items(), key=lambda kv: -len(kv[1])):
        if len(xs) < MIN_N:
            continue
        prof = [p for _, p in xs]
        roi = sum(prof) / len(prof)
        boots = sorted(sum(rng.choice(prof) for _ in prof) / len(prof) for _ in range(BOOT))
        lo_ci, hi_ci = boots[int(0.05 * BOOT)], boots[int(0.95 * BOOT) - 1]
        first = [p for k, p in xs if k < mid_t]
        second = [p for k, p in xs if k >= mid_t]
        alert = hi_ci < ALERT_ROI
        out.append({"label": label, "key": keys[label] if isinstance(keys[label], str) else list(keys[label]), "n": len(prof), "roi": round(roi, 4), "ci90": [round(lo_ci, 4), round(hi_ci, 4)],
                    "jumatatea_1": round(sum(first) / len(first), 4) if first else None,
                    "jumatatea_2": round(sum(second) / len(second), 4) if second else None,
                    "stabil": bool(first and second and (sum(first) >= 0) == (sum(second) >= 0)),
                    "alerta": alert})
    return out


def _ticket_series(conn: sqlite3.Connection, kind: str, since: str) -> List[Tuple[str, str, float, int, float]]:
    """(variant, day, plată la 1 leu cu bonus, câștigat?, șansa promisă) pe biletele terminate, în ordine cronologică."""
    from betpredict.settle import won_multiplier

    out = []
    for tid, v, st, odds, notes, day, extra, pt in conn.execute(
            "SELECT id, variant, status, total_odds, notes, COALESCE(settled_at, created_at), notes LIKE '%\"extra\": true%' OR notes LIKE '%\"test\": true%', p_ticket FROM ticket "
            "WHERE kind=? AND status IN ('won','lost') AND created_at>=? ORDER BY COALESCE(settled_at, created_at)", (kind, since)).fetchall():
        if extra or v == "r43":  # „Variante în plus”, Test și R4-3 (oprit) au bilanțul lor, ca în Bilete
            continue
        pay = won_multiplier(conn, tid, odds, notes)
        out.append((str(v), str(day)[:10], pay, 1 if st == "won" else 0, float(pt or 0)))
    return out


def roi_block(label: str, rows: List[Tuple[str, str, float, int, float]]) -> Dict[str, Any]:
    """ROI la miză egală cu eroarea standard și interval 95% (aproximare normală), plus cea mai mare scădere
    (în mize) de la un vârf. Cu sub 5 bilete câștigate intervalul nu e de încredere și nu se dă."""
    import math

    n = len(rows)
    won = sum(r[3] for r in rows)
    if not n:
        return {"label": label, "n": 0, "won": 0}
    ret = [(r[2] - 1) if r[3] else -1.0 for r in rows]
    m = sum(ret) / n
    sd = math.sqrt(sum((x - m) ** 2 for x in ret) / (n - 1)) if n > 1 else 0.0
    se = sd / math.sqrt(n) if n else 0.0
    cum = peak = dd = 0.0
    for x in ret:
        cum += x
        peak = max(peak, cum)
        dd = max(dd, peak - cum)
    ok = won >= 5
    return {"label": label, "n": n, "won": won, "expected": round(sum(r[4] for r in rows), 2), "roi": round(m, 4), "se": round(se, 4) if ok else None,
            "ci95": [round(m - 1.96 * se, 4), round(m + 1.96 * se, 4)] if ok else None,
            "drawdown_u": round(dd, 2), "profit_u": round(cum, 2),
            "first": rows[0][1], "last": rows[-1][1]}


def ticket_roi(conn: sqlite3.Connection, since: str) -> List[Dict[str, Any]]:
    """ROI cu interval și scădere maximă pe fiecare tip de bilet al Robotului și al cornerelor."""
    from betpredict.builder import corner_tickets as CT
    from betpredict.builder import super_tickets as ST

    sup = _ticket_series(conn, ST.KIND, since)
    cor = _ticket_series(conn, CT.KIND, since)
    groups = [("Robot · cotă ~10", [r for r in sup if r[0] in ST.SHORT]),
              ("Robot · cotă ~50", [r for r in sup if r[0] in ST.MID]),
              ("Robot · bilete mari", [r for r in sup if r[0] not in ST.DAILY]),
              ("Cornere · ~10", [r for r in cor if r[0] == "10"]),
              ("Cornere · ~50", [r for r in cor if r[0] == "50"]),
              ("Cornere · mari", [r for r in cor if r[0] not in ("10", "50")])]
    try:  # piramida 1,45: fiecare pas ca pariu la miză egală, doar pe regulile noi
        from betpredict.builder.pyramid import RULES_145

        pyr = [r for r in _ticket_series(conn, "pyramid", str(RULES_145.get("calib_since") or since)) if r[0] == "p120"]
        groups.append(("Piramida 1,45 · pași", pyr))
    except Exception:  # noqa: BLE001
        pass
    return [roi_block(k, v) for k, v in groups if v]


def corner_calibration(conn: sqlite3.Connection, since: str) -> Optional[Dict[str, Any]]:
    """Selecțiile de pe biletele de cornere: șansa de la construire vs cât a intrat (fiecare selecție o singură dată)."""
    import re

    from betpredict.builder.corner_tickets import KIND

    seen: Dict[Tuple[int, str], Tuple[float, int]] = {}
    for notes, m, sel, res in conn.execute(
            "SELECT t.notes, l.match_id, l.selection, l.result FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id "
            "WHERE t.kind=? AND t.status!='replaced' AND t.created_at>=? AND l.result IN ('won','lost')", (KIND, since)):
        try:
            n = json.loads(notes or "{}")
        except ValueError:
            continue
        p = (n.get("leg_p") or {}).get(f"{m}|{sel}")
        if p is None:
            for x in n.get("leg_reasons") or []:
                if x.get("m") == m and x.get("s") == sel:
                    mm = re.search(r"Șansă (\d+)%", " ".join(x.get("r") or []))
                    p = int(mm.group(1)) / 100 if mm else None
        if p is not None:
            seen[(m, sel)] = (float(p), 1 if res == "won" else 0)
    if not seen:
        return None
    v = list(seen.values())
    n = len(v)
    pm = sum(p for p, _ in v) / n
    hit = sum(y for _, y in v) / n
    return {"n": n, "promis": round(pm, 4), "intrat": round(hit, 4), "raport": round(hit / pm, 3) if pm else None,
            "brier": round(sum((p - y) ** 2 for p, y in v) / n, 4)}


def engine_status(conn: sqlite3.Connection, now: datetime, days: int = 3) -> Dict[str, Any]:
    """Ce motor a făcut predicțiile din ultimele zile (v2 = LightGBM + Dixon-Coles; robot-v1 = rezerva Poisson + ELO)."""
    since = _fmt_day(now - timedelta(days=days))
    rows = conn.execute("SELECT COALESCE(json_extract(reasons_json, '$.engine'), model_version), COUNT(*) FROM prediction "
                        "WHERE created_at>=? GROUP BY 1", (since,)).fetchall()
    by = {str(k): int(c) for k, c in rows}
    tot = sum(by.values())
    v1 = by.get("robot-v1", 0)
    return {"days": days, "by_engine": by, "v1_share": round(v1 / tot, 4) if tot else None, "fallback": bool(tot and v1 / tot > 0.2)}


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    from betpredict.builder.super_tickets import TICKETS_RESET_AT

    now = now or datetime.now(timezone.utc)
    cal = ticket_calibration(conn, TICKETS_RESET_AT)
    mk = market_roi(conn, now)
    alerts = [f"{m['label']}: ROI {m['roi']:+.1%} pe {m['n']}, tot intervalul sub {ALERT_ROI:.0%}" for m in mk if m["alerta"]]
    alerts += [f"Șansa promisă la „{m['label']}” e prea mare: intră {m['raport']:.0%} din cât promitem ({m['n']} selecții)"
               for m in cal.get("markets", []) if m["n"] >= 100 and (m["raport"] or 1) < CALIB_ALERT]
    corr = corrections(conn)
    bil = ticket_roi(conn, TICKETS_RESET_AT)
    ccal = corner_calibration(conn, TICKETS_RESET_AT)
    eng = engine_status(conn, now)
    if eng["fallback"]:
        alerts.insert(0, f"Modelul principal (v2) n-a rulat: {eng['v1_share']:.0%} din predicțiile ultimelor {eng['days']} zile vin din rezerva v1")
    if ccal and ccal["n"] >= 100 and (ccal["raport"] or 1) < CALIB_ALERT:
        alerts.append(f"Cornere: intră {ccal['raport']:.0%} din cât promitem ({ccal['n']} selecții)")
    return {"generated_at": _fmt_day(now), "days": DAYS, "calibrare": cal, "piete": mk, "alerte": alerts,
            "bilete": bil, "cornere_calibrare": ccal, "motor": eng,
            "interventii": {"corectii": corr, "scoase": [m["label"] for m in mk if m["alerta"]]}}


# ------------------------------------------------------------------ intervenția (cerută 08.12)
CORR_MIN_N = 40      # selecții decontate pe piață înainte de orice corecție (11.12: de la 40, nu 100 — micșorarea spre 1 cu CORR_K ține loc de prudență)
CORR_K = 60.0        # câștiguri virtuale „exact cum promitem” (micșorare spre 1)
CORR_FLOOR = 0.85    # cel mult −15% din șansă


def corrections(conn: sqlite3.Connection, since: Optional[str] = None) -> Dict[str, float]:
    """Pe selecție (H1U15, HOME…): cât intră față de cât promitem pe biletele Robotului, micșorat spre 1; doar în jos, de la
    CORR_MIN_N selecții. Ce promite prea mult primește o șansă mai mică (și ajunge mai rar pe bilete); nu umflăm nimic."""
    from betpredict.builder.super_tickets import KIND, TICKETS_RESET_AT

    agg: Dict[str, List[float]] = defaultdict(lambda: [0, 0.0, 0.0])
    seen = set()
    for notes, tid in conn.execute("SELECT notes, id FROM ticket WHERE kind=? AND status!='replaced' AND created_at>=?",
                                   (KIND, since or TICKETS_RESET_AT)):
        try:
            lp = json.loads(notes or "{}").get("leg_p") or {}
        except ValueError:
            continue
        for mid, sel, res, odds in conn.execute("SELECT match_id, selection, result, odds FROM ticket_leg WHERE ticket_id=?", (tid,)):
            p = lp.get(f"{mid}|{sel}")
            y = leg_hit(res, odds)
            if p is None or y is None or (mid, sel) in seen:
                continue
            seen.add((mid, sel))
            a = agg[sel]
            a[0] += 1; a[1] += y; a[2] += float(p)  # noqa: E702
    out = {}
    for sel, (n, won, exp) in agg.items():
        if n < CORR_MIN_N or exp <= 0:
            continue
        f = (won + CORR_K) / (exp + CORR_K)
        if f < 1.0:
            out[sel] = round(max(CORR_FLOOR, f), 4)
    return out


def blocked_keys(conn: sqlite3.Connection, now: Optional[datetime] = None) -> set:
    """Piețele recomandate care pierd sigur la închiderea Superbet: tot intervalul de 90% sub ALERT_ROI (ies de pe bilete)."""
    out = set()
    for m in market_roi(conn, now or datetime.now(timezone.utc)):
        if m["alerta"]:
            k = m["key"]
            out.add(k if isinstance(k, str) else tuple(k))
    return out
