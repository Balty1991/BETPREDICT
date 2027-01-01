"""Cea mai bună predicție a fiecărui meci, aleasă din toate piețele de goluri Superbet (cerută de Alin, 1.01.2027).

Regula: cota 1,30–1,50 și prețul cel mai bun față de șansa corectă, adică media dintre Pinnacle (40%) și Superbet fără marjă (60%).
Predicția principală veche se alege doar din 5 piețe, iar acolo Superbet ține mai mult pentru el.

Verificare pe 1.699 de meciuri (24.11–31.12.2026), cotele citite înainte de start:
  * principala veche: a ieșit 67,5% la cota medie 1,39; 1 leu a adus 0,935;
  * regula asta: a ieșit 72,3% la cota 1,37; 1 leu a adus 0,988 (diferență +0,053 ± 0,020; +0,032 și +0,074 pe cele două jumătăți);
  * fără preț Pinnacle (600 de meciuri) a ieșit doar 67%, deci acolo rămâne principala veche.
Selecțiile se păstrează în ``best_pick`` până la start și se compară mai departe cu principala veche (``api/stats/best_pick.json``)."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from betpredict.timeutil import canon_utc, ro_date_of

ODDS = (1.30, 1.50)
SB_W = 0.60        # ca la șansele din pagina Predicții (``engine.SUPERBET_W``)
KEEP = 0.01        # alegerea de dinainte rămâne dacă alta e mai bună cu mai puțin de atât: altfel s-ar schimba la fiecare actualizare
MAX_AGE_H = 48     # oferta Superbet mai veche nu se folosește
PIN_D = 14         # Pinnacle se scrie doar când se schimbă, și pe fiecare ieșire separat: ultima valoare rămâne bună (ca la verificare)
MIN_DONE = 30      # de la câte meciuri terminate se arată rezultatul


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS best_pick (match_id INTEGER PRIMARY KEY, day TEXT NOT NULL, kickoff_utc TEXT NOT NULL, key TEXT NOT NULL,
                    odds REAL NOT NULL, p REAL NOT NULL, q REAL NOT NULL, updated_at TEXT NOT NULL, result TEXT, old_odds REAL, old_result TEXT)""")


def superbet_dist(offer: Dict[Tuple[str, str], float]) -> Optional[np.ndarray]:
    """Distribuția scorurilor pe care o spun chiar cotele Superbet, fără marjă."""
    from betpredict.builder.claude_markets import score_dist
    from betpredict.builder.claude_tickets import devig

    x3 = [offer.get(("Final", o)) for o in "1X2"]
    totals = {ln: [offer.get(("Total goluri", f"{w} {ln}")) for w in ("Peste", "Sub")] for ln in (1.5, 2.5, 3.5)}
    overs = {ln: devig(v)[0] for ln, v in totals.items() if all(v)}
    return score_dist(devig(x3), overs) if all(x3) and overs else None


def candidates(offer: Dict[Tuple[str, str], float], g: np.ndarray) -> List[Dict[str, Any]]:
    """Toate selecțiile jucabile ale meciului, cea mai bine plătită prima."""
    from betpredict.builder import claude_markets as CM, market_settle as MS

    out = []
    for (mn, oc), price in offer.items():
        if not ODDS[0] <= price < ODDS[1] or CM.AVOID.search(mn):
            continue
        v = CM.payoff(mn, oc)
        if v is None or float(g @ v[1]) > 0.01:  # banii înapoi nu sunt o predicție ieșită
            continue
        p = float(g @ v[0])
        out.append({"key": MS.key_of(mn, oc), "odds": price, "p": round(p, 4), "q": round(p * price, 4)})
    return sorted(out, key=lambda x: (-x["q"], -x["p"], x["key"]))


def update(conn: sqlite3.Connection, now: Optional[datetime] = None, days: int = 7) -> Dict[str, int]:
    """Alege la meciurile neîncepute și notează rezultatele celor terminate."""
    from betpredict.builder import claude_markets as CM

    now = now or datetime.now(timezone.utc)
    ensure(conn)
    iso, since, pin_since, until = (canon_utc(x.isoformat()) for x in (now, now - timedelta(hours=MAX_AGE_H), now - timedelta(days=PIN_D), now + timedelta(days=days)))
    old = {r[0]: r[1] for r in conn.execute("SELECT match_id, key FROM best_pick WHERE kickoff_utc>?", (iso,))}
    picked = gone = 0
    for mid, ko in conn.execute("""SELECT id, kickoff_utc FROM match WHERE kickoff_utc>? AND kickoff_utc<=? AND id IN
                                   (SELECT match_id FROM sb_offer GROUP BY match_id HAVING MAX(observed_at)>=?)""", (iso, until, since)).fetchall():
        offer = CM.current_offer(conn, mid)
        sb, pin = superbet_dist(offer), CM.pinnacle_dist(conn, mid, pin_since, iso)
        rows = candidates(offer, SB_W * sb + (1 - SB_W) * pin) if sb is not None and pin is not None else []
        if not rows:
            gone += conn.execute("DELETE FROM best_pick WHERE match_id=?", (mid,)).rowcount
            continue
        best = rows[0]
        kept = next((x for x in rows if x["key"] == old.get(mid)), None)
        if kept and kept["q"] >= best["q"] - KEEP:
            best = kept
        conn.execute("""INSERT INTO best_pick (match_id, day, kickoff_utc, key, odds, p, q, updated_at) VALUES (?,?,?,?,?,?,?,?)
                        ON CONFLICT(match_id) DO UPDATE SET day=excluded.day, kickoff_utc=excluded.kickoff_utc, key=excluded.key, odds=excluded.odds,
                        p=excluded.p, q=excluded.q, updated_at=excluded.updated_at""",
                     (mid, str(ro_date_of(ko)), ko, best["key"], best["odds"], best["p"], best["q"], iso))
        picked += 1
    done = settle(conn, now)
    conn.commit()
    return {"picked": picked, "removed": gone, "settled": done}


def settle(conn: sqlite3.Connection, now: datetime) -> int:
    from betpredict.ingest.corners import ensure as ensure_corners
    from betpredict.robot import MODEL_VERSION
    from betpredict.settle import leg_result_from_match

    ensure_corners(conn)  # coloanele cu cornerele de la pauză, cerute la decontare
    n = 0
    lo = canon_utc((now - timedelta(days=7)).isoformat())
    for mid, key in conn.execute("SELECT match_id, key FROM best_pick WHERE result IS NULL AND kickoff_utc<? AND kickoff_utc>=?",
                                 (canon_utc(now.isoformat()), lo)).fetchall():
        m = conn.execute("SELECT * FROM match WHERE id=?", (mid,)).fetchone()
        res = leg_result_from_match("sb|0", key, m, now) if m else None
        if not res:
            continue
        o = conn.execute("""SELECT COALESCE(closing_odds, odds_shown), result FROM prediction WHERE match_id=? AND model_version=? AND shown_on_page='predictii'
                            AND is_pick=1 LIMIT 1""", (mid, MODEL_VERSION)).fetchone()
        conn.execute("UPDATE best_pick SET result=?, old_odds=?, old_result=? WHERE match_id=?", (res, *(tuple(o) if o else (None, None)), mid))
        n += 1
    return n


def _same(key: str, preds: Sequence[Dict[str, Any]]) -> Any:
    """Predicția obișnuită a meciului care e chiar pariul ales (ca să nu apară de două ori)."""
    mn, _, oc = key[3:].partition("|")
    if mn == "Final":
        want = ("1x2", None, {"1": "HOME", "X": "DRAW", "2": "AWAY"}.get(oc))
    elif mn == "Ambele echipe marchează (GG)":
        want = ("btts", None, {"Da": "YES", "Nu": "NO"}.get(oc))
    elif mn == "Total goluri":
        side, _, ln = oc.partition(" ")
        want = ("over_under", float(ln), {"Peste": "OVER", "Sub": "UNDER"}.get(side))
    else:
        return None
    return next((p["id"] for p in preds if (p["market"], p["line"], p["selection"]) == want), None)


def attach(conn: sqlite3.Connection, matches: Sequence[Dict[str, Any]]) -> None:
    """Pune ``best_pick`` pe meciurile unei zile (api/days), în forma unei predicții obișnuite."""
    from betpredict.builder import market_settle as MS
    from betpredict.publish.outputs import _claude_label, _sb_general_pick

    ensure(conn)
    rows = {r[0]: r for r in conn.execute(f"SELECT match_id, key, odds, p, result FROM best_pick WHERE match_id IN ({','.join('?' * len(matches)) or 'NULL'})",
                                          [m["id"] for m in matches])}
    for m in matches:
        r = rows.get(m["id"])
        if not r:
            continue
        _, key, odds, p, res = r
        pick = {"id": f"best-{m['id']}", "match_id": m["id"], "market": "sb", "line": None, "selection": key,
                "label": _claude_label({"selection": key, "home": m["home"]["name"], "away": m["away"]["name"], "label": MS.label(key)}),
                "p": p, "odds": odds, "odds_source": "superbet", "bookmaker": "Superbet", "ev": None, "grade": None, "market_healthy": True, "result": res,
                "reasons": [f"Cea mai bine plătită predicție a meciului la cote de {ODDS[0]:.2f}–{ODDS[1]:.2f}, din toate piețele de goluri Superbet. "
                            "Șansa e media dintre Pinnacle și Superbet, fără marja casei.".replace(".30", ",30").replace(".50", ",50")]}
        if res is None and m.get("status") not in ("finished", "live", "inplay"):
            pick["sb_pick"] = _sb_general_pick(conn, m["id"], key)
        same = _same(key, m.get("predictions") or [])
        m["best_pick"] = {**pick, **({"same_id": same} if same is not None else {})}


def doc(conn: sqlite3.Connection) -> Dict[str, Any]:
    """Regula nouă față de principala veche, pe aceleași meciuri."""
    ensure(conn)
    rows = [r for r in conn.execute("SELECT odds, result, old_odds, old_result, p FROM best_pick WHERE result IN ('won','lost')")]
    both = [r for r in rows if r[2] and r[3] in ("won", "lost")]

    def agg(v: Sequence[Tuple[float, str]]) -> Dict[str, Any]:
        n = len(v)
        return {"n": n, "won": sum(x[1] == "won" for x in v), "odds": round(sum(x[0] for x in v) / n, 3) if n else None,
                "back": round(sum(x[0] for x in v if x[1] == "won") / n, 3) if n else None}

    return {"schema": "betpredict.best_pick.v1", "min": MIN_DONE, "all": agg([(r[0], r[1]) for r in rows]),
            "expected": round(sum(r[4] for r in rows) / len(rows), 3) if rows else None,
            "new": agg([(r[0], r[1]) for r in both]), "old": agg([(r[2], r[3]) for r in both])}


def publish(conn: sqlite3.Connection, out_root: Path) -> None:
    from betpredict.publish.day import write_json

    write_json(Path(out_root) / "api" / "stats" / "best_pick.json", doc(conn))
