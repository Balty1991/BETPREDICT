"""„Ce joc azi”, salvat și măsurat (28.12.2026, cerut de Alin).

Aplicația face planul în telefon, după bugetul și biletele fiecăruia, deci nu rămâne nicăieri. Aici se salvează o dată pe zi, dimineața,
planul cuiva care are 50 de lei pe săptămână și îl urmează întocmai: aceleași reguli ca în ``frontend/src/lib/plan.ts`` (o schimbare acolo
se face și aici). Planul nu se mai modifică după aceea, iar câștigul se socotește la cotele de la salvare."""
from __future__ import annotations

import math
import sqlite3
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from betpredict.timeutil import RO_TZ, canon_utc

SINCE = "2026-12-29"
BUDGET = 50                              # lei pe săptămână, luni–duminică
DAY_CAP = 15                             # 30% din buget, ca în aplicație
HOURS = (8, 14)                          # ora României: prima rulare din interval salvează planul
SLOTS = ((25.0, 3), (150.0, 1), (math.inf, 1))  # cota până la, câte bilete
FLOOR = 0.70
MARGIN_MIN = 20
KINDS = ("acca_super", "acca_corners", "acca_week", "acca_sa", "acca_r2", "claude", "muse")
KEEP_DAYS = 60


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS plan_day (day TEXT PRIMARY KEY, created_at TEXT NOT NULL) WITHOUT ROWID")
    conn.execute("""CREATE TABLE IF NOT EXISTS plan_ticket (day TEXT NOT NULL, ticket_id INTEGER NOT NULL, pos INTEGER NOT NULL, lei REAL NOT NULL,
                    value REAL NOT NULL, p REAL NOT NULL, pays REAL NOT NULL, ratio REAL NOT NULL, PRIMARY KEY (day, ticket_id)) WITHOUT ROWID""")


def value(t: Dict[str, Any]) -> Optional[float]:
    """Cât valorează 1 leu pe bilet la cotele de acum (``ticketValue`` + ``valueNow`` din aplicație); None = nu se poate pune sau nu e măsurat."""
    from betpredict.builder.calea100 import bonus_on
    from betpredict.builder.r2_tickets import _back

    legs, play = t.get("legs") or [], t.get("play")
    if not legs or any(l.get("result") or l.get("market") == "boost" or not (l.get("odds") or 0) > 1 for l in legs):
        return None
    if len({l["match_id"] for l in legs}) < len(legs) or play and play.get("missing"):
        return None
    odds = [float(l["odds"]) for l in legs]
    sa = [bool(l.get("sa")) or t.get("kind") == "acca_sa" for l in legs]
    total, bonus = math.prod(odds), t.get("superbonus")
    v = math.prod(1.0 if s and o <= 2.4 else _back(o) for o, s in zip(odds, sa))
    v *= 1 + (bonus_on(odds) if bonus is None else bonus) * (total - 1) / total * 0.96 ** sum(sa)
    return v * min(1.0, play["pays"] / play["pays_was"]) if play and (play.get("pays_was") or 0) > 0 else v


def stake(odds: float) -> int:
    return 1 if odds >= 100 else 2 if odds >= 20 else 3


def slot(odds: float) -> int:
    return next(i for i, (top, _) in enumerate(SLOTS) if odds <= top)


def first_kick(t: Dict[str, Any]) -> str:
    return min((canon_utc(l["kickoff_utc"]) if l.get("kickoff_utc") else "" for l in t.get("legs") or [{}]), default="")


def ranked(tickets: Sequence[Dict[str, Any]], now: datetime) -> List[Dict[str, Any]]:
    """Biletele care se mai pot pune întregi și trec de prag, cele mai valoroase întâi."""
    start, pool = canon_utc((now + timedelta(minutes=MARGIN_MIN)).isoformat()), []
    for t in tickets:
        if t.get("kind") not in KINDS or t.get("extra") or t.get("variant") == "r43" or t.get("status") not in (None, "pending") or first_kick(t) <= start:
            continue
        v = value(t)
        if v is not None and v >= FLOOR:
            pool.append({"t": t, "lei": stake(t["total_odds"]), "value": v})
    return sorted(pool, key=lambda x: (-x["value"], -(x["t"].get("p_ticket") or 0)))


def choose(tickets: Sequence[Dict[str, Any]], left: float, now: datetime, busy: Sequence[Set[int]] = ()) -> List[Dict[str, Any]]:
    """Cel mult trei bilete cu cota până la 25, unul de 25–150 și unul mare, după valoare, fără meciuri comune cu altele din plan sau din ``busy``."""
    pool = ranked(tickets, now)
    out, sets = [], [set(b) for b in busy]
    for i, (_, n) in enumerate(SLOTS):
        for x in pool:
            if n <= 0:
                break
            ids = {l["match_id"] for l in x["t"]["legs"]}
            if slot(x["t"]["total_odds"]) != i or x["lei"] > left or any(ids & s for s in sets):
                continue
            out.append(x)
            sets.append(ids)
            left -= x["lei"]
            n -= 1
    return out


def options(conn: sqlite3.Connection, now: datetime) -> Tuple[List[Dict[str, Any]], float, List[Set[int]]]:
    """Din ce se alege planul zilei: biletele în joc care n-au fost în planul altei zile, lei rămași și meciurile deja puse."""
    from betpredict.publish.outputs import ticket_json

    ro = now.astimezone(RO_TZ).date()
    day, monday = ro.isoformat(), (ro - timedelta(days=ro.weekday())).isoformat()
    spent = conn.execute("SELECT COALESCE(SUM(lei),0) FROM plan_ticket WHERE day>=? AND day<?", (monday, day)).fetchone()[0]
    old = {r[0] for r in conn.execute("SELECT ticket_id FROM plan_ticket WHERE day<?", (day,))}
    busy: Dict[int, Set[int]] = defaultdict(set)
    for tid, mid in conn.execute("""SELECT t.id, l.match_id FROM plan_ticket p JOIN ticket t ON t.id=p.ticket_id JOIN ticket_leg l ON l.ticket_id=t.id
                                    WHERE t.status='pending' AND p.day<?""", (day,)):
        busy[tid].add(mid)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    rows = cur.execute(f"SELECT * FROM ticket WHERE status='pending' AND kind IN ({','.join('?' * len(KINDS))}) ORDER BY id", KINDS).fetchall()
    return [ticket_json(conn, r, with_reasons=False) for r in rows if r["id"] not in old], min(DAY_CAP, max(0, BUDGET - spent)), list(busy.values())


def save(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Optional[int]:
    """Planul de azi, o singură dată; întoarce câte bilete are (None = nu e ora sau e deja salvat)."""
    now = now or datetime.now(timezone.utc)
    ro = now.astimezone(RO_TZ)
    day = ro.date().isoformat()
    ensure(conn)
    if day < SINCE or not HOURS[0] <= ro.hour < HOURS[1] or conn.execute("SELECT 1 FROM plan_day WHERE day=?", (day,)).fetchone():
        return None
    tickets, left, busy = options(conn, now)
    got = choose(tickets, left, now, busy)
    with conn:
        conn.execute("INSERT INTO plan_day VALUES (?,?)", (day, now.isoformat(timespec="seconds").replace("+00:00", "Z")))
        for i, x in enumerate(got):
            t, play = x["t"], x["t"].get("play") or {}
            ratio = play["pays"] / play["pays_was"] if play.get("pays_was") else 1.0
            pays = play.get("pays") or t["total_odds"] + (t.get("superbonus") or 0) * (t["total_odds"] - 1)
            conn.execute("INSERT INTO plan_ticket VALUES (?,?,?,?,?,?,?,?)",
                         (day, t["id"], i, x["lei"], round(x["value"], 4), t.get("p_ticket") or 0, round(pays, 2), round(ratio, 5)))
    return len(got)


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """api/stats/plan.json: planul de azi și cât s-a pus și s-a întors de la început."""
    from betpredict.publish.contest import _outcome
    from betpredict.publish.outputs import ticket_json

    now = now or datetime.now(timezone.utc)
    today: date = now.astimezone(RO_TZ).date()
    ensure(conn)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    days: Dict[str, Dict[str, Any]] = {r[0]: {"day": r[0], "tickets": []} for r in conn.execute("SELECT day FROM plan_day ORDER BY day")}
    for r in cur.execute("SELECT p.*, t.id AS tid FROM plan_ticket p JOIN ticket t ON t.id=p.ticket_id ORDER BY p.day, p.pos").fetchall():
        t = ticket_json(conn, cur.execute("SELECT * FROM ticket WHERE id=?", (r["tid"],)).fetchone(), with_reasons=False)
        back = _outcome(t)
        void = t["status"] == "void"
        days[r["day"]]["tickets"].append({
            "id": r["tid"], "kind": t["kind"], "variant": t["variant"], "target_odds": t["target_odds"], "variant_label": t["variant_label"], "odds": t["total_odds"], "legs": t["legs_count"],
            "lei": r["lei"], "value": r["value"], "p": r["p"], "pays": r["pays"], "first_kick": first_kick(t),
            "status": "void" if void else "pending" if back is None else "won" if back > 0 else "lost",
            "back": round(r["lei"], 2) if void else None if back is None else round(r["lei"] * back * r["ratio"], 2)})
    done = [x for d in days.values() for x in d["tickets"] if x["back"] is not None]
    staked = sum(x["lei"] for x in done)
    return {"schema": "betpredict.plan.v1", "since": SINCE, "budget": BUDGET, "day": today.isoformat(),
            "saved_at": (conn.execute("SELECT created_at FROM plan_day WHERE day=?", (today.isoformat(),)).fetchone() or [None])[0],
            "today": (days.get(today.isoformat()) or {}).get("tickets"),
            "total": {"days": len(days), "n": len(done), "won": sum(x["status"] == "won" for x in done), "won_exp": round(sum(x["p"] for x in done), 2),
                      "lei": staked, "back": round(sum(x["back"] for x in done), 2), "back_exp": round(sum(x["lei"] * x["value"] for x in done), 2),
                      "pending": sum(x["back"] is None for d in days.values() for x in d["tickets"])},
            "days": list(days.values())[:-KEEP_DAYS - 1:-1]}
