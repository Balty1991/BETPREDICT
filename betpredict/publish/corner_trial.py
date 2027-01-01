"""Modelul de cornere, pe probă (aprobat de Alin, 2.01.2027). Nu intră pe bilete: doar își notează alegerile și rezultatele.

O dată pe zi ``corner_model`` spune câte cornere se așteaptă la meciurile următoare. La fiecare rulare, diferența față de linia Superbet
mută puțin șansa de la „Total cornere” (un sfert dintr-un punct de logit la fiecare corner) și se notează cea mai bine plătită selecție la
cota 1,30–1,50, dacă 1 leu valorează măcar 0,97. Alegerea îngheață la start. Alături se ține ce s-ar fi ales pe aceleași meciuri doar
după cotă: asta arată dacă modelul aduce ceva.

Refăcut cu codul de aici pe 13.11–31.12.2026, cu model antrenat doar pe ce era înainte de 13.11: 1.237 de alegeri, au ieșit 71,3% la
cota 1,38; 1 leu a adus 0,984 ± 0,018, exact cât alegerea doar după cotă pe aceleași meciuri (0,984). Prima socoteală, 1,003, sărea peste
primele două zile. Avantajul modelului NU e dovedit: de aceea e probă."""
from __future__ import annotations

import math
import sqlite3
import statistics
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from betpredict.timeutil import canon_utc, ro_date_of

ODDS = (1.30, 1.50)
QMIN = 0.97
W = 0.25              # cât contează modelul față de cotă
CAP = 3.0             # diferența maximă crezută, în cornere
SHIFT, SHIFT_N = 0.275, 50   # modelul așteaptă constant puțin mai multe cornere decât linia; după 50 de meciuri se ia mediana lor
MAX_AGE_H, MU_MAX_H = 48, 60
REFRESH_H = 20        # o dată pe zi ajunge
MIN_DONE, FULL = 60, 600     # de la câte se arată rezultatul și la câte tragem concluzia
MARKET = "Total cornere"


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS corner_expect (match_id INTEGER PRIMARY KEY, mu REAL NOT NULL, at TEXT NOT NULL)")
    conn.execute("""CREATE TABLE IF NOT EXISTS corner_trial (match_id INTEGER PRIMARY KEY, day TEXT NOT NULL, kickoff_utc TEXT NOT NULL, mu REAL NOT NULL, diff REAL NOT NULL,
                    key TEXT, odds REAL, p REAL, key0 TEXT, odds0 REAL, updated_at TEXT NOT NULL, result TEXT, result0 TEXT)""")


def refresh(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Optional[int]:
    """Numărul de cornere așteptat la meciurile următoare; rulează o dată pe zi (~10 secunde)."""
    from betpredict.model.corner_model import expected

    now = now or datetime.now(timezone.utc)  # rularea reală nu trimite ora
    ensure(conn)
    if conn.execute("SELECT 1 FROM corner_expect WHERE at>? LIMIT 1", (canon_utc((now - timedelta(hours=REFRESH_H)).isoformat()),)).fetchone():
        return None
    mu, iso = expected(conn, now), canon_utc(now.isoformat())
    with conn:
        conn.executemany("INSERT OR REPLACE INTO corner_expect VALUES (?,?,?)", [(m, x, iso) for m, x in mu.items()])
        conn.execute("DELETE FROM corner_expect WHERE at<?", (canon_utc((now - timedelta(days=10)).isoformat()),))
    return len(mu)


def fair_over(over: float, under: float) -> float:
    """Șansa la „Peste” fără marjă (metoda puterii)."""
    lo, hi = 0.3, 3.0
    for _ in range(45):
        k = (lo + hi) / 2
        lo, hi = (k, hi) if over ** -k + under ** -k > 1 else (lo, k)
    return over ** -hi


def lines(offer: Dict[Tuple[str, str], float]) -> List[Tuple[float, float, float, float]]:
    """(linie, cotă peste, cotă sub, șansa corectă la peste), doar liniile cu jumătăți și cu ambele cote."""
    out = []
    for (mn, oc), x in offer.items():
        if mn != MARKET or not oc.startswith("Peste ") or not oc.endswith(".5"):
            continue
        u = offer.get((mn, "Sub " + oc[6:]))
        if u and x > 1 and u > 1 and 0.12 < (p := fair_over(x, u)) < 0.88:
            out.append((float(oc[6:]), x, u, p))
    return sorted(out)


def market_mean(ls: List[Tuple[float, float, float, float]]) -> float:
    """Câte cornere așteaptă Superbet, din linia cea mai apropiată de 50%."""
    ln, _, _, p = min(ls, key=lambda x: abs(x[3] - .5))
    return ln + (p - .5) * 6


def choose(ls: List[Tuple[float, float, float, float]], d: float, w: float = W) -> Optional[Dict[str, Any]]:
    """Selecția cu cea mai mare valoare după ce modelul (``d`` = cornere în plus față de linie) a mutat șansele."""
    from betpredict.builder.market_settle import key_of

    best = None
    for ln, o, u, p in ls:
        for side, odd, p0, s in (("Peste", o, p, 1), ("Sub", u, 1 - p, -1)):
            if not ODDS[0] <= odd < ODDS[1]:
                continue
            q = 1 / (1 + math.exp(-(math.log(p0 / (1 - p0)) + w * s * d)))
            if best is None or q * odd > best["q"]:
                best = {"key": key_of(MARKET, f"{side} {ln:g}"), "odds": odd, "p": round(q, 4), "q": q * odd}
    return best


def update(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, int]:
    from betpredict.builder.claude_markets import current_offer

    now = now or datetime.now(timezone.utc)
    ensure(conn)
    ago = lambda h: canon_utc((now - timedelta(hours=h)).isoformat())  # noqa: E731
    iso = ago(0)
    past = [r[0] for r in conn.execute("SELECT diff FROM corner_trial WHERE kickoff_utc<=? ORDER BY kickoff_utc DESC LIMIT 1500", (iso,))]
    shift, n = statistics.median(past) if len(past) >= SHIFT_N else SHIFT, 0
    for mid, ko, mu in conn.execute("""SELECT m.id, m.kickoff_utc, e.mu FROM match m JOIN corner_expect e ON e.match_id=m.id WHERE m.kickoff_utc>? AND m.kickoff_utc<=? AND e.at>=?
                                       AND m.id IN (SELECT match_id FROM sb_offer GROUP BY match_id HAVING MAX(observed_at)>=?)""",
                                    (iso, ago(-168), ago(MU_MAX_H), ago(MAX_AGE_H))).fetchall():
        ls = lines(current_offer(conn, mid))
        if not ls:
            continue
        diff = mu - market_mean(ls)
        a, b = choose(ls, max(-CAP, min(CAP, diff - shift))), choose(ls, 0.0)
        a, b = (a, b) if a and a["q"] >= QMIN else ({}, {})
        conn.execute("""INSERT OR REPLACE INTO corner_trial (match_id, day, kickoff_utc, mu, diff, key, odds, p, key0, odds0, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                     (mid, str(ro_date_of(ko)), ko, mu, round(diff, 3), a.get("key"), a.get("odds"), a.get("p"), b.get("key"), b.get("odds"), iso))
        n += 1
    done = settle(conn, now)
    conn.commit()
    return {"matches": n, "settled": done}


def settle(conn: sqlite3.Connection, now: datetime) -> int:
    from betpredict.ingest.corners import ensure as ensure_corners
    from betpredict.settle import leg_result_from_match

    ensure_corners(conn)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    n = 0
    for mid, k, k0 in conn.execute("SELECT match_id, key, key0 FROM corner_trial WHERE result IS NULL AND key IS NOT NULL AND kickoff_utc<? AND kickoff_utc>=?",
                                   (canon_utc(now.isoformat()), canon_utc((now - timedelta(days=14)).isoformat()))).fetchall():
        m = cur.execute("SELECT * FROM match WHERE id=?", (mid,)).fetchone()
        res, res0 = (leg_result_from_match("sb|0", x, m, now) if m else None for x in (k, k0))
        if res and res0:
            conn.execute("UPDATE corner_trial SET result=?, result0=? WHERE match_id=?", (res, res0, mid))
            n += 1
    return n


def _agg(rows: List[Tuple[float, str]]) -> Dict[str, Any]:
    rows = [(o, r) for o, r in rows if r in ("won", "lost")]
    n = len(rows)
    back = [o * (r == "won") for o, r in rows]
    return {"n": n, "won": sum(r == "won" for _, r in rows), "odds": round(sum(o for o, _ in rows) / n, 3) if n else None,
            "back": round(sum(back) / n, 4) if n else None, "se": round(statistics.stdev(back) / math.sqrt(n), 4) if n > 1 else None}


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """api/stats/corner_trial.json: cât a mers proba până acum, față de alegerea doar după cotă."""
    ensure(conn)
    iso = canon_utc((now or datetime.now(timezone.utc)).isoformat())
    rows = conn.execute("SELECT odds, result, odds0, result0 FROM corner_trial WHERE result IS NOT NULL").fetchall()
    first, wait = conn.execute("SELECT MIN(day), SUM(result IS NULL AND kickoff_utc>?) FROM corner_trial WHERE key IS NOT NULL", (iso,)).fetchone()
    return {"schema": "betpredict.corner_trial.v1", "generated_at": iso, "since": first, "min": MIN_DONE, "full": FULL, "waiting": int(wait or 0),
            "model": _agg([(r[0], r[1]) for r in rows]), "plain": _agg([(r[2], r[3]) for r in rows])}


def publish(conn: sqlite3.Connection, out_root: Path) -> None:
    from betpredict.publish.day import write_json

    write_json(Path(out_root) / "api" / "stats" / "corner_trial.json", doc(conn))
