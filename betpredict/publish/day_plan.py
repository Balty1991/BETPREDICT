"""„Ce joc azi”: lista scurtă a zilei și ce se alege de ea (28.12.2026; refăcută pe 1.01.2027, aprobată de Alin).

Alin juca 20–30 de bilete pe zi și voia și câștiguri dese, și lovituri. Lista are locuri fixe (``ROLES``): două big win pe
7 zile (~1.500: unul cu 20–22 de meciuri și unul cu 10–14 victorii SuperAvantaj), două bilete de ~300–500, unul de ~10 pe zi (SuperAvantaj
sau Claude, cel care valorează mai mult) și câte unul de ~50 și ~100. Când unul se pierde, la rularea următoare intră altul.

1.01.2027, seara (Alin: „îți las mâna liberă”): big win-ul de 4.000+ (1 din ~10.000) a ieșit din listă, rămâne la rubrica „Pe zile”; în locul lui
al doilea bilet de ~300–500, iar mizele de 5 / 3 / 2,5 au coborât la 3 / 2 / 2. Simulare pe 13 săptămâni, banca 700 de lei: șansa unui câștig de
peste 1.000 de lei 10% → 16%, banca ține 89% → 100%, se joacă ~58 de lei pe săptămână în loc de ~78. În medie lista tot pierde.

2.01.2027 (Alin: „dacă crezi că are mai multe șanse, fă așa”): ~100 și unul din cele două de ~300–500 se iau întâi din SuperAvantaj, singura
sursă unde selecțiile au întors cam cât s-a pus pe ele; Claude și „Pe zile” intră doar când SuperAvantaj n-are bilet. Tot atunci, la cererea
lui: în zilele bune intră încă un bilet de ~10, cu 3 lei, în același buget.

2.01.2027, după-amiaza (Alin: „cele mai bune recomandări din toate generate, pe categoriile stabilite”): pe fiecare loc concurează biletele din
toate rubricile, iar fiecare selecție se cântărește la prețul Pinnacle de acum (``leg_value``), nu doar după mărimea cotei. Nu mai are nicio rubrică
întâietate. Robotul și Cornerele aleg și ele după preț de pe 2.01 (``best_price``); Muse intră doar când are un bilet cu adevărat bun. ``reserve`` = următorul bun din
fiecare categorie, pentru cine mai vrea un bilet: nu intră în buget și nici în bilanț.

Un bilet intrat în listă nu mai iese și nu-și mai schimbă miza; peste zi se completează doar rolurile rămase goale. Câștigul se socotește
la cotele de atunci. Alături se ține „modul vechi”: TOATE biletele făcute de aplicație în aceleași zile, câte ``OLD_LEI`` lei pe fiecare."""
from __future__ import annotations

import math
import sqlite3
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from betpredict.timeutil import RO_TZ, canon_utc

SINCE = "2027-01-01"
BUDGET = 65                              # lei pe săptămână, luni–duminică
DAY_CAP = 20
HOURS = (0, 21)                          # ora României: rularea de la miezul nopții face lista, următoarele completează ce lipsește (Alin, 2.01.2027)
MORNING = 8                              # lista făcută noaptea ia doar bilete care se mai pot pune la ora asta; tot atunci se termină orele de liniște
FLOOR = 0.80                             # sub atât la 1 leu biletul nu intră (big win e loterie: fără prag)
GOOD = 0.95                              # al doilea bilet de ~10 intră doar de la atât în sus: asta e „o zi bună”
RESERVE_FLOOR = 0.88
MARGIN_MIN = 20
KINDS = ("acca_super", "acca_corners", "acca_week", "acca_sa", "acca_r2", "claude", "muse")
OLD_LEI = 2
COMMON = 4                               # două bilete din listă au în comun cel mult un sfert din meciurile celui mai scurt (măcar unul);
LIST_CAP = 2                           # câte bilete din listă pot avea același meci (2.01.2027)
                                         # între un big win și celelalte nu contează: el iese așa de rar, că nu le strică șansele
CHART_DAYS = 120
KEEP_DAYS = 60


@dataclass(frozen=True)
class Role:
    id: str
    lei: float
    src: Tuple[Tuple[str, str], ...]     # (rubrica, treapta)
    daily: bool = False                  # True = unul pe zi; False = unul în așteptare, următorul când se încheie
    floor: float = FLOOR
    common: int = 1                      # câte meciuri comune se acceptă oricum cu alt bilet din listă, chiar dacă e mai mult de un sfert


ZECE = (("acca_sa", "sa10"), ("claude", "e10"), ("acca_r2", "r2_10"), ("acca_super", "s10"), ("acca_corners", "10"))
CINCIZECI = (("acca_sa", "sa50"), ("acca_r2", "r2_50"), ("acca_week", "w1"), ("acca_super", "s50"), ("acca_corners", "50"))
SUTA = (("acca_sa", "sa100"), ("claude", "e100"), ("acca_r2", "r2_100"), ("acca_super", "s100"), ("acca_corners", "100"), ("muse", "m100"))
TUN = (("acca_sa", "sa400"), ("claude", "week"), ("acca_week", "w2"), ("claude", "e500"), ("acca_super", "s500"), ("acca_corners", "500"), ("muse", "m500"))
ROLES = (Role("big1", 2, (("acca_week", "w4"),), floor=0.0),
         Role("big2", 2, (("acca_week", "w5"),), floor=0.0),
         Role("zece", 3, ZECE, daily=True),
         Role("cincizeci", 2, CINCIZECI), Role("suta", 2, SUTA), Role("tun", 2, TUN), Role("tun2", 2, TUN),
         Role("zece2", 3, ZECE, daily=True, floor=GOOD, common=2))
RESERVE = ("zece", "cincizeci", "suta", "tun")
BIG = ("big", "big1", "big2")          # „big” (4.000+) nu mai intră în listă; biletele puse deja se termină normal


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS list_day (day TEXT PRIMARY KEY, created_at TEXT NOT NULL) WITHOUT ROWID")
    conn.execute("""CREATE TABLE IF NOT EXISTS list_ticket (ticket_id INTEGER PRIMARY KEY, day TEXT NOT NULL, role TEXT NOT NULL, lei REAL NOT NULL,
                    value REAL NOT NULL, p REAL NOT NULL, pays REAL NOT NULL, ratio REAL NOT NULL, added_at TEXT NOT NULL)""")


def value(t: Dict[str, Any]) -> Optional[float]:
    """Cât valorează 1 leu pe bilet la cotele de acum (``ticketValue`` din aplicație); None = nu se poate pune sau nu e măsurat."""
    from betpredict.builder.calea100 import bonus_on
    from betpredict.builder.r2_tickets import _back

    legs, play = t.get("legs") or [], t.get("play")
    if not legs or any(l.get("result") or l.get("postponed") or l.get("market") == "boost" or not (l.get("odds") or 0) > 1 for l in legs):
        return None
    if len({l["match_id"] for l in legs}) < len(legs) or play and play.get("missing"):
        return None
    odds = [float(l["odds"]) for l in legs]
    sa = [bool(l.get("sa")) or t.get("kind") == "acca_sa" for l in legs]
    total, bonus = math.prod(odds), t.get("superbonus")
    v = math.prod(l.get("q") or (1.0 if s and o <= 2.4 else _back(o)) for l, o, s in zip(legs, odds, sa))
    v *= 1 + (bonus_on(odds) if bonus is None else bonus) * (total - 1) / total * 0.96 ** sum(sa)
    return v * min(1.0, play["pays"] / play["pays_was"]) if play and (play.get("pays_was") or 0) > 0 else v


def first_kick(t: Dict[str, Any]) -> str:
    return min((canon_utc(l["kickoff_utc"]) if l.get("kickoff_utc") else "" for l in t.get("legs") or [{}]), default="")


def morning(day: str) -> str:
    return canon_utc(datetime.fromisoformat(day).replace(hour=MORNING, tzinfo=RO_TZ).isoformat())


def _ids(t: Dict[str, Any]) -> Set[int]:
    return {l["match_id"] for l in t["legs"]}


def _best(tickets: Sequence[Dict[str, Any]], r: Role, taken: Sequence[Dict[str, Any]], start: str, floor: float) -> Optional[Dict[str, Any]]:
    """Cel mai valoros bilet pentru un loc: se mai poate pune și nu repetă prea multe meciuri din celelalte."""
    daily, best = next(x.id for x in ROLES if x.daily), None
    for t in tickets:
        if (t.get("kind"), t.get("variant")) not in r.src or t.get("status") not in (None, "pending") or first_kick(t) <= start:
            continue
        v, ids = value(t), _ids(t)
        if v is None or v < floor or any(len(ids & x["ids"]) > max(1 if x["role"] == daily else r.common, min(len(ids), len(x["ids"])) // COMMON)
                                         for x in taken if x["live"] and (x["role"] in BIG) == (r.id in BIG)):
            continue
        # un meci stă pe cel mult LIST_CAP bilete din listă, cât timp există un alt bilet bun pe locul ăsta
        crowded = any(sum(m in x["ids"] for x in taken if x["live"]) >= LIST_CAP for m in ids)
        key = (not crowded, v, t.get("p_ticket") or 0)
        if best is None or key > best[0]:
            best = (key, {"t": t, "role": r.id, "lei": r.lei, "value": v})
    return best[1] if best else None


def _start(now: datetime) -> str:
    return max(canon_utc((now + timedelta(minutes=MARGIN_MIN)).isoformat()), morning(now.astimezone(RO_TZ).date().isoformat()))


def choose(tickets: Sequence[Dict[str, Any]], now: datetime, taken: Sequence[Dict[str, Any]] = ()) -> List[Dict[str, Any]]:
    """Ce se adaugă azi la listă. ``taken`` = ce e deja în listă: {day, role, lei, live, ids}, din toate zilele."""
    today = now.astimezone(RO_TZ).date()
    monday = today - timedelta(days=today.weekday())
    taken, out = list(taken), []
    # din banii săptămânii rămâne loc pentru biletul zilnic de ~10 până duminică; altfel se terminau vineri și lipsea tocmai el
    daily = next(r for r in ROLES if r.daily)
    for r in ROLES:
        keep = daily.lei * (6 - today.weekday() + (not any(x["role"] == daily.id and x["day"] == today.isoformat() for x in taken)))
        if any(x["day"] == today.isoformat() if r.daily else x["live"] for x in taken if x["role"] == r.id):
            continue
        left = min(DAY_CAP - sum(x["lei"] for x in taken if x["day"] == today.isoformat()),
                   BUDGET - sum(x["lei"] for x in taken if x["day"] >= monday.isoformat()) - (0 if r is daily else keep))
        got = _best(tickets, r, taken, _start(now), r.floor) if r.lei <= left else None
        if got:
            out.append(got)
            taken.append({"day": today.isoformat(), "role": r.id, "lei": r.lei, "live": True, "ids": _ids(got["t"])})
    return out


def reserve(tickets: Sequence[Dict[str, Any]], now: datetime, taken: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Următorul bilet bun din fiecare categorie, din ce n-a intrat în listă; cu meciuri în mare parte diferite de lista și de celelalte rezerve."""
    taken, out = list(taken), []
    for r in (x for x in ROLES if x.id in RESERVE):
        got = _best(tickets, r, taken, _start(now), RESERVE_FLOOR)
        if got:
            out.append(got)
            taken.append({"role": r.id, "live": True, "ids": _ids(got["t"])})
    return out


def _taken(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    legs: Dict[int, Set[int]] = defaultdict(set)
    for tid, mid in conn.execute("SELECT l.ticket_id, l.match_id FROM list_ticket p JOIN ticket_leg l ON l.ticket_id=p.ticket_id"):
        legs[tid].add(mid)
    return [{"id": r[0], "day": r[1], "role": r[2], "lei": r[3], "live": bool(r[4]), "ids": legs[r[0]]} for r in conn.execute(
        """SELECT p.ticket_id, p.day, p.role, p.lei, t.status='pending' AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost')
           FROM list_ticket p JOIN ticket t ON t.id=p.ticket_id""")]


def ticket_docs(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    """Biletele în joc din rubricile care pot intra în listă."""
    from betpredict.publish.outputs import ticket_json

    src = sorted({s for r in ROLES for s in r.src})
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    return [ticket_json(conn, r, with_reasons=False) for r in cur.execute(
        f"SELECT * FROM ticket WHERE status='pending' AND ({' OR '.join(['(kind=? AND variant=?)'] * len(src))}) ORDER BY id", [x for s in src for x in s]).fetchall()]


def save(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Optional[int]:
    """Face lista de azi sau completează rolurile goale; întoarce câte bilete a adăugat (None = nu e ora)."""
    now = now or datetime.now(timezone.utc)
    ro, at = now.astimezone(RO_TZ), now.isoformat(timespec="seconds").replace("+00:00", "Z")
    day = ro.date().isoformat()
    ensure(conn)
    if day < SINCE or not HOURS[0] <= ro.hour < HOURS[1]:
        return None
    taken = _taken(conn)
    old = {x["id"] for x in taken}
    got = choose([t for t in ticket_docs(conn) if t["id"] not in old], now, taken)
    with conn:
        conn.execute("INSERT OR IGNORE INTO list_day VALUES (?,?)", (day, at))
        for x in got:
            t, play = x["t"], x["t"].get("play") or {}
            ratio = play["pays"] / play["pays_was"] if play.get("pays_was") else 1.0
            pays = play.get("pays") or t["total_odds"] + (t.get("superbonus") or 0) * (t["total_odds"] - 1)
            conn.execute("INSERT INTO list_ticket VALUES (?,?,?,?,?,?,?,?,?)",
                         (t["id"], day, x["role"], x["lei"], round(x["value"], 4), t.get("p_ticket") or 0, round(pays, 2), round(ratio, 5), at))
    return len(got)


def _back(conn: sqlite3.Connection, r: sqlite3.Row) -> Optional[float]:
    """Cât s-a întors la 1 leu, ca la Superbet; None = încă în joc."""
    from betpredict.settle import leg_factor, settled_odds, won_multiplier

    st = r["status"]
    if st == "won":
        if r["kind"] == "muse":  # biletele Muse vin fără SuperBonus scris; Superbet îl plătește și pe ele
            from betpredict.builder.calea100 import bonus_on

            legs = conn.execute("SELECT odds, result, market FROM ticket_leg WHERE ticket_id=?", (r["id"],)).fetchall()
            o = settled_odds(conn, r["id"]) or r["total_odds"] or 0
            return o + bonus_on([leg_factor(x[1], x[0]) or 0.0 for x in legs], [str(x[2]).startswith("boost") for x in legs]) * max(0.0, o - 1)
        return won_multiplier(conn, r["id"], r["total_odds"], r["notes"])
    return 1.0 if st == "void" else (settled_odds(conn, r["id"]) or 0.0) if st == "partial" else 0.0 if st == "lost" else None


def _ro_day(at: Optional[str]) -> str:
    return datetime.fromisoformat(at.replace("Z", "+00:00")).astimezone(RO_TZ).date().isoformat() if at else ""


def _sum(xs: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    done = [x for x in xs if x["back"] is not None]
    return {"made": len(xs), "n": len(done), "won": sum(x["status"] == "won" for x in done), "pending": len(xs) - len(done),
            "lei": round(sum(x["lei"] for x in done), 2), "back": round(sum(x["back"] for x in done), 2), "hits": sum(x["back"] >= 500 for x in done)}


def week(conn: sqlite3.Connection, first: str, last: str) -> Dict[str, Any]:
    """Biletele intrate în listă între două zile: câți lei, cât s-a întors până acum, câte sunt încă în joc."""
    ensure(conn)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    got = [(r["lei"], _back(conn, r), r["ratio"] if r["status"] == "won" else 1) for r in cur.execute(
        "SELECT p.lei, p.ratio, t.* FROM list_ticket p JOIN ticket t ON t.id=p.ticket_id WHERE p.day BETWEEN ? AND ?", (first, last)).fetchall()]
    return {"made": len(got), "lei": round(sum(x[0] for x in got), 2), "back": round(sum(l * b * k for l, b, k in got if b is not None), 2),
            "pending": sum(b is None for _, b, _ in got)}


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """api/stats/plan.json: lista de azi, biletele din listă încă în joc și bilanțul ei față de „modul vechi”."""
    from betpredict.publish.outputs import ticket_json

    now = now or datetime.now(timezone.utc)
    today = now.astimezone(RO_TZ).date().isoformat()
    ensure(conn)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    saved = dict(conn.execute("SELECT day, created_at FROM list_day").fetchall())
    days: Dict[str, Dict[str, Any]] = {d: {"day": d, "tickets": []} for d in sorted(saved)}
    rank = {r: i for i, r in enumerate(("big", *(x.id for x in ROLES)))}
    mine, live = [], []
    for r in sorted(cur.execute("""SELECT p.day AS pday, p.role, p.lei, p.value, p.p, p.pays, p.ratio, p.added_at, t.*,
                                          EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost') AS dead
                                   FROM list_ticket p JOIN ticket t ON t.id=p.ticket_id""").fetchall(), key=lambda r: (r["pday"], rank.get(r["role"], 9))):
        b = _back(conn, r)
        t = ticket_json(conn, r, with_reasons=False)
        x = {"id": r["id"], "role": r["role"], "kind": t["kind"], "variant": t["variant"], "target_odds": t["target_odds"], "variant_label": t["variant_label"],
             "odds": t["total_odds"], "legs": t["legs_count"], "lei": r["lei"], "value": r["value"], "p": r["p"], "pays": r["pays"], "first_kick": first_kick(t),
             "added_at": r["added_at"], "status": r["status"] if b is not None else "pending",
             "back": None if b is None else round(r["lei"] * b * (r["ratio"] if r["status"] == "won" else 1), 2)}
        mine.append({**x, "at": _ro_day(r["settled_at"])})
        days[r["pday"]]["tickets"].append(x)
        if r["pday"] == today or b is None and not r["dead"]:
            live.append({"day": r["pday"], "role": r["role"], "lei": r["lei"], "ticket": {k: v for k, v in t.items() if k != "reasons"}})
    listed = {x["id"] for x in mine}
    more = [{"day": today, "role": x["role"], "lei": x["lei"], "ticket": {k: v for k, v in x["t"].items() if k != "reasons"}}
            for x in reserve([t for t in ticket_docs(conn) if t["id"] not in listed], now, _taken(conn))]
    first = min(saved, default=None)
    old = []
    if first:
        for r in cur.execute(f"""SELECT * FROM ticket WHERE day>=? AND status!='replaced' AND kind IN ({','.join('?' * len(KINDS))}) AND COALESCE(variant,'')!='r43'
                                 AND COALESCE(json_extract(notes,'$.extra'),0)=0 AND (kind IN ('acca_sa','acca_r2') OR COALESCE(json_extract(notes,'$.test'),0)=0)""",
                             (first, *KINDS)).fetchall():
            b = _back(conn, r)
            old.append({"lei": OLD_LEI, "status": r["status"], "back": None if b is None else round(OLD_LEI * b, 2), "at": _ro_day(r["settled_at"])})
    chart, a, o = [], 0.0, 0.0
    for d in sorted({x["at"] for x in (*mine, *old) if x["back"] is not None and x["at"]}):
        a += sum(x["back"] - x["lei"] for x in mine if x["back"] is not None and x["at"] == d)
        o += sum(x["back"] - x["lei"] for x in old if x["back"] is not None and x["at"] == d)
        chart.append({"day": d, "list": round(a, 2), "old": round(o, 2)})
    done = [x for x in mine if x["back"] is not None]
    now_d = date.fromisoformat(today)
    monday = (now_d - timedelta(days=now_d.weekday())).isoformat()
    return {"schema": "betpredict.plan.v2", "since": first or SINCE, "budget": BUDGET, "day": today, "saved_at": saved.get(today),
            "today": (days.get(today) or {}).get("tickets"), "live": live, "more": more, "week_lei": sum(x["lei"] for d in days.values() if d["day"] >= monday for x in d["tickets"]),
            "total": {"days": len(days), **_sum(mine), "won_exp": round(sum(x["p"] for x in done), 2), "back_exp": round(sum(x["lei"] * x["value"] for x in done), 2)},
            "old": {"stake": OLD_LEI, **_sum(old)},
            "roles": [{"role": k, **_sum(xs), "won_exp": round(sum(x["p"] for x in xs if x["back"] is not None), 2)}
                      for k in rank for xs in [[x for x in mine if x["role"] == k]] if xs or k != "big"],
            "chart": chart[-CHART_DAYS:], "days": list(days.values())[:-KEEP_DAYS - 1:-1],
            "ids": sorted(x["id"] for x in mine)}
