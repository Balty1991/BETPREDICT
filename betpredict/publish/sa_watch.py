"""Verificarea zilnică a ofertei SuperAvantaj (28.12.2026, aprobată de Alin): trei rubrici se bazează pe ea, deci se măsoară singură.

La fiecare meci terminat din ofertă se ține, pentru „1” și „2” la cote 1,30–2,40, ultima cotă Superbet dinaintea meciului, șansa corectă
Pinnacle și șansa salvării. De aici ies trei semne:
  * rezultatele: cât s-a întors din 1 leu față de calcul (încet: ±3 bani după 40 de zile);
  * prețul: cât valorează pariul după cotele Superbet din ultimele zile (repede: 0,997–1,009 în fiecare săptămână din 19.11–28.12);
  * oferta: ligile unde toate meciurile aveau SuperAvantaj și acum nu mai au.
Un semn rău nu oprește nimic singur; aplicația îl arată sus, la Acasă și la rubrică."""
from __future__ import annotations

import math
import sqlite3
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

from betpredict.timeutil import canon_utc

SINCE = "2026-11-19"
ODDS = (1.30, 2.40)
PER_RUN = 250                    # meciuri noi pe rulare; istoricul se completează în câteva rulări
RECENT_D, PRICE_D = 28, 10
Z = 3.0
MIN_RESULTS, MIN_PRICE = 100, 40
LOW_PRICE = 0.985                # sub atât, SuperAvantajul nu mai acoperă marja
LEAGUE_MIN, OFFER_D = 5, 4


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS sa_watch (match_id INTEGER NOT NULL, side INTEGER NOT NULL, kickoff_utc TEXT NOT NULL, price REAL,
                    p REAL, extra REAL, won INTEGER, PRIMARY KEY (match_id, side)) WITHOUT ROWID""")


def update(conn: sqlite3.Connection, now: datetime, per_run: int = PER_RUN) -> int:
    """Adaugă meciurile terminate din ofertă. Fără preț la start, meciul se notează gol, ca să nu fie căutat mereu."""
    from betpredict.builder.claude_markets import RES, pinnacle_dist, sa_extra
    from betpredict.settle import FINAL_STATUSES, regulation_score

    ensure(conn)
    fin = ",".join("?" * len(FINAL_STATUSES))
    rows = conn.execute(
        f"""SELECT m.id, m.kickoff_utc, m.ft_home, m.ft_away, lower(m.status), m.raw_json FROM match m JOIN sb_flags f ON f.match_id=m.id AND f.sa=1
            WHERE lower(m.status) IN ({fin}) AND m.ft_home IS NOT NULL AND m.ft_away IS NOT NULL AND m.kickoff_utc>=? AND m.kickoff_utc<=?
              AND m.id NOT IN (SELECT match_id FROM sa_watch) ORDER BY m.kickoff_utc DESC LIMIT ?""",
        (*FINAL_STATUSES, SINCE, canon_utc(now.isoformat()), per_run)).fetchall()
    out = []
    for mid, ko, fh, fa, status, raw in rows:
        h, a = regulation_score(fh, fa, status, raw)
        try:
            price = dict(conn.execute("SELECT outcome, price FROM sb_offer_close WHERE match_id=? AND market_name='Final'", (mid,)).fetchall())
        except sqlite3.OperationalError:  # bază fără nicio cotă de închidere încă
            return 0
        k = datetime.fromisoformat(ko.replace("Z", "+00:00"))
        g = pinnacle_dist(conn, mid, canon_utc((k - timedelta(hours=72)).isoformat()), canon_utc(k.isoformat())) if price and h is not None else None
        for i, oc in enumerate(("1", "2")):
            if g is None or not price.get(oc):
                out.append((mid, i, ko, None, None, None, None))
            else:
                out.append((mid, i, ko, float(price[oc]), round(float(g[RES == 2 * i].sum()), 5), round(sa_extra(g)[i], 5), int(h > a if i == 0 else a > h)))
    with conn:
        conn.executemany("INSERT OR REPLACE INTO sa_watch VALUES (?,?,?,?,?,?,?)", out)
    return len(rows)


def agg(rows: Sequence[Tuple]) -> Dict[str, Any]:
    """rows: (kickoff, cotă, șansă simplă, șansa salvării, câștigat la final, salvat)."""
    n = len(rows)
    if not n:
        return {"n": 0, "won": 0, "back": None, "se": None, "exp": None, "plain": None, "saved": 0, "saved_exp": 0.0}
    back = [o * bool(w or s) for _, o, _p, _e, w, s in rows]
    mean = sum(back) / n
    var = sum(o * o * (p + e) * (1 - p - e) for _, o, p, e, _w, _s in rows)  # din șanse, nu din rezultate: merge și la puține meciuri
    return {"n": n, "won": sum(bool(w or s) for *_, w, s in rows), "back": round(mean, 4), "se": round(math.sqrt(var) / n, 4), "exp": round(sum(o * (p + e) for _, o, p, e, *_ in rows) / n, 4),
            "plain": round(sum(o * p for _, o, p, *_ in rows) / n, 4), "saved": sum(bool(s) for *_, s in rows), "saved_exp": round(sum(e for _, _o, _p, e, *_ in rows), 1)}


def poisson_low(k: int, lam: float) -> float:
    """Șansa să iasă cel mult ``k`` când te aștepți la ``lam``."""
    return sum(math.exp(-lam + i * math.log(lam) - math.lgamma(i + 1)) for i in range(k + 1)) if lam > 0 else 1.0


def lost_leagues(conn: sqlite3.Connection, now: datetime) -> List[str]:
    """Ligile unde toate meciurile terminate au avut SuperAvantaj, iar cele din zilele următoare aproape deloc."""
    a, b = canon_utc(now.isoformat()), canon_utc((now + timedelta(days=OFFER_D)).isoformat())
    past, soon, name = defaultdict(list), defaultdict(list), {}
    for lg, nm, ko, sa in conn.execute("""SELECT m.league_id, l.name, m.kickoff_utc, f.sa FROM match m JOIN sb_flags f ON f.match_id=m.id LEFT JOIN league l ON l.id=m.league_id
                                          WHERE m.league_id IS NOT NULL AND m.kickoff_utc>=? AND m.kickoff_utc<=?""", (SINCE, b)):
        (soon if ko > a else past)[lg].append(sa)
        name[lg] = nm or str(lg)
    return sorted(name[k] for k, v in soon.items() if len(past[k]) >= LEAGUE_MIN and sum(past[k]) >= 0.9 * len(past[k]) and len(v) >= 2 and sum(v) < 0.5 * len(v))


def doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    from betpredict.ingest.superavantaj import led

    now = now or datetime.now(timezone.utc)
    update(conn, now)
    saved = led(conn)
    rows = [(ko, o, p, e, w, not w and (mid, side) in saved) for mid, side, ko, o, p, e, w in conn.execute(
        "SELECT match_id, side, kickoff_utc, price, p, extra, won FROM sa_watch WHERE price BETWEEN ? AND ? ORDER BY kickoff_utc", ODDS)]
    after = lambda d: [r for r in rows if r[0] >= canon_utc((now - timedelta(days=d)).isoformat())]  # noqa: E731
    total, recent, price = agg(rows), agg(after(RECENT_D)), agg(after(PRICE_D))
    fo = lambda x: f"{x:.2f}".replace(".", ",")  # noqa: E731
    alarms = []
    for x, when in ((total, "de la 19 noiembrie"), (recent, f"în ultimele {RECENT_D} de zile")):
        if x["n"] >= MIN_RESULTS and x["back"] < x["exp"] - Z * x["se"]:
            alarms.append({"code": "results", "text": f"SuperAvantaj întoarce mai puțin decât ar trebui: {fo(x['back'])} din 1 leu {when}, față de {fo(x['exp'])} după calcul."})
            break
    if recent["saved_exp"] >= 5 and poisson_low(recent["saved"], recent["saved_exp"]) < 0.005:
        alarms.append({"code": "saved", "text": f"SuperAvantaj a salvat doar {recent['saved']} pariuri în {RECENT_D} de zile, față de ~{recent['saved_exp']:.0f} după calcul."})
    if price["n"] >= MIN_PRICE and price["exp"] < LOW_PRICE:
        alarms.append({"code": "price", "text": f"Superbet a scăzut cotele la SuperAvantaj: 1 leu valorează acum {fo(price['exp'])} pe selecție."})
    gone = lost_leagues(conn, now)
    if gone:
        alarms.append({"code": "offer", "text": "Superbet nu mai dă SuperAvantaj la: " + ", ".join(gone[:4]) + (f" și încă {len(gone) - 4}" if len(gone) > 4 else "") + "."})
    return {"schema": "betpredict.sa_watch.v1", "generated_at": canon_utc(now.isoformat()), "since": SINCE, "odds": list(ODDS), "total": total, "recent": recent,
            "recent_days": RECENT_D, "price": price, "price_days": PRICE_D, "alarms": alarms}
