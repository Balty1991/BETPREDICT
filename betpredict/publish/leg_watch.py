"""api/leg_watch.json — cotele de acum la meciurile din următoarele ore, ca telefonul să vadă ce s-a schimbat la biletele jucate.

Biletele marcate „Îl joc” stau doar pe telefon, deci comparația se face acolo: șansa de atunci × cota prinsă / cota de acum (aceeași marjă
la amândouă). Aici sunt cotele pe selecție, cheia ``meci|piață|linie|selecție``, și jucătorii importanți absenți.
24.11–28.12.2026, 1.611 meciuri: prețul de aproape de start e mai exact decât cel cu 6 ore înainte (0,9667 față de 0,9698), deci o cotă
crescută chiar înseamnă o șansă mai mică."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from betpredict.timeutil import canon_utc

HOURS = 5
READ_MAX_H = 2      # cota citită mai demult nu spune cum e acum
DROP = 0.05         # de la câte puncte pierdute se anunță


def key(match_id: Any, market: Any, line: Any, selection: Any) -> str:
    return f"{match_id}|{market}|{float(line or 0):g}|{selection}"


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    from betpredict.experimental.supersocial import playable
    from betpredict.ingest.superbet import playable_odds
    from betpredict.publish.match_analysis import match_news
    from betpredict.publish.outputs import ticket_json

    now = now or datetime.now(timezone.utc)
    iso = lambda d: canon_utc(d.isoformat())  # noqa: E731
    lo, hi, fresh = iso(now), iso(now + timedelta(hours=HOURS)), iso(now - timedelta(hours=READ_MAX_H))
    ids = [r[0] for r in conn.execute("SELECT id FROM match WHERE kickoff_utc>? AND kickoff_utc<=? ORDER BY kickoff_utc", (lo, hi))]
    odds: Dict[str, float] = {}
    if ids:
        q = ",".join("?" * len(ids))
        read = {r[0]: (r[1] or "", r[2] or "") for r in conn.execute(
            f"SELECT match_id, checked_at, detail_at FROM ext_event WHERE source='superbet' AND match_id IN ({q})", ids)}
        for mid, mks in playable_odds(conn, ids, now).items():
            for mk, by in mks.items():
                if read[mid][0 if mk == "1x2" else 1] < fresh:
                    continue
                name, _, ln = mk.rpartition("_") if mk.startswith("over_under_") else (mk, "", "0")
                odds.update({key(mid, name, ln, o): round(float(x), 2) for o, x in by.items() if x and x > 1})
        cur = conn.cursor()
        cur.row_factory = sqlite3.Row
        for t in cur.execute(f"SELECT * FROM ticket WHERE status='pending' AND id IN (SELECT ticket_id FROM ticket_leg WHERE result IS NULL AND match_id IN ({q}))", ids).fetchall():
            for x in ticket_json(conn, t, with_reasons=False)["legs"]:
                k = key(x["match_id"], x["market"], x["line"], x["selection"])
                if x["result"] or x["match_id"] not in read or k in odds or read[x["match_id"]][1] < fresh:
                    continue
                pk = x.get("sb_pick")
                r = conn.execute("SELECT price FROM sb_offer WHERE match_id=? AND market_name=? AND outcome=? AND observed_at>=?",
                                 (x["match_id"], pk["market"], pk["outcome"], fresh)).fetchone() if pk else None
                price = r[0] if r else playable(conn, x["match_id"], x["selection"], x["home"], x["away"])[1] if x["market"] == "ss" else None
                if price and price > 1:
                    odds[k] = round(float(price), 2)
    out = {}
    for mid, n in match_news(conn, ids, now).items() if ids else ():
        miss = {side: [a["name"] for a in n["out"][side] if a["key"] and a["name"]][:3] for side in ("home", "away")}
        if miss["home"] or miss["away"]:
            out[str(mid)] = miss
    return {"schema": "betpredict.leg_watch.v1", "generated_at": lo, "until": hi, "drop": DROP, "odds": odds, "out": out}
