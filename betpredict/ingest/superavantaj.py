"""SuperAvantaj Superbet: pariul pre-meci pe „1” sau „2” câștigă și dacă echipa conduce ORICÂND cu 2 goluri.

Regulament (superbet.ro/wiki/superavantaj-fotbal-2105, citit 28.12.2026): se aplică la „Final (1, 2)” în competițiile din ofertă
(``sb_flags.sa``), și pe acumulatoare, nu la Cote mărite. Un bilet salvat așa nu mai primește SuperBonus (Nota 6).

Scorul final nu arată avansul, așa că pentru meciurile din ofertă în care o echipă a dat cel puțin 2 goluri și NU a câștigat citim
incidentele (BSD /events/{id}/incidents/, scorul după fiecare gol) și ținem rezultatul în ``sa_led``. De acolo se decontează toate
biletele, noi și vechi, iar aplicația decontează și biletele făcute în Generator (``led`` în scores.json).
Verificare 19.11–28.12: din 43 de selecții pierdute la scorul final, 4 erau câștigate la Superbet."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Set, Tuple

from betpredict.timeutil import canon_utc

VARIANTS = ("psa", "psa_alt")   # piramida e doar din meciuri SuperAvantaj, chiar dacă semnul din ofertă lipsește
SINCE = "2026-11-19"            # biletele de dinainte nu se mai numără nicăieri
MAX_CALLS, MAX_TRIES = 40, 6
SEL = {("1x2", "HOME"): 0, ("1x2", "AWAY"): 1, ("sb", "SB:Final|1"): 0, ("sb", "SB:Final|2"): 1}


def led_by_two(js: Any, home: bool) -> Optional[bool]:
    """True dacă echipa (gazde/oaspeți) a condus oricând cu 2+ goluri; None dacă incidentele lipsesc sau meciul nu are final."""
    inc = js.get("incidents") if isinstance(js, dict) else js
    if not isinstance(inc, list) or not inc:
        return None
    if not any(isinstance(i, dict) and i.get("type") == "period" and i.get("text") in ("FT", "AET", "AP") for i in inc):
        return None
    for i in inc:
        if not isinstance(i, dict) or i.get("type") != "goal":
            continue
        if (i.get("minute") or 0) > 90:  # prelungirile nu intră la „Final” (minutele adăugate au minute=90 + added_time)
            continue
        h, a = i.get("home_score"), i.get("away_score")
        if h is None or a is None:
            continue
        if (h - a if home else a - h) >= 2:
            return True
    return False


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS sa_led (match_id INTEGER PRIMARY KEY, home INTEGER, away INTEGER, tries INTEGER NOT NULL DEFAULT 1, checked_at TEXT)")


def side(market: Optional[str], selection: Optional[str]) -> Optional[int]:
    """0 = gazde, 1 = oaspeți; None dacă selecția nu e „Final” 1/2."""
    return SEL.get(((market or "").partition("|")[0], selection or ""))


def led(conn: sqlite3.Connection) -> Set[Tuple[int, int]]:
    """(meci, echipă) care a condus cu 2 goluri fără să câștige."""
    try:
        rows = conn.execute("SELECT match_id, home, away FROM sa_led WHERE home=1 OR away=1").fetchall()
    except sqlite3.Error:
        return set()
    return {(r[0], k) for r in rows for k in (0, 1) if r[1 + k]}


def collect(conn: sqlite3.Connection, client, now: Optional[datetime] = None) -> Dict[str, int]:
    """Citește avansul de 2 goluri la meciurile terminate din ofertă unde e posibil (o echipă cu 2+ goluri, fără victorie)."""
    from betpredict.settle import FINAL_STATUSES, regulation_score

    ensure(conn)
    st = {"checked": 0, "led": 0}
    if client is None:
        return st
    now = now or datetime.now(timezone.utc)
    fin = ",".join("?" * len(FINAL_STATUSES))
    q = ",".join("?" * len(VARIANTS))
    rows = conn.execute(
        f"""SELECT m.id, m.ft_home, m.ft_away, lower(m.status), m.raw_json FROM match m LEFT JOIN sa_led s ON s.match_id=m.id
            WHERE lower(m.status) IN ({fin}) AND m.ft_home IS NOT NULL AND m.ft_away IS NOT NULL AND m.kickoff_utc>=? AND m.kickoff_utc<=?
              AND (m.ft_home>=2 OR m.ft_away>=2)
              AND (s.match_id IS NULL OR (s.home IS NULL AND s.tries<? AND s.checked_at<?))
              AND (m.id IN (SELECT match_id FROM sb_flags WHERE sa=1)
                   OR m.id IN (SELECT tl.match_id FROM ticket_leg tl JOIN ticket t ON t.id=tl.ticket_id WHERE t.kind='pyramid' AND t.variant IN ({q})))
            ORDER BY m.kickoff_utc DESC""",
        (*FINAL_STATUSES, SINCE, canon_utc(now.isoformat()), MAX_TRIES, canon_utc((now - timedelta(minutes=30)).isoformat()), *VARIANTS)).fetchall()
    for mid, fh, fa, status, raw in rows:
        h, a = regulation_score(fh, fa, status, raw)
        if h is None or a is None:
            continue
        can = (h >= 2 and h <= a, a >= 2 and a <= h)
        if not any(can):
            continue
        if st["checked"] >= MAX_CALLS:
            break
        try:
            js = client.get(f"events/{mid}/incidents/")
        except Exception:  # noqa: BLE001
            continue
        st["checked"] += 1
        got = [led_by_two(js, k == 0) for k in (0, 1)]
        v = (None, None) if None in got else (int(can[0] and got[0]), int(can[1] and got[1]))
        with conn:
            conn.execute("INSERT INTO sa_led (match_id, home, away, tries, checked_at) VALUES (?,?,?,1,?) ON CONFLICT(match_id) DO UPDATE SET "
                         "home=excluded.home, away=excluded.away, tries=sa_led.tries+1, checked_at=excluded.checked_at",
                         (mid, *v, canon_utc(now.isoformat())))
        st["led"] += int(any(v[k] for k in (0, 1) if v[k]))
    return st


def apply(conn: sqlite3.Connection) -> int:
    """Trece pe câștigate selecțiile salvate și închide din nou biletele atinse. Pașii de piramidă deja jucați nu se rescriu."""
    from betpredict.settle import reclose

    touched: Dict[int, Set[int]] = {}
    for mid, k in sorted(led(conn)):
        for rid, tid, mk, sel, kind, status in conn.execute(
                """SELECT tl.rowid, tl.ticket_id, tl.market, tl.selection, t.kind, t.status FROM ticket_leg tl JOIN ticket t ON t.id=tl.ticket_id
                   WHERE tl.match_id=? AND t.created_at>=? AND t.status!='replaced' AND (tl.result IS NULL OR tl.result='lost')""", (mid, SINCE)).fetchall():
            if side(mk, sel) != k or (kind == "pyramid" and status != "pending"):
                continue
            conn.execute("UPDATE ticket_leg SET result='won' WHERE rowid=?", (rid,))
            touched.setdefault(tid, set()).add(mid)
    for tid, mids in touched.items():
        raw, total = conn.execute("SELECT notes, total_odds FROM ticket WHERE id=?", (tid,)).fetchone()
        try:
            n = json.loads(raw or "{}") or {}
        except ValueError:
            n = {}
        n["sa_saved"] = sorted(set(n.get("sa_saved") or []) | mids)
        if n.get("superbonus"):
            n.setdefault("superbonus_was", n["superbonus"])
            n["superbonus"] = 0
            if n.get("payout_bonus"):
                n["payout_bonus"] = total
        conn.execute("UPDATE ticket SET notes=? WHERE id=?", (json.dumps(n, ensure_ascii=False), tid))
    reclose(conn, touched)
    return len(touched)


def settle(conn: sqlite3.Connection, client, now: Optional[datetime] = None) -> Dict[str, int]:
    """Înainte de decontarea la scorul final: citește avansurile și trece selecțiile salvate pe câștigate."""
    st = collect(conn, client, now)
    with conn:
        st["tickets"] = apply(conn)
    return st
