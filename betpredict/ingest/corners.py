"""Cornere din BSD (/events/{id}/stats/: stats.home/away.corner_kicks, stats.first_half.home/away.corner_kicks).

Folosite la decontarea piețelor de cornere (total + prima repriză) și ca istoric pentru modelul de cornere.
Prioritate: meciurile terminate recent / cu selecții de cornere în așteptare, apoi completare (backfill) sezon curent.
Același răspuns aduce și xG-ul, șuturile pe poartă și ocaziile mari (28.12.2026): xG-ul merge în ``match.xg_home/xg_away``, restul
în ``match_stats``. La meciurile noi nu costă nicio cerere în plus; istoricul se completează din ce rămâne din ``backfill``.
Citirile eșuate se reîncearcă la 6 ore (fereastra ``recent``). Când BSD nu dă cornere deloc pentru un meci anume
(deși liga are acoperire la alte meciuri), calea de reparare e ``MANUAL_CORNERS`` de mai jos: valoarea reală,
verificată din surse externe, se scrie acolo și ``apply_manual`` o aplică la fiecare colectare și decontare —
înainte de anularea „fără date” de la 72 h din ``settle.void_no_data_legs``."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

from betpredict.timeutil import canon_utc

FETCH = """CREATE TABLE IF NOT EXISTS corner_fetch (match_id INTEGER PRIMARY KEY, fetched_at TEXT NOT NULL, ok INTEGER NOT NULL)"""
BACKFILL_FROM = "2025-07-01"  # 25.10: și sezonul trecut (cornere R1 aveau doar ~3.8k meciuri)

# Corecții manuale de cornere: meciuri la care BSD nu livrează deloc corner_kicks în /stats/ (răspuns valid, fără
# statistica de cornere), deși meciul e terminat cu scor. Fără corecție, selecțiile cu cornere rămân nedecontate
# până la anularea „fără date” de la 72 h — care ar fi și greșită când rezultatul real e cunoscut. Valorile se
# verifică din surse externe independente ÎNAINTE de a fi scrise aici și se aplică la fiecare rulare (colectare
# + decontare), peste ce e în baza de date, ca re-rulările să nu le piardă. match_id BSD → (cornere gazde, oaspeți).
MANUAL_CORNERS: Dict[int, Tuple[int, int]] = {
    # Wealdstone – Barrow AFC (National League, 20.12.2026, 1–1): BSD fără cornere; total real 9 (6–3),
    # confirmat concordant din 4 surse la 22.12.2026: ScoreBat, FootballFallout, Sportmonks (via matchpal.io), notbet.
    588374: (6, 3),
}


def apply_manual(conn: sqlite3.Connection, now: Optional[datetime] = None) -> int:
    """Scrie în ``match`` cornerele din ``MANUAL_CORNERS`` (doar unde diferă de ce e salvat). Întoarce câte meciuri a corectat.
    Marchează și ``corner_fetch`` ca rezolvat, ca ligile corectate manual să nu pară „oarbe” și colectarea să nu reîncerce degeaba."""
    ensure(conn)
    now = now or datetime.now(timezone.utc)
    n = 0
    with conn:
        for mid, (h, a) in MANUAL_CORNERS.items():
            row = conn.execute("SELECT corners_home, corners_away FROM match WHERE id=?", (mid,)).fetchone()
            if row is None:
                continue
            if (row[0], row[1]) != (h, a):
                conn.execute("UPDATE match SET corners_home=?, corners_away=? WHERE id=?", (h, a, mid))
                n += 1
            conn.execute("INSERT INTO corner_fetch (match_id, fetched_at, ok) VALUES (?,?,1) ON CONFLICT(match_id) DO UPDATE SET fetched_at=excluded.fetched_at, ok=1",
                         (mid, canon_utc(now.isoformat())))
    return n


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute(FETCH)
    if "xg" not in {r[1] for r in conn.execute("PRAGMA table_info(corner_fetch)")}:
        conn.execute("ALTER TABLE corner_fetch ADD COLUMN xg INTEGER")  # 1 = are xG, 0 = cerut, fără xG, NULL = încă necerut
    cols = {r[1] for r in conn.execute("PRAGMA table_info(match)")}
    for c in ("corners_ht_home", "corners_ht_away"):
        if c not in cols:
            conn.execute(f"ALTER TABLE match ADD COLUMN {c} INTEGER")


def parse(js: Any):
    st = (js or {}).get("stats") if isinstance(js, dict) else None
    if not isinstance(st, dict):
        return None
    ck = lambda d, s: (d.get(s) or {}).get("corner_kicks") if isinstance(d, dict) else None  # noqa: E731
    h, a = ck(st, "home"), ck(st, "away")
    if h is None or a is None:
        return None
    fh = st.get("first_half") or {}
    return int(h), int(a), (None if ck(fh, "home") is None else int(ck(fh, "home"))), (None if ck(fh, "away") is None else int(ck(fh, "away")))


STAT_KEYS = ("shots_on_target", "total_shots", "big_chances")


def _num(x: Any) -> Optional[float]:
    x = x.get("value") if isinstance(x, dict) else x
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) else None


def parse_shots(js: Any) -> Dict[str, Dict[str, float]]:
    """{"home": {"xg": 1.19, "shots_on_target": 6, …}, "away": …}; gol dacă lipsește o echipă. xG-ul estimat (fără șuturi reale) nu se ia."""
    st = (js or {}).get("stats") if isinstance(js, dict) else None
    out: Dict[str, Dict[str, float]] = {}
    for side in ("home", "away"):
        d = st.get(side) if isinstance(st, dict) else None
        if not isinstance(d, dict):
            return {}
        x = d.get("xg") if isinstance(d.get("xg"), dict) else {}
        xg = None if x.get("estimated") else _num(d.get("expected_goals"))
        if xg is None and not x.get("estimated"):
            xg = _num(x.get("actual"))
        out[side] = {k: v for k, v in (("xg", xg), *((k, _num(d.get(k))) for k in STAT_KEYS)) if v is not None}
    return out


def save_shots(conn: sqlite3.Connection, mid: int, js: Any) -> int:
    s = parse_shots(js)
    if not s:
        return 0
    conn.executemany("INSERT INTO match_stats (match_id, team_side, key, value) VALUES (?,?,?,?) ON CONFLICT(match_id, team_side, key) "
                     "DO UPDATE SET value=excluded.value", [(mid, side, k, v) for side, d in s.items() for k, v in d.items() if k != "xg"])
    if "xg" not in s["home"] or "xg" not in s["away"]:
        return 0
    conn.execute("UPDATE match SET xg_home=?, xg_away=? WHERE id=?", (s["home"]["xg"], s["away"]["xg"], mid))
    return 1


def collect(conn: sqlite3.Connection, client, recent_days: int = 3, backfill: int = 300, now: Optional[datetime] = None) -> Dict[str, int]:
    ensure(conn)
    apply_manual(conn, now)
    now = now or datetime.now(timezone.utc)
    lo = canon_utc((now - timedelta(days=recent_days)).isoformat())
    retry = canon_utc((now - timedelta(hours=6)).isoformat())
    recent = [r[0] for r in conn.execute(
        """SELECT m.id FROM match m LEFT JOIN corner_fetch f ON f.match_id=m.id
           WHERE m.status='finished' AND m.corners_home IS NULL AND m.kickoff_utc >= ?
             AND (f.match_id IS NULL OR (f.ok=0 AND f.fetched_at < ?)) ORDER BY m.kickoff_utc DESC""", (lo, retry))]
    old = [r[0] for r in conn.execute(
        """SELECT m.id FROM match m LEFT JOIN corner_fetch f ON f.match_id=m.id
           WHERE m.status='finished' AND (m.corners_home IS NULL OR m.corners_ht_home IS NULL) AND m.kickoff_utc >= ? AND m.kickoff_utc < ?
             AND f.match_id IS NULL
           ORDER BY m.kickoff_utc DESC LIMIT ?""", (BACKFILL_FROM, lo, backfill))]
    # istoricul de xG: meciurile cu cornere deja citite, cele mai noi întâi; sare peste cele la care BSD spune că nu are xG
    seen = set(recent) | set(old)
    past = [r[0] for r in conn.execute(
        """SELECT m.id FROM match m JOIN corner_fetch f ON f.match_id=m.id
           WHERE m.status='finished' AND f.xg IS NULL AND m.kickoff_utc >= ? AND m.kickoff_utc < ?
             AND (m.raw_json IS NULL OR m.raw_json NOT LIKE '%"has_xg":false%')
           ORDER BY m.kickoff_utc DESC LIMIT ?""", (BACKFILL_FROM, canon_utc((now - timedelta(hours=6)).isoformat()), max(0, backfill - len(old))))
            if r[0] not in seen]
    st = {"recent": len(recent), "backfill": len(old), "xg_backfill": len(past), "ok": 0, "ht": 0, "xg": 0}
    done = set(past)
    for mid in recent + old + past:
        try:
            js = client.get(f"events/{mid}/stats/")
        except Exception:  # noqa: BLE001
            js = None
        p = parse(js)
        with conn:
            xg = save_shots(conn, mid, js)
            st["xg"] += xg
            if js is not None:
                conn.execute("UPDATE corner_fetch SET xg=? WHERE match_id=?", (xg, mid))
            if mid in done:  # doar xG: cornerele erau deja citite
                continue
            if p:
                conn.execute("UPDATE match SET corners_home=?, corners_away=?, corners_ht_home=?, corners_ht_away=? WHERE id=?", (*p, mid))
                st["ok"] += 1
                st["ht"] += p[2] is not None
            conn.execute("INSERT INTO corner_fetch (match_id, fetched_at, ok, xg) VALUES (?,?,?,?) ON CONFLICT(match_id) DO UPDATE SET "
                         "fetched_at=excluded.fetched_at, ok=excluded.ok, xg=excluded.xg",
                         (mid, canon_utc(now.isoformat()), 1 if p else 0, None if js is None else xg))
    return st


BLIND_DAYS = 30
BLIND_MIN_N = 5      # câte meciuri terminate (cu citire încercată) trebuie să aibă liga ca să decidem
BLIND_MIN_COV = 0.5  # sub atât din meciurile ligii au cornere în BSD: selecțiile cu cornere de acolo nu se pot deconta


def blind_leagues(conn: sqlite3.Connection, now: Optional[datetime] = None, days: int = BLIND_DAYS,
                  min_n: int = BLIND_MIN_N, min_cov: float = BLIND_MIN_COV) -> set:
    """Ligile la care BSD nu dă cornere (25.11: Cupa Portugaliei 1/16, Liga Portugal 2 0/28, Parva Liga 0/25, Ligue 3 2/27):
    o selecție „0.5 goluri + 7.5 cornere” de acolo rămâne nedecontată pentru totdeauna și ține biletul în așteptare.
    Doar meciurile la care cornerele s-au cerut deja (``corner_fetch``), ca o ligă încă necitită să nu fie scoasă degeaba."""
    now = now or datetime.now(timezone.utc)
    lo = canon_utc((now - timedelta(days=days)).isoformat())
    hi = canon_utc((now - timedelta(hours=6)).isoformat())
    try:
        rows = conn.execute(
            """SELECT m.league_id, COUNT(*), SUM(m.corners_home IS NOT NULL AND m.corners_away IS NOT NULL)
               FROM match m JOIN corner_fetch f ON f.match_id = m.id
               WHERE m.status='finished' AND m.league_id IS NOT NULL AND m.kickoff_utc >= ? AND m.kickoff_utc < ?
               GROUP BY m.league_id""", (lo, hi)).fetchall()
    except sqlite3.Error:
        return set()
    return {lg for lg, n, k in rows if n >= min_n and (k or 0) / n < min_cov}

