"""Cea mai bună predicție a fiecărui meci, aleasă din toate piețele de goluri Superbet (cerută de Alin, 1.01.2027).

Regula: cota 1,30–1,50 și prețul cel mai bun față de șansa corectă, adică media dintre Pinnacle (40%) și Superbet fără marjă (60%).
Predicția principală veche se alege doar din 5 piețe, iar acolo Superbet ține mai mult pentru el.

Verificare pe 2.110 meciuri (13.11–31.12.2026), refăcută independent, cu Superbet și Pinnacle din același moment dinainte de start:
  * principala veche: 1 leu a adus 0,920;
  * regula asta: a ieșit 70,9% la cota 1,367; 1 leu a adus 0,968 ± 0,014 (diferență +0,047 ± 0,018, plus în toate cele trei perioade);
    prima socoteală, 0,988 pe 1.699 de meciuri, era puțin prea bună: fără 13–23.11 și cu Pinnacle până la start;
  * fără preț Pinnacle (600 de meciuri) a ieșit doar 67%, deci acolo rămâne principala veche.
Selecțiile se păstrează în ``best_pick`` până la start și se compară mai departe cu principala veche (``api/stats/best_pick.json``)."""
from __future__ import annotations

import re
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
TOP_N = 10         # „Top 10” din Recomandate: cel mult atâtea pe zi și cel mult jumătate din meciurile zilei


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS best_pick (match_id INTEGER PRIMARY KEY, day TEXT NOT NULL, kickoff_utc TEXT NOT NULL, key TEXT NOT NULL,
                    odds REAL NOT NULL, p REAL NOT NULL, q REAL NOT NULL, updated_at TEXT NOT NULL, result TEXT, old_odds REAL, old_result TEXT)""")
    if "top" not in {r[1] for r in conn.execute("PRAGMA table_info(best_pick)")}:
        conn.execute("ALTER TABLE best_pick ADD COLUMN top INTEGER NOT NULL DEFAULT 0")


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
    picked, gone = 0, conn.execute("""DELETE FROM best_pick WHERE result IS NULL AND match_id IN
                                      (SELECT id FROM match WHERE lower(status) IN ('postponed','cancelled','canceled','abandoned'))""").rowcount
    for mid, ko in conn.execute("""SELECT id, kickoff_utc FROM match WHERE kickoff_utc>? AND kickoff_utc<=?
                                   AND COALESCE(lower(status),'') NOT IN ('postponed','cancelled','canceled','abandoned') AND id IN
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
    rank_top(conn, iso)
    done = settle(conn, now)
    conn.commit()
    return {"picked": picked, "removed": gone, "settled": done}


def rank_top(conn: sqlite3.Connection, iso: str) -> None:
    """„Top 10” al fiecărei zile. Un meci început rămâne cum era, ca rezultatul topului să fie cel arătat înainte de start."""
    conn.execute("UPDATE best_pick SET top=0 WHERE kickoff_utc>?", (iso,))
    for day, n, used in conn.execute("SELECT day, COUNT(*), SUM(top) FROM best_pick GROUP BY day HAVING MAX(kickoff_utc)>?", (iso,)).fetchall():
        free = min(TOP_N, (n + 1) // 2) - int(used or 0)
        if free > 0:
            conn.execute("""UPDATE best_pick SET top=1 WHERE match_id IN
                            (SELECT match_id FROM best_pick WHERE day=? AND kickoff_utc>? ORDER BY q DESC, p DESC, match_id LIMIT ?)""", (day, iso, free))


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


def _native(key: str) -> Optional[Tuple[str, Optional[float], Optional[str]]]:
    """Același pariu în piețele obișnuite ale aplicației, dacă există."""
    mn, _, oc = key[3:].partition("|")
    if mn == "Final":
        return "1x2", None, {"1": "HOME", "X": "DRAW", "2": "AWAY"}.get(oc)
    if mn == "Ambele echipe marchează (GG)":
        return "btts", None, {"Da": "YES", "Nu": "NO"}.get(oc)
    if mn == "Total goluri":
        side, _, ln = oc.partition(" ")
        return "over_under", float(ln), {"Peste": "OVER", "Sub": "UNDER"}.get(side)
    return None


def _same(key: str, preds: Sequence[Dict[str, Any]]) -> Any:
    """Predicția obișnuită a meciului care e chiar pariul ales (ca să nu apară de două ori)."""
    want = _native(key)
    return next((p["id"] for p in preds if (p["market"], p["line"], p["selection"]) == want), None) if want else None


_WHEN = {"prima repriză": " în prima repriză", "a doua repriză": " în a doua repriză", "Prima repriză": " în prima repriză", "A doua repriză": " în a doua repriză"}


def plain(key: str, home: str, away: str) -> Optional[str]:
    """Pariul spus pe înțeles: „Interval goluri: 2-6” → „2–6 goluri în meci”. None = piață fără formă simplă (rămâne numele Superbet)."""
    mn, _, oc = key[3:].partition("|")
    half = next((h for h in ("Prima repriză", "A doua repriză") if mn.startswith(h + " - ")), None)
    if half:
        mn = mn[len(half) + 3:]
    gg = re.fullmatch(r"GG (&|sau) Peste (\d+\.5) goluri", mn)
    if gg and not half:
        t = f"mbele marchează {'și' if gg[1] == '&' else 'sau'} peste {gg[2]} goluri".replace(".5", ",5")
        return {"Da": "A" + t, "Nu": "Fără a" + t}.get(oc)
    both = re.fullmatch(r"Total goluri prima repriză & Total goluri a doua repriză \{([HA])\}", mn)
    if both:  # echipa e pentru amândouă reprizele (ca la decontare), nu doar pentru a doua
        a, b = oc.lower().replace(".5", ",5").split(" & ")
        return f"{home if both[1] == 'H' else away}: {a} goluri în prima repriză și {b} în a doua"
    ms, os_ = mn.split(" & "), oc.split(" & ")
    if len(ms) != len(os_):
        return None
    out = []
    for m, o in zip(ms, os_):
        team = home if "{H}" in m else away if "{A}" in m else None
        m = re.sub(r" ?\{[HA]\}", "", re.sub(r" \([\d.]+\)$", "", m)).strip()
        when = _WHEN.get(half or "", "")
        for h, txt in _WHEN.items():
            if m.endswith(" " + h):
                m, when = m[: -len(h) - 1], txt
        who = f"{team}: " if team else ""
        if m in ("Final", "1X2") and not half:
            t = {"1": f"Câștigă {home}", "2": f"Câștigă {away}", "X": "Egal"}.get(o)
        elif m == "Interval goluri" and re.fullmatch(r"\d+-\d+", o):
            t = f"{who}{o.replace('-', '–')} goluri{when or ('' if team else ' în meci')}"
        elif m == "Total goluri" and re.fullmatch(r"(Peste|Sub) \d+\.5", o):
            t = f"{who}{o if who or not out else o.lower()} goluri{when or ('' if team else ' în meci')}".replace(".5", ",5")
        elif m == "Marchează" and team:
            t = f"{team} {'marchează' if o == 'Da' else 'nu marchează'}{when}"
        elif m in ("GG", "Ambele echipe marchează (GG)"):
            t = f"{'Ambele marchează' if o == 'Da' else 'Nu marchează ambele'}{when}"
        else:
            return None
        if t is None:
            return None
        out.append(t)
    return " și ".join([out[0], *(x[0].lower() + x[1:] if x.startswith(("Ambele", "Nu ", "Egal")) else x for x in out[1:])])


def pick_of(conn: sqlite3.Connection, mid: int, home: str, away: str, key: str, odds: float, p: float, res: Optional[str], upcoming: bool) -> Dict[str, Any]:
    """Alegerea, în forma unei predicții obișnuite."""
    from betpredict.builder import market_settle as MS
    from betpredict.publish.outputs import _claude_label, _sb_general_pick

    name = _claude_label({"selection": key, "home": home, "away": away, "label": MS.label(key)})
    text = plain(key, home, away) or name
    pick = {"id": f"best-{mid}", "match_id": mid, "market": "sb", "line": None, "selection": key, "label": text,
            "p": p, "odds": odds, "odds_source": "superbet", "bookmaker": "Superbet", "ev": None, "grade": None, "market_healthy": True, "result": res,
            "reasons": [*([f"La Superbet o găsești la „{name}”."] if text != name else []),
                        "Cea mai bine plătită predicție a meciului la cote de 1,30–1,50, din toate piețele de goluri Superbet. "
                        "Șansa e media dintre Pinnacle și Superbet, fără marja casei."]}
    if res is None and upcoming:
        pick["sb_pick"] = _sb_general_pick(conn, mid, key)
    return pick


def attach(conn: sqlite3.Connection, matches: Sequence[Dict[str, Any]]) -> None:
    """Pune ``best_pick`` pe meciurile unei zile (api/days), în forma unei predicții obișnuite."""
    ensure(conn)
    rows = {r[0]: r for r in conn.execute(f"SELECT match_id, key, odds, p, result FROM best_pick WHERE match_id IN ({','.join('?' * len(matches)) or 'NULL'})",
                                          [m["id"] for m in matches])}
    for m in matches:
        r = rows.get(m["id"])
        if not r:
            continue
        _, key, odds, p, res = r
        pick = pick_of(conn, m["id"], m["home"]["name"], m["away"]["name"], key, odds, p, res, m.get("status") not in ("finished", "live", "inplay"))
        same = _same(key, m.get("predictions") or [])
        m["best_pick"] = {**pick, **({"same_id": same} if same is not None else {})}


def doc(conn: sqlite3.Connection) -> Dict[str, Any]:
    """Regula nouă față de principala veche, pe aceleași meciuri."""
    ensure(conn)
    rows = [r for r in conn.execute("SELECT odds, result, old_odds, old_result, p, top FROM best_pick WHERE result IN ('won','lost')")]
    both = [r for r in rows if r[2] and r[3] in ("won", "lost")]

    def agg(v: Sequence[Tuple[float, str]]) -> Dict[str, Any]:
        n = len(v)
        return {"n": n, "won": sum(x[1] == "won" for x in v), "odds": round(sum(x[0] for x in v) / n, 3) if n else None,
                "back": round(sum(x[0] for x in v if x[1] == "won") / n, 3) if n else None}

    return {"schema": "betpredict.best_pick.v1", "min": MIN_DONE, "all": agg([(r[0], r[1]) for r in rows]), "top": agg([(r[0], r[1]) for r in rows if r[5]]),
            "expected": round(sum(r[4] for r in rows) / len(rows), 3) if rows else None,
            "new": agg([(r[0], r[1]) for r in both]), "old": agg([(r[2], r[3]) for r in both])}


def top_doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """„Top 10” pe zile, pentru pagina Recomandate: azi cu rezultate, apoi zilele următoare."""
    now = now or datetime.now(timezone.utc)
    ensure(conn)
    iso, days = canon_utc(now.isoformat()), {}
    for r in conn.execute("""SELECT b.match_id, b.day, b.kickoff_utc, b.key, b.odds, b.p, b.result, m.home_name, m.away_name, m.home_id, m.away_id, l.name, m.ft_home, m.ft_away
                             FROM best_pick b JOIN match m ON m.id=b.match_id LEFT JOIN league l ON l.id=m.league_id
                             WHERE b.top=1 AND b.day>=? ORDER BY b.day, b.q DESC, b.p DESC, b.match_id""", (str(ro_date_of(iso)),)).fetchall():
        mid, day, ko, key, odds, p, res, home, away, hid, aid, league, fh, fa = r
        x = pick_of(conn, mid, home, away, key, odds, p, res, ko > iso)
        mk, line, sel = _native(key) or ("sb", None, key)
        days.setdefault(day, []).append({"match_id": mid, "kickoff_utc": ko, "home": home, "away": away, "home_id": hid, "away_id": aid, "league": league, "label": x["label"],
                                         "odds": odds, "p": p, "market": mk, "line": line, "selection": sel, "sb_pick": x.get("sb_pick"), "why": x["reasons"],
                                         "result": res, "score": [fh, fa] if res and fh is not None else None})
    return {"schema": "betpredict.top.v1", "generated_at": iso, "days": days}


def widget_pick(top: Dict[str, Any]) -> Dict[str, Any]:
    """Pontul zilei pentru widget-ul Android: prima din „Top 10” de azi care n-a început (altfel ultima jucată)."""
    at, today = top["generated_at"], str(ro_date_of(top["generated_at"]))
    xs = top["days"].get(today) or []
    x = next((x for x in xs if x["kickoff_utc"] > at), xs[-1] if xs else None)
    return {"schema": "betpredict.widget_pick.v1", "date": today, "generated_at": at,
            "pick": x and {k: x[k] for k in ("match_id", "home", "away", "league", "kickoff_utc", "label", "odds", "p")} | {"result": x["result"] or ""}}


def publish(conn: sqlite3.Connection, out_root: Path) -> None:
    from betpredict.publish.day import write_json

    write_json(Path(out_root) / "api" / "stats" / "best_pick.json", doc(conn))
    top = top_doc(conn)
    write_json(Path(out_root) / "api" / "top.json", top)
    write_json(Path(out_root) / "api" / "widget" / "pick.json", widget_pick(top))
