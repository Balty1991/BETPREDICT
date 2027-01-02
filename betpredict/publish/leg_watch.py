"""api/leg_watch.json — cotele de acum la meciurile din următoarele ore, ca telefonul să vadă ce s-a schimbat la biletele jucate.

Biletele marcate „Îl joc” stau doar pe telefon, deci comparația se face acolo: șansa de atunci × cota prinsă / cota de acum (aceeași marjă
la amândouă). Aici sunt cotele pe selecție, cheia ``meci|piață|linie|selecție``, și jucătorii importanți absenți.
24.11–28.12.2026, 1.611 meciuri: prețul de aproape de start e mai exact decât cel cu 6 ore înainte (0,9667 față de 0,9698), deci o cotă
crescută chiar înseamnă o șansă mai mică.

Pentru ultimul meci al unui bilet (2.01.2027, cerut de Alin după Bournemouth–Aston Villa): ``opp`` = pariul opus și cota lui, la selecțiile
biletelor în joc care încep în ``OPP_H`` ore, iar ``res`` = rezultatele selecțiilor decontate de curând, ca telefonul să știe că restul a intrat
fără să deschizi aplicația."""
from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Tuple

from betpredict.timeutil import canon_utc

HOURS = 5
READ_MAX_H = 2      # cota citită mai demult nu spune cum e acum
OPP_H = 24
OPP_READ_H = 8
RES_H = 36
LIVE_H = 2.5          # cât durează un meci: pariul opus rămâne scris, dar fără cotă (se mișcă)
DROP = 0.05         # de la câte puncte pierdute se anunță


def key(match_id: Any, market: Any, line: Any, selection: Any) -> str:
    return f"{match_id}|{market}|{float(line or 0):g}|{selection}"


_DC = {"1": "X2", "2": "1X", "X": "12"}
_ONE = {v: k for k, v in _DC.items()}
_OU = re.compile(r"(Peste|Sub) (\d+(?:\.\d+)?)")
_AH = re.compile(r"(.+) \((-?\d+(?:\.\d+)?)\)")


def opposite(market: str, outcome: str, home: str, away: str, offer: Dict[Tuple[str, str], float]) -> Optional[Tuple[str, str]]:
    """Pariul Superbet care iese exact când al tău pică (și pe jumătate, și cu banii înapoi, tot pe dos); None când nu există unul singur."""
    if "&" in market or ";" in market or " sau " in market:
        return None
    if market == "Final":
        return ("Șansă dublă", _DC[outcome]) if outcome in _DC else None
    if market == "Șansă dublă":
        return ("Final", _ONE[outcome]) if outcome in _ONE else None
    if outcome in ("Da", "Nu"):
        return market, "Nu" if outcome == "Da" else "Da"
    m = _OU.fullmatch(outcome)
    if m:
        return market, f"{'Sub' if m[1] == 'Peste' else 'Peste'} {m[2]}"
    teams = {o for mk, o in offer if mk == "Egal - Pariul se rambursează (DNB)"} or {home, away}
    if market.endswith("Egal - Pariul se rambursează (DNB)"):
        rest = teams - {outcome}
        return (market, rest.pop()) if len(rest) == 1 else None
    m = _AH.fullmatch(outcome)
    if m and (market.endswith("Handicap asiatic") or market == "Handicap"):
        line = -float(m[2])
        for mk, oc in offer:
            x = _AH.fullmatch(oc) if mk == market else None
            if x and x[1] != m[1] and float(x[2]) == line:
                return mk, oc
    return None


def last_legs(conn: sqlite3.Connection, now: datetime) -> Tuple[Dict[str, Any], Dict[str, str]]:
    """``opp`` și ``res`` din fișier."""
    from betpredict.builder.market_settle import norm
    from betpredict.publish.outputs import ticket_json

    iso = lambda h: canon_utc((now + timedelta(hours=h)).isoformat())  # noqa: E731
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    opp: Dict[str, Any] = {}
    offers: Dict[int, Dict[Tuple[str, str], Tuple[float, str]]] = {}
    for t in cur.execute("""SELECT * FROM ticket WHERE status='pending' AND id IN (SELECT l.ticket_id FROM ticket_leg l JOIN match m ON m.id=l.match_id
                            WHERE l.result IS NULL AND m.kickoff_utc>? AND m.kickoff_utc<=?)""", (iso(-LIVE_H), iso(OPP_H))).fetchall():
        for x in ticket_json(conn, t, with_reasons=False)["legs"]:
            k, pk, mid = key(x["match_id"], x["market"], x["line"], x["selection"]), x.get("sb_pick"), x["match_id"]
            if k in opp or x["result"] or not pk or not iso(-LIVE_H) < x["kickoff_utc"] <= iso(OPP_H):
                continue
            if mid not in offers:
                offers[mid] = {(norm(r[0]), norm(r[1])): (float(r[2]), r[3]) for r in conn.execute(
                    "SELECT market_name, outcome, price, observed_at FROM sb_offer WHERE match_id=? AND observed_at>=?", (mid, iso(-OPP_READ_H))) if r[2] and r[2] > 1}
            o = opposite(norm(pk["market"]), norm(pk["outcome"]), x["home"], x["away"], offers[mid])
            if o:
                got = offers[mid].get(o) if x["kickoff_utc"] > iso(0) else None
                opp[k] = {"m": o[0], "o": o[1], **({"p": round(got[0], 2), "at": got[1]} if got else {})}
    res = {key(r[0], r[1].partition("|")[0], r[1].partition("|")[2] or 0, r[2]): r[3] for r in conn.execute(
        """SELECT l.match_id, l.market, l.selection, l.result FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id JOIN match m ON m.id=l.match_id
           WHERE l.result IS NOT NULL AND m.kickoff_utc>? AND t.status!='replaced'""", (iso(-RES_H),))}
    return opp, res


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
    opp, res = last_legs(conn, now)
    return {"schema": "betpredict.leg_watch.v1", "opp": opp, "res": res, "generated_at": lo, "until": hi, "drop": DROP, "odds": odds, "out": out}
