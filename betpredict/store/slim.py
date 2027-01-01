"""Curățare, o singură dată (aprobată de Alin, 2.01.2027): rândurile ``bsd_bestbook:<casă>`` care repetă exact rândul dinainte.

Până la 1.01.2027 casa cu cota cea mai mare se scria la fiecare rulare, chiar dacă nu se schimbase nimic (1,5 din 1,77 milioane de
rânduri). Rămân prima apariție și fiecare schimbare de casă sau de cotă, deci cine citește „ultima” sau „prima” cotă vede la fel."""

from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path
from typing import Any, Dict

from betpredict.store import repo

KEY = "slim_bestbook.v1"


def drop_repeats(conn: sqlite3.Connection) -> int:
    with conn:
        return conn.execute(
            """DELETE FROM odds_snapshot WHERE rowid IN (
                 SELECT id FROM (SELECT rowid id, source, decimal, LAG(source) OVER w ps, LAG(decimal) OVER w pd FROM odds_snapshot
                   WHERE source LIKE 'bsd_bestbook:%'
                   WINDOW w AS (PARTITION BY match_id, market, line, period, outcome ORDER BY observed_at, rowid))
                 WHERE source = ps AND decimal = pd)""").rowcount


def once(conn: sqlite3.Connection) -> Dict[str, Any]:
    """Rulează o singură dată pe bază; VACUUM (care micșorează fișierul) doar dacă încape pe disc."""
    if repo.get_state(conn, KEY):
        return {}
    n = drop_repeats(conn)
    out: Dict[str, Any] = {"deleted": n}
    path = next((r[2] for r in conn.execute("PRAGMA database_list") if r[1] == "main" and r[2]), None)
    free, pages = (conn.execute(f"PRAGMA {x}").fetchone()[0] for x in ("freelist_count", "page_count"))
    if path and free > 0.1 * pages:  # se uită la fișier, nu la n: dacă rularea dinainte s-a oprit între ștergere și VACUUM, îl face asta
        if shutil.disk_usage(Path(path).parent).free < 2.5 * Path(path).stat().st_size:
            return {**out, "vacuum": False}  # încearcă iar la rularea următoare
        conn.execute("VACUUM")
        out["vacuum"] = True
    with conn:
        repo.set_state(conn, KEY, str(n))
    return out
