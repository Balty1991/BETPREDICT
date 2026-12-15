"""Logare prospectivă (doar măsurare): favoritele în deplasare în Süper Lig, la prețuri Superbet.

Regula înghețată din cercetarea val-200 (``ext-turcia``): în meciurile din Trendyol Süper Lig unde
oaspetele e favorit la Superbet (cota AWAY < cota HOME și cota AWAY < 2,10), selecția AWAY a bătut
prețul pe arhiva Pinnacle (+12,6%, pozitivă în toate cele 7 sezoane) — dar transferul la marja
Superbet e nedovedit. De aceea: ZERO mize, ZERO impact pe bilete (builderul nu e atins); doar logăm
selecția la fiecare rulare, o decontăm la final și publicăm bilanțul în ``api/turcia_watch.json``.

Ce se înregistrează per selecție: cotele Superbet 1X2 (piața „Final” din ``sb_offer``), probabilitatea
no-vig AWAY din cele trei cote, cota Pinnacle AWAY din ``odds_alt`` (dacă predicția zilei o are) și
dacă oaspetele e un club big-3 (Fenerbahçe, Galatasaray, Beșiktaș — citire secundară pre-declarată).

Citirea (înghețată): la n≥200 de selecții decontate; promovare doar cu ROI > 0, limita de jos CI95
> −10% și ROI pozitiv în ambele jumătăți; închidere la ROI ≤ −5%. Decontarea urmează convențiile din
``betpredict.settle`` (amânat: regulă de 48 h; anulat: void imediat; fără rezultat după 7 zile: void).
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
import unicodedata
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

MAX_AWAY_ODDS = 2.10          # exclusiv: cota oaspetelui < 2,10 (banda înghețată [1,00, 2,10))
READ_N = 200                  # citirea se face la cel puțin 200 de selecții decontate
PROMOTE_CI_LOW = -0.10        # limita de jos a CI95 a ROI-ului trebuie să fie peste −10%
CLOSE_ROI = -0.05             # la n≥200, ROI ≤ −5% închide unghiul
BIG3 = ("fenerbahce", "galatasaray", "besiktas")
_PENDING_STATUSES = ("notstarted", "upcoming", "scheduled", "not_started", "tbd", "")


def _norm(text: Optional[str]) -> str:
    """Minuscul, fără diacritice, spații unice: „Süper Lig” → „super lig”, „Beșiktaș” → „besiktas”."""
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", t.lower()).strip()


def is_super_lig(league_name: Optional[str]) -> bool:
    """Liga Turciei, robust la sponsor/diacritice, fără fals-pozitive pe alte „Super League”.

    Prinde: „Trendyol Super Lig” (numele real din baza de producție), „Süper Lig”, „Turkish Super Lig”.
    Respinge: „Stoiximan Super League” (Grecia), „Chinese Super League”, „Superliga” (Danemarca/România),
    „Ziraat Turkiye Kupasi” (cupa Turciei — nu conține „super lig”).
    """
    n = _norm(league_name)
    if not re.search(r"\bsuper\s+lig\b", n):
        return False
    return "trendyol" in n or "turk" in n or n == "super lig"


def is_big3(team_name: Optional[str]) -> bool:
    n = _norm(team_name)
    return any(b in n for b in BIG3)


def is_away_favorite(odds_home: Optional[float], odds_away: Optional[float]) -> bool:
    """Regula înghețată: oaspetele e favorit (cotă mai mică decât a gazdei) și cota lui e sub 2,10."""
    if not odds_home or not odds_away:
        return False
    return 1.0 < odds_away < MAX_AWAY_ODDS and odds_away < odds_home


def no_vig_away(odds_home: Optional[float], odds_draw: Optional[float],
                odds_away: Optional[float]) -> Optional[float]:
    """Probabilitatea no-vig a oaspetelui din cele trei cote 1X2 (împărțire proporțională)."""
    if not odds_home or not odds_draw or not odds_away:
        return None
    if min(odds_home, odds_draw, odds_away) <= 1.0:
        return None
    inv_h, inv_d, inv_a = 1.0 / odds_home, 1.0 / odds_draw, 1.0 / odds_away
    return inv_a / (inv_h + inv_d + inv_a)


def _ensure(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS turcia_watch (
        match_id INTEGER PRIMARY KEY,
        kickoff_utc TEXT, home TEXT, away TEXT, league TEXT,
        odds_home REAL, odds_draw REAL, odds_away REAL,
        p_novig_away REAL, odds_pinnacle_away REAL, big3_away INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        ft_home INTEGER, ft_away INTEGER, profit_1u REAL,
        logged_at TEXT, settled_at TEXT)""")


def _pinnacle_away(conn: sqlite3.Connection, match_id: int) -> Optional[float]:
    """Cota Pinnacle AWAY din ``odds_alt`` al celei mai recente predicții 1X2 AWAY a meciului."""
    for (reasons_json,) in conn.execute(
            "SELECT reasons_json FROM prediction WHERE match_id=? AND market='1x2' AND selection='AWAY' "
            "ORDER BY id DESC", (match_id,)):
        try:
            extra = json.loads(reasons_json or "{}")
        except ValueError:
            continue
        pin = (extra.get("odds_alt") or {}).get("pinnacle")
        if pin and float(pin) > 1.0:
            return float(pin)
    return None


def collect(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, int]:
    """Înregistrează selecțiile eligibile din oferta curentă (``sb_offer``, piața „Final”).

    Idempotent pe ``match_id`` (INSERT OR IGNORE): prima cotă văzută rămâne — regula se ia „la generare”.
    Prinde doar meciuri nejucate (start în viitor, status de așteptare).
    """
    from betpredict.timeutil import canon_utc

    _ensure(conn)
    now = now or datetime.now(timezone.utc)
    now_iso = canon_utc(now.isoformat())
    q = ",".join("?" for _ in _PENDING_STATUSES)
    rows = conn.execute(
        f"""SELECT m.id, m.kickoff_utc, m.home_name, m.away_name, l.name AS league_name,
                   MAX(CASE WHEN o.outcome='1' THEN o.price END) AS oh,
                   MAX(CASE WHEN o.outcome='X' THEN o.price END) AS od,
                   MAX(CASE WHEN o.outcome='2' THEN o.price END) AS oa
            FROM match m JOIN league l ON l.id = m.league_id
            JOIN sb_offer o ON o.match_id = m.id AND o.market_name = 'Final'
            WHERE m.kickoff_utc > ? AND lower(COALESCE(m.status, '')) IN ({q})
            GROUP BY m.id""",
        (now_iso, *_PENDING_STATUSES)).fetchall()
    added = 0
    with conn:
        for r in rows:
            mid, kickoff, home, away, league = r[0], r[1], r[2], r[3], r[4]
            oh, od, oa = r[5], r[6], r[7]
            if not is_super_lig(league) or not is_away_favorite(oh, oa):
                continue
            p_novig = no_vig_away(oh, od, oa)
            if p_novig is None:
                continue
            cur = conn.execute(
                """INSERT OR IGNORE INTO turcia_watch
                   (match_id, kickoff_utc, home, away, league, odds_home, odds_draw, odds_away,
                    p_novig_away, odds_pinnacle_away, big3_away, status, logged_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?)""",
                (mid, kickoff, home, away, league, oh, od, oa, p_novig,
                 _pinnacle_away(conn, mid), 1 if is_big3(away) else 0, now_iso))
            added += cur.rowcount
    return {"colectate": added}


def settle(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, int]:
    """Decontează selecțiile în așteptare, cu aceleași convenții ca ``betpredict.settle``."""
    from betpredict.ingest.normalize import VOID_STATUSES
    from betpredict.settle import STALE_VOID_DAYS, WAIT_STATUSES, looks_final, regulation_score, wait_or_void
    from betpredict.timeutil import canon_utc

    _ensure(conn)
    now = now or datetime.now(timezone.utc)
    stamp = canon_utc(now.isoformat())
    done = 0
    pending = [r[0] for r in conn.execute("SELECT match_id FROM turcia_watch WHERE status='pending'")]
    with conn:
        for mid in pending:
            m = conn.execute("SELECT status, ft_home, ft_away, kickoff_utc, raw_json FROM match WHERE id=?",
                             (mid,)).fetchone()
            if m is None:
                continue
            status = (m[0] or "").lower()
            result: Optional[str] = None
            if status in VOID_STATUSES and status not in WAIT_STATUSES:
                result = "void"
            elif looks_final(status, m[1], m[2], m[3], now):
                hs, aw = regulation_score(m[1], m[2], status, m[4])
                if hs is not None and aw is not None:
                    result = "won" if aw > hs else "lost"
            elif status in WAIT_STATUSES:
                result = wait_or_void(status, m[3], now)  # None cât e în fereastra de 48 h
            if result is None and m[3]:
                try:
                    ko = datetime.fromisoformat(m[3].replace("Z", "+00:00"))
                except ValueError:
                    ko = None
                if ko is not None and (now - (ko if ko.tzinfo else ko.replace(tzinfo=timezone.utc))).days >= STALE_VOID_DAYS:
                    result = "void"  # fără rezultat după 7 zile, ca în settle
            if result is None:
                continue
            odds_away = conn.execute("SELECT odds_away FROM turcia_watch WHERE match_id=?", (mid,)).fetchone()[0]
            profit = (odds_away - 1.0) if result == "won" else (-1.0 if result == "lost" else 0.0)
            conn.execute(
                "UPDATE turcia_watch SET status=?, ft_home=?, ft_away=?, profit_1u=?, settled_at=? WHERE match_id=?",
                (result, m[1], m[2], profit, stamp, mid))
            done += 1
    return {"decontate": done}


def track(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, int]:
    """Colectare + decontare, la fiecare rulare a pipeline-ului. Nu atinge niciun bilet."""
    out = collect(conn, now)
    out.update(settle(conn, now))
    return out


def _agg(profits: List[float]) -> Dict[str, Any]:
    """ROI plat 1u + CI95 (aproximare normală pe profitul per selecție, ca în cercetări)."""
    n = len(profits)
    if not n:
        return {"n": 0, "roi": None, "ci95": [None, None]}
    mean = sum(profits) / n
    if n > 1:
        sd = math.sqrt(sum((x - mean) ** 2 for x in profits) / (n - 1))
        half = 1.96 * sd / math.sqrt(n)
    else:
        half = 0.0
    return {"n": n, "roi": round(mean, 4), "ci95": [round(mean - half, 4), round(mean + half, 4)]}


def _split_halves(profits: List[float]) -> List[Dict[str, Any]]:
    """Jumătățile ferestrei, cronologic (prima jumătate primește selecția în plus la n impar)."""
    mid = (len(profits) + 1) // 2
    return [_agg(profits[:mid]), _agg(profits[mid:])]


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Bilanțul pentru ``api/turcia_watch.json``: total, jumătăți, citirea secundară big-3, în joc."""
    from betpredict.timeutil import canon_utc

    _ensure(conn)
    cols = ("match_id", "kickoff_utc", "home", "away", "league", "odds_home", "odds_draw", "odds_away",
            "p_novig_away", "odds_pinnacle_away", "big3_away", "status", "ft_home", "ft_away", "profit_1u")
    rows = [dict(zip(cols, r)) for r in conn.execute(
        f"SELECT {', '.join(cols)} FROM turcia_watch ORDER BY kickoff_utc, match_id")]
    settled = [r for r in rows if r["status"] in ("won", "lost")]
    profits = [float(r["profit_1u"]) for r in settled]
    total = _agg(profits)
    halves = _split_halves(profits)
    big3 = _agg([float(r["profit_1u"]) for r in settled if r["big3_away"]])
    n = total["n"]
    gata = n >= READ_N
    promovare = inchidere = None
    if gata and total["roi"] is not None:
        promovare = bool(total["roi"] > 0 and (total["ci95"][0] or -1) > PROMOTE_CI_LOW
                         and all((h["roi"] or -1) > 0 for h in halves))
        inchidere = bool(total["roi"] <= CLOSE_ROI)

    def pub(r: Dict[str, Any]) -> Dict[str, Any]:
        return {"match_id": r["match_id"], "kickoff": r["kickoff_utc"], "home": r["home"], "away": r["away"],
                "odds_home": r["odds_home"], "odds_draw": r["odds_draw"], "odds_away": r["odds_away"],
                "p_novig_away": round(r["p_novig_away"], 4) if r["p_novig_away"] is not None else None,
                "odds_pinnacle_away": r["odds_pinnacle_away"], "big3_away": bool(r["big3_away"]),
                "status": r["status"], "score": (f"{r['ft_home']}-{r['ft_away']}"
                                                 if r["ft_home"] is not None and r["ft_away"] is not None else None),
                "profit_1u": r["profit_1u"]}

    return {
        "schema": "betpredict.turcia_watch.v1",
        "generat": canon_utc((now or datetime.now(timezone.utc)).isoformat()),
        "regula": "Süper Lig: selecția AWAY când oaspetele e favorit la Superbet (cotă AWAY < cotă HOME și < 2,10); "
                  "doar logare prospectivă, fără mize și fără impact pe bilete.",
        "citire": {"n_necesar": READ_N, "n_decontate": n, "gata": gata,
                   "prag_promovare": "ROI > 0, CI95 jos > −10%, ambele jumătăți pozitive",
                   "promovare": promovare, "inchidere": inchidere},
        "total": {**total, "castigate": sum(1 for r in settled if r["status"] == "won"),
                  "pierdute": sum(1 for r in settled if r["status"] == "lost"),
                  "asteptate_no_vig": round(sum(r["p_novig_away"] or 0.0 for r in settled), 2)},
        "jumatati": halves,
        "big3_oaspete": big3,
        "void": sum(1 for r in rows if r["status"] == "void"),
        "in_joc": [pub(r) for r in rows if r["status"] == "pending"],
        "decontate_recent": [pub(r) for r in reversed(settled[-20:])],
    }
