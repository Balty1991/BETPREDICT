"""Piețe noi, găsite singur: Robotul scanează zilnic toate piețele Superbet pe care le poate deconta (cheile Stil din
``supersocial.MARKETS`` și restul prin ``market_settle``: totaluri pe echipe, linii asiatice, handicapuri, combinații), pe cotele de închidere și rezultatele reale, doar meciuri de cluburi jucate ziua.

Pașii, cu reguli stricte (piețele alese doar după rezultatele recente pică de obicei după aceea):
1. **candidat → probă**: ≥ ``MIN_N`` selecții în ultimele ``WINDOW_DAYS`` zile, ROI ≥ ``MIN_ROI``, pe plus în ambele jumătăți
   ale perioadei și limita de jos a intervalului (Wilson 90%) peste ``MIN_LOW``;
2. **probă → activă**: abia după ce ține pasul pe meciurile de DUPĂ ce a fost găsită (≥ ``FWD_N`` selecții, ROI ≥ 0);
   numai piețele active intră în biletele Robotului (ca piețele recomandate, cu fereastra lor de cote);
3. **scoasă**: dacă în probă sau activă pierde peste ``DROP_ROI`` pe ≥ ``FWD_N`` selecții noi, sau pe toată perioada;
   ori dacă, după ``FWD_LONG_N`` selecții noi, e tot sub ``FWD_LONG_MIN`` (o piață intrată din noroc nu mai rămâne luni
   întregi pe bilete doar pentru că nu pierde destul de mult ca să fie scoasă).
Starea se ține în tabela ``rec_discovery``; scanarea rulează o dată pe zi."""

from __future__ import annotations

import math
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from betpredict.timeutil import canon_utc

WINDOW_DAYS = 60
BANDS: Tuple[Tuple[float, float], ...] = ((1.25, 1.45), (1.45, 1.65))  # cotele biletelor (≤ 1.65: marjă mică)
MIN_N = 150
MIN_ROI = 0.03
MIN_LOW = -0.03          # limita de jos a ROI-ului (din intervalul Wilson 90% al ratei de intrare)
FWD_N = 80
DROP_ROI = -0.06
FWD_LONG_N = 150
FWD_LONG_MIN = -0.015    # piețele noastre de bază la cote mici pierd ~−2,6%: una nouă trebuie să fie măcar la fel de bună
# Scoase de mână după verificare:
# - „H1U15” (14.12.2026): măsurătoarea neutră pe producție confirmă pierderea (−6,8% în banda 1,45–1,70, n=655;
#   −7,5% toate cotele, n=1.371).
# - „SB:Total goluri asiatice|Sub 3.75” (15.12.2026, valul Cerința 1): plusul ei era un artefact de decontare —
#   discovery arunca jumătățile (half_won/half_lost), iar 15,4% din meciuri au exact 4 goluri. La decontare asiatică
#   reală: ROI −6,6% pe n=461, CI95 [−11,6; −1,5], negativ în ambele jumătăți. (Cifra veche, +1,6%, era fără jumătăți.)
MANUAL_OFF: frozenset = frozenset({"H1U15", "SB:Total goluri asiatice|Sub 3.75"})
SKIP_PREFIX: tuple = ()  # cartonașele deblocate (14.12.2026): convenția Superbet verificată din regulament (galben=1, roșu=2, al doilea galben ignorat), iar ingest/cards.py numără la fel
Z90 = 1.645

# Doar colectare până la citirea din ianuarie 2027 (decizia Alin, 14.12.2026): cartonașele și handicapurile
# se măsoară și pot sta în probă, dar NU se promovează în active și nu intră în bilete.
# (Restaurat la 15.12.2026: blocul fusese șters accidental în 83941f61, dintr-o copie veche a fișierului.)
HOLD_KEYS = frozenset({"YC35", "YC45", "YCU45", "YCU55", "BOTH15", "HY15", "AY15", "HY25", "AY25"})


def _held(key: str) -> bool:
    if key in HOLD_KEYS:
        return True
    low = key.lower()
    return key.startswith("SB:") and ("handicap" in low or "cartonaș" in low or "cartonas" in low)


def _ensure(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS rec_discovery (
        key TEXT NOT NULL, band_lo REAL NOT NULL, band_hi REAL NOT NULL, status TEXT NOT NULL, since TEXT NOT NULL,
        n INTEGER, roi REAL, low REAL, fwd_n INTEGER, fwd_roi REAL, updated_at TEXT,
        PRIMARY KEY (key, band_lo))""")


def _wilson_low(h: int, n: int, z: float = Z90) -> float:
    if not n:
        return 0.0
    p = h / n
    d = 1 + z * z / n
    return (p + z * z / (2 * n) - z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d


def _day_club(league: Optional[str], kickoff: str) -> bool:
    from betpredict.builder.super_tickets import INTL, SHORT_FROM_HOUR_RO
    from zoneinfo import ZoneInfo

    if INTL.search(league or ""):
        return False
    try:
        h = datetime.fromisoformat(kickoff.replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Bucharest")).hour
    except ValueError:
        return False
    return h >= SHORT_FROM_HOUR_RO


# Rezultatul unei selecții ca (parte câștigată, parte rambursată) din miză — jumătățile asiatice contează fracționar.
# Până la 15.12.2026, settled_rows arunca half_won/half_lost/void, ceea ce umfla ROI-ul liniilor .25/.75 (cazul Sub 3,75).
_SHARES: Dict[str, Tuple[float, float]] = {
    "won": (1.0, 0.0), "lost": (0.0, 0.0), "half_won": (0.5, 0.5), "half_lost": (0.0, 0.5), "void": (0.0, 1.0),
}


def _shares(w: Any) -> Tuple[float, float]:
    """Normalizează al 4-lea element al unui rând: bool (formatul vechi) sau perechea de ponderi."""
    if w is True:
        return (1.0, 0.0)
    if w is False:
        return (0.0, 0.0)
    return (float(w[0]), float(w[1]))


def settled_rows(conn: sqlite3.Connection, now: datetime, days: int = WINDOW_DAYS) -> List[Tuple[str, str, float, Tuple[float, float]]]:
    """(cheie, kickoff, cota de închidere, (parte câștigată, parte rambursată)) pentru TOATE piețele Superbet decontabile, meciuri de cluburi ziua.

    Cheile: cele Stil (``supersocial.MARKETS``) acolo unde există, altfel cheia generală ``SB:piață|ieșire`` cu
    echipele înlocuite prin {H}/{A} (``market_settle``)."""
    from betpredict.builder import market_settle as MS
    from betpredict.experimental import supersocial as SS

    since = canon_utc((now - timedelta(days=days)).isoformat())
    too_old = canon_utc(now.isoformat())
    out: List[Tuple[str, str, float, bool]] = []
    try:
        cur = conn.cursor()
        cur.row_factory = sqlite3.Row
        matches = {r["id"]: r for r in cur.execute(
            """SELECT m.*, l.name AS league_name FROM match m LEFT JOIN league l ON l.id=m.league_id
               WHERE m.status='finished' AND m.ft_home IS NOT NULL AND m.kickoff_utc>=? AND m.kickoff_utc<?
                 AND m.id IN (SELECT DISTINCT match_id FROM sb_offer_close)""", (since, too_old))}
        prices: Dict[int, Dict[Tuple[str, str], float]] = {}
        for mid, mn, oc, price in conn.execute(
                """SELECT s.match_id, s.market_name, s.outcome, MAX(s.price) FROM sb_offer_close s JOIN match m ON m.id=s.match_id
                   WHERE m.status='finished' AND m.kickoff_utc>=? AND m.kickoff_utc<? GROUP BY s.match_id, s.market_name, s.outcome""",
                (since, too_old)):
            if price and mid in matches:
                prices.setdefault(mid, {})[(mn or "", oc or "")] = float(price)
    except sqlite3.OperationalError:
        return out
    for mid, pr in prices.items():
        r = matches[mid]
        if not _day_club(r["league_name"], r["kickoff_utc"]):
            continue
        t = MS.teams(pr, r["home_name"])
        md = MS.match_dict(r)
        for (mn, oc), price in pr.items():
            key = SS.MARKETS.get((mn, oc))
            if key:
                if key.startswith(SKIP_PREFIX):
                    continue
                try:
                    res = SS._settle_result(key, r, too_old)
                except (KeyError, TypeError, IndexError):
                    res = None
                sh = _SHARES.get(res) if isinstance(res, str) else None
            else:
                cmn, coc = MS.canon(mn, t), MS.canon(oc, t)
                key = MS.key_of(cmn, coc)
                try:
                    sh = MS.settle(cmn, coc, md)
                except Exception:  # noqa: BLE001 — o piață necunoscută nu se decontează
                    sh = None
            if sh is not None:
                out.append((key, r["kickoff_utc"], price, (float(sh[0]), float(sh[1]))))
    return out


def _agg(rows: List[Tuple[str, float, Any]]) -> Dict[str, Any]:
    n = len(rows)
    if not n:
        return {"n": 0, "roi": None, "low": None}
    h = sum(_shares(w)[0] for _, _, w in rows)
    ret = sum(_shares(w)[0] * p + _shares(w)[1] for _, p, w in rows)
    avg_price = sum(p for _, p, _ in rows) / n
    return {"n": n, "hits": h, "roi": ret / n - 1, "low": _wilson_low(h, n) * avg_price - 1}


def scan(conn: sqlite3.Connection, now: Optional[datetime] = None, rows=None) -> List[Dict[str, Any]]:
    """Statisticile fiecărei chei × fereastră de cote (toată perioada, cele două jumătăți)."""
    from betpredict.builder.super_tickets import REC

    now = now or datetime.now(timezone.utc)
    rows = rows if rows is not None else settled_rows(conn, now)
    rec_keys = {v[1] for v in REC.values() if v[0] == "ss"}
    by: Dict[Tuple[str, float, float], List[Tuple[str, float, Any]]] = {}
    for key, ko, price, sh in rows:
        if key in rec_keys:
            continue
        for lo, hi in BANDS:
            if lo <= price < hi:
                by.setdefault((key, lo, hi), []).append((ko, price, sh))
    out = []
    for (key, lo, hi), xs in by.items():
        xs.sort()
        mid = len(xs) // 2
        a, h1, h2 = _agg(xs), _agg(xs[:mid]), _agg(xs[mid:])
        out.append({"key": key, "lo": lo, "hi": hi, **a, "roi_h1": h1["roi"], "roi_h2": h2["roi"]})
    return out


def _is_candidate(s: Dict[str, Any]) -> bool:
    return (s["n"] >= MIN_N and (s["roi"] or -1) >= MIN_ROI and (s["roi_h1"] or -1) > 0 and (s["roi_h2"] or -1) > 0
            and (s["low"] or -1) >= MIN_LOW)


def update(conn: sqlite3.Connection, now: Optional[datetime] = None, rows=None) -> Dict[str, Any]:
    """Scanarea zilnică: candidați noi în probă, promovări în active, scoateri. Întoarce ce s-a schimbat."""
    now = now or datetime.now(timezone.utc)
    _ensure(conn)
    rows = rows if rows is not None else settled_rows(conn, now)
    stats = {(s["key"], s["lo"]): s for s in scan(conn, now, rows)}
    c2 = conn.cursor()
    c2.row_factory = sqlite3.Row
    state = {(r["key"], r["band_lo"]): dict(r) for r in c2.execute("SELECT * FROM rec_discovery")}
    stamp = canon_utc(now.isoformat())
    changes: Dict[str, List[str]] = {"proba": [], "activ": [], "scos": []}
    with conn:
        for k, s in stats.items():
            st = state.get(k)
            if st is None:
                if _is_candidate(s):
                    conn.execute("INSERT INTO rec_discovery (key, band_lo, band_hi, status, since, n, roi, low, fwd_n, fwd_roi, updated_at) "
                                 "VALUES (?,?,?,?,?,?,?,?,0,NULL,?)", (s["key"], s["lo"], s["hi"], "proba", stamp, s["n"], s["roi"], s["low"], stamp))
                    changes["proba"].append(f"{s['key']}@{s['lo']:.2f}")
                continue
            if st["status"] == "scos":
                continue
            fwd = _agg([(ko, p, w) for key, ko, p, w in rows if key == st["key"] and st["band_lo"] <= p < st["band_hi"] and ko >= st["since"]])
            status = st["status"]
            if (st["key"] in MANUAL_OFF or fwd["n"] >= FWD_N and (fwd["roi"] or 0) < DROP_ROI
                    or fwd["n"] >= FWD_LONG_N and (fwd["roi"] or 0) < FWD_LONG_MIN or s["n"] >= MIN_N and (s["roi"] or 0) < MIN_LOW):
                status = "scos"
            elif status == "proba" and fwd["n"] >= FWD_N and (fwd["roi"] or -1) >= 0 and (s["roi"] or -1) >= 0:
                status = "activ"
            if status == "activ" and _held(st["key"]):
                status = "proba"
            if status != st["status"]:
                changes[status].append(f"{st['key']}@{st['band_lo']:.2f}")
            conn.execute("UPDATE rec_discovery SET status=?, n=?, roi=?, low=?, fwd_n=?, fwd_roi=?, updated_at=? WHERE key=? AND band_lo=?",
                         (status, s["n"], s["roi"], s["low"], fwd["n"], fwd["roi"], stamp, st["key"], st["band_lo"]))
        for (key, lo), st in state.items():  # scoase de mână, chiar dacă n-au selecții în fereastra de acum
            if key in MANUAL_OFF and st["status"] != "scos" and (key, lo) not in stats:
                conn.execute("UPDATE rec_discovery SET status='scos', updated_at=? WHERE key=? AND band_lo=?", (stamp, key, lo))
                changes["scos"].append(f"{key}@{lo:.2f}")
    return changes


def update_daily(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Optional[Dict[str, Any]]:
    """O singură scanare pe zi (ora României)."""
    from betpredict.store import repo
    from betpredict.timeutil import ro_today

    now = now or datetime.now(timezone.utc)
    flag = f"discovery.day.{ro_today(now).isoformat()}"
    if repo.get_state(conn, flag):
        return None
    out = update(conn, now)
    repo.set_state(conn, flag, canon_utc(now.isoformat()))
    return out


def active_sb(conn: sqlite3.Connection) -> Dict[str, Tuple[float, float]]:
    """Piețele generale (cheie ``SB:…``) active: cheie → (cotă min, cotă max)."""
    try:
        return {k: (float(lo), float(hi)) for k, lo, hi in conn.execute(
            "SELECT key, band_lo, band_hi FROM rec_discovery WHERE status='activ' AND key LIKE 'SB:%'") if k not in MANUAL_OFF and not _held(k)}
    except sqlite3.OperationalError:
        return {}


def active_specs(conn: sqlite3.Connection) -> Dict[Tuple[str, str], tuple]:
    """Piețele active, în forma ``REC``: (piață Superbet, ieșire) → ("ss", cheie, cotă min, cotă max, ROI asumat 0)."""
    from betpredict.experimental import supersocial as SS

    try:
        act = conn.execute("SELECT key, band_lo, band_hi FROM rec_discovery WHERE status='activ'").fetchall()
    except sqlite3.OperationalError:
        return {}
    out: Dict[Tuple[str, str], tuple] = {}
    for key, lo, hi in act:
        if key in MANUAL_OFF or _held(key):
            continue
        for mo, k in SS.MARKETS.items():
            if k == key and mo not in out:
                out[mo] = ("ss", key, float(lo), float(hi), 0.0)
    return out


def doc(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    """Pentru UI: piețele găsite (probă / active / scoase), cu cifrele lor."""
    from betpredict.experimental import supersocial as SS

    try:
        c2 = conn.cursor()
        c2.row_factory = sqlite3.Row
        rows = c2.execute("SELECT * FROM rec_discovery ORDER BY CASE status WHEN 'activ' THEN 0 WHEN 'proba' THEN 1 ELSE 2 END, roi DESC").fetchall()
    except sqlite3.OperationalError:
        return []
    out = []
    for r in rows:
        d = dict(r)
        try:
            if d["key"].startswith("SB:"):
                from betpredict.builder.market_settle import label as sb_label

                d["label"] = sb_label(d["key"])
            else:
                d["label"] = SS.label(d["key"])
        except Exception:  # noqa: BLE001
            d["label"] = d["key"]
        out.append(d)
    return out
