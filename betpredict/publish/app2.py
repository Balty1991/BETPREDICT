"""api/app2/*.json — datele pentru a doua aplicație (doar informativă): șansele meciurilor, bilete exemplu și istoricul.

Fără cote de la case de pariuri și fără linkuri: doar șanse. Forma fișierelor:
  meciuri.json    meciurile de ieri până peste 5 zile: {id, t (UTC), d (ziua în România), l ligă, c țară, h, a, p {1, X, 2, gg, o1.5, o2.5, o3.5},
                  k predicția principală, kp șansa ei, xg golurile așteptate, s? scorul final, g? tabelul 5×5 în %, hi/ai? forma, hh? meciuri directe}
  rezultate.json  predicțiile din ultimele 14 zile cu meciuri: {d, h, a, s, l, k, p, w 1 = a ieșit}
  rezumat.json    {gen, live_from, tickets, stats}
Predicția principală = varianta cu șansa cea mai mare între 50% și 75%. Se salvează la fiecare rulare până la start (``app2_pick``), iar istoricul
o folosește pe cea salvată. La meciurile de dinainte de ``live_from`` regula e aplicată ulterior, pe șansele salvate atunci."""
from __future__ import annotations

import collections
import json
import math
import random
import re
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from betpredict.timeutil import RO_TZ, canon_utc

SINCE = "2026-11-12T22:00:00Z"
AHEAD = 5
LO, HI = 0.50, 0.75
LINES = (1.5, 2.5, 3.5)
DAYS = 14
ZI = ("luni", "marți", "miercuri", "joi", "vineri", "sâmbătă", "duminică")
TARI = {"England": "Anglia", "Scotland": "Scoția", "Spain": "Spania", "Italy": "Italia", "Germany": "Germania", "France": "Franța", "Portugal": "Portugalia",
        "Turkey": "Turcia", "Netherlands": "Olanda", "Belgium": "Belgia", "Czech Republic": "Cehia", "Austria": "Austria", "Slovakia": "Slovacia",
        "Sweden": "Suedia", "Mexico": "Mexic", "Saudi Arabia": "Arabia Saudită", "Greece": "Grecia", "Egypt": "Egipt", "Morocco": "Maroc", "Europe": "Europa",
        "International": "Internațional", "North & Central America": "America de Nord și Centrală"}
# case de pariuri din numele ligilor: aplicația nu arată niciuna
CASE = re.compile(r"\s*\b(Betclic|Stoiximan|Betano|Betway|Betsson|Superbet|Unibet|Bwin|Fortuna|Tipsport)\b\s*", re.I)
TOP = ("Premier League", "La Liga", "Serie A", "Bundesliga", "Ligue 1", "Liga Portugal", "Championship", "Scottish Premiership", "Segunda División",
       "Ligue 2", "Serie B", "Saudi Pro League", "League One", "League Two")
KEY = {("1x2", "HOME"): "1", ("1x2", "AWAY"): "2", ("double_chance", "1X"): "1X", ("double_chance", "X2"): "X2", ("btts", "YES"): "gg", ("btts", "NO"): "ng"}


def league(name: Optional[str]) -> str:
    return CASE.sub(" ", name or "").strip()


def ensure(conn: sqlite3.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS app2_pick (match_id INTEGER PRIMARY KEY, k TEXT NOT NULL, p REAL NOT NULL, first_at TEXT NOT NULL, at TEXT NOT NULL)")
    conn.execute("CREATE TABLE IF NOT EXISTS app2_ticket (day TEXT NOT NULL, pos INTEGER NOT NULL, name TEXT NOT NULL, legs TEXT NOT NULL, PRIMARY KEY (day, pos)) WITHOUT ROWID")


def probs(m: Dict[str, Any]) -> Tuple[Dict[str, float], Optional[List[List[float]]]]:
    """Șansele unui meci: din tabelul de scoruri, apoi din cote fără marjă, peste care vin predicțiile publicate."""
    pub = {(p["market"], float(p["line"] or 0), p["selection"]): p["p"] for p in m["predictions"] if p["p"]}
    g, o, q = (m.get("model") or {}).get("score_grid"), m.get("odds") or {}, {}
    if g:
        s = sum(map(sum, g))

        def f(t):
            return sum(x for i, r in enumerate(g) for j, x in enumerate(r) if t(i, j)) / s
        q = {"1": f(lambda i, j: i > j), "X": f(lambda i, j: i == j), "2": f(lambda i, j: i < j), "gg": f(lambda i, j: i and j)}
        q.update({f"o{ln}": f(lambda i, j, ln=ln: i + j > ln) for ln in LINES})

    def fair(key: str, n: int) -> Dict[str, float]:
        d = {k: v for k, v in (o.get(key) or {}).items() if v and v > 1}
        return {k: 1 / v / sum(1 / x for x in d.values()) for k, v in d.items()} if len(d) == n else {}
    d = fair("1x2", 3)
    if "1" not in q and d:
        q.update({"1": d["HOME"], "X": d["DRAW"], "2": d["AWAY"]})
    for key, mk, ln, yes, no in [("gg", "btts", 0.0, "YES", "NO")] + [(f"o{ln}", f"over_under_{ln}", ln, "OVER", "UNDER") for ln in LINES]:
        d = fair(mk, 2)
        if key not in q and d:
            q[key] = d[yes]
        mk = mk if key == "gg" else "over_under"
        if (mk, ln, yes) in pub or (mk, ln, no) in pub:
            q[key] = pub[mk, ln, yes] if (mk, ln, yes) in pub else 1 - pub[mk, ln, no]
    if "1" in q:  # „nu pierde” publicat → victoria celeilalte echipe
        dc = [pub.get(("double_chance", 0.0, s)) for s in ("X2", "12", "1X")]
        w = [1 - x if x else q[k] for x, k in zip(dc, "1X2")]
        q.update({k: x / sum(w) for k, x in zip("1X2", w)})
    return q, g


def options(q: Dict[str, float]) -> Dict[str, float]:
    r = {"1": q["1"], "2": q["2"], "1X": q["1"] + q["X"], "X2": q["X"] + q["2"]} if "1" in q else {}
    if "gg" in q:
        r.update(gg=q["gg"], ng=1 - q["gg"])
    for ln in LINES:
        if f"o{ln}" in q:
            r.update({f"o{ln}": q[f"o{ln}"], f"u{ln}": 1 - q[f"o{ln}"]})
    return r


def main_pick(r: Dict[str, float]) -> Tuple[str, float]:
    c = {k: v for k, v in r.items() if LO <= v <= HI} or r
    k = max(c, key=c.get)
    return k, c[k]


def won(k: str, h: int, a: int) -> bool:
    if k[0] in "ou":
        return (h + a > float(k[1:])) == (k[0] == "o")
    return {"1": h > a, "2": a > h, "1X": h >= a, "X2": a >= h, "gg": h > 0 and a > 0, "ng": not (h > 0 and a > 0)}[k]


def goals(q: Dict[str, float], g: Optional[List[List[float]]]) -> Optional[float]:
    """Golurile așteptate: din tabelul de scoruri; fără el, din șansa de peste 2,5 (Poisson)."""
    if g:
        return round(sum((i + j) * x for i, r in enumerate(g) for j, x in enumerate(r)) / sum(map(sum, g)), 2)
    if "o2.5" not in q:
        return None
    lo, hi = 0.2, 7.0
    for _ in range(40):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if 1 - math.exp(-m) * (1 + m + m * m / 2) < q["o2.5"] else (lo, m)
    return round(lo, 2)


def match_doc(m: Dict[str, Any], saved: Dict[int, Tuple[str, float]], started: bool) -> Optional[Dict[str, Any]]:
    if m["status"] in ("postponed", "cancelled", "canceled", "abandoned", "unresolved"):
        return None
    q, g = probs(m)
    xg = goals(q, g)
    if "1" not in q or xg is None:
        return None
    k, p = main_pick(options(q))
    if started:  # după start rămâne predicția salvată înainte
        if m["id"] not in saved:
            return None
        k, p = saved[m["id"]]
    cx, lg = m.get("context") or {}, m["league"]
    x: Dict[str, Any] = {"id": m["id"], "t": canon_utc(m["kickoff_utc"]), "d": datetime.fromisoformat(canon_utc(m["kickoff_utc"]).replace("Z", "+00:00")).astimezone(RO_TZ).date().isoformat(),
                         "l": league(lg["name"]), "c": TARI.get(lg.get("country") or "", lg.get("country")), "h": m["home"]["name"], "a": m["away"]["name"],
                         "p": {i: round(v, 3) for i, v in q.items()}, "k": k, "kp": round(p, 3), "xg": xg}
    ft = (m.get("score") or {}).get("ft") if isinstance(m.get("score"), dict) else None
    if ft and m["status"] == "finished":
        x["s"] = ft
    if g:
        s = sum(map(sum, g))
        x["g"] = [[round(v / s * 100, 1) for v in r[:5]] for r in g[:5]]
    fo, st = cx.get("form") or {}, cx.get("standings") or {}
    for side in ("home", "away"):
        z: Dict[str, Any] = {}
        f, t = fo.get(side) or {}, st.get(side) or {}
        if f.get("sequence"):
            z.update(f=f["sequence"][:6], gf=f.get("gf"), ga=f.get("ga"), n=f.get("played"))
        if t.get("position"):
            z.update(pos=t["position"], pt=t.get("points"))
        if z:
            x[side[0] + "i"] = z
    hh = (cx.get("h2h") or {}).get("recent") or []
    if hh:
        x["hh"] = [[r["date"], r["home"], r["away"], r["score"]] for r in hh[:4]]
    return x


def example(ms: List[Dict[str, Any]], days: List[str], lo: float, hi: float, n: int, seed: str, used: set, now: str) -> Optional[List[list]]:
    """Un bilet exemplu cu cota corectă între ``lo`` și ``hi``: ligi mari, piețe amestecate, meciuri nefolosite la celelalte exemple."""
    rnd, best = random.Random(seed), None
    pool = {x["id"]: (x, [(k, v) for k, v in options(x["p"]).items() if 0.56 <= v <= 0.74]) for x in ms if x["d"] in days and x["id"] not in used and "g" in x and x["t"] > now}
    pool = {i: v for i, v in pool.items() if v[1]}
    if len(pool) < n:
        return None
    rank = {i: TOP.index(x["l"]) if x["l"] in TOP else 40 for i, (x, _) in pool.items()}
    for _ in range(8000):
        s = [(pool[i][0], *rnd.choice(pool[i][1])) for i in rnd.sample(list(pool), n)]
        if not lo <= 1 / math.prod(v for *_, v in s) <= hi:
            continue
        lg = collections.Counter(x["l"] for x, *_ in s)
        mk = collections.Counter(kind(k) for _, k, _ in s)
        score = -sum(rank[x["id"]] for x, *_ in s) / n - 3 * max(0, max(lg.values()) - 2) - 2 * max(0, max(mk.values()) - math.ceil(n / 2)) - (5 if len(mk) < 2 else 0)
        if best is None or score > best[0]:
            best = (score, s)
    if not best:
        return None
    used.update(x["id"] for x, *_ in best[1])
    return [[x["id"], k] for x, k, _ in sorted(best[1], key=lambda z: z[0]["t"])]


def kind(k: str) -> str:
    return "Goluri" if k[0] in "ou" else "Marchează ambele" if k in ("gg", "ng") else "Victorie" if k in ("1", "2") else "Echipa nu pierde"


def tickets(conn: sqlite3.Connection, ms: List[Dict[str, Any]], today: date, now: str) -> List[Dict[str, Any]]:
    """Exemplele zilei: alese o dată, la prima rulare din zi, apoi nu se mai schimbă."""
    day = today.isoformat()
    if not conn.execute("SELECT 1 FROM app2_ticket WHERE day=?", (day,)).fetchone():
        d = [(today + timedelta(days=i)) for i in range(5)]
        iso, used, out = [x.isoformat() for x in d], set(), []
        for name, days, lo, hi, n in ((f"Bilet de ~10, {ZI[d[0].weekday()]}", iso[:1], 9.2, 11, 5),
                                      (f"Bilet de ~10, {ZI[d[1].weekday()]}–{ZI[d[3].weekday()]}", iso[1:4], 9.2, 11, 5),
                                      (f"Bilet lung de ~50, {ZI[d[0].weekday()]}–{ZI[d[4].weekday()]}", iso, 45, 56, 9)):
            legs = example(ms, days, lo, hi, n, f"{day}|{name}", used, now)
            if legs:
                out.append((name, legs))
        with conn:
            conn.executemany("INSERT INTO app2_ticket VALUES (?,?,?,?)", [(day, i, n, json.dumps(legs)) for i, (n, legs) in enumerate(out)])
    known = {x["id"] for x in ms}
    got = [(n, json.loads(legs)) for n, legs in conn.execute("SELECT name, legs FROM app2_ticket WHERE day=? ORDER BY pos", (day,))]
    return [{"n": n, "legs": legs} for n, legs in got if all(i in known for i, _ in legs)]


def history(conn: sqlite3.Connection, live_from: str) -> List[Dict[str, Any]]:
    """Predicțiile principale ale meciurilor terminate, cele mai noi primele."""
    best: Dict[int, tuple] = {}
    for mid, mk, ln, sel, p in conn.execute(
            f"""SELECT p.match_id, p.market, p.line, p.selection, p.p_calibrated FROM prediction p JOIN match m ON m.id=p.match_id
                WHERE m.ft_home IS NOT NULL AND m.kickoff_utc>=? AND m.kickoff_utc<? AND p.result IN ('won','lost') AND p.p_calibrated BETWEEN {LO} AND {HI}""",
            (SINCE, live_from)):
        k = KEY.get((mk, sel)) or (f"{'o' if sel == 'OVER' else 'u'}{float(ln)}" if mk == "over_under" and ln in LINES else None)
        if k and p > best.get(mid, ("", 0))[1]:
            best[mid] = (k, p)
    best.update({i: (k, p) for i, k, p in conn.execute("SELECT match_id, k, p FROM app2_pick") if LO <= p <= HI})
    out = []
    for r in conn.execute("""SELECT m.id, m.kickoff_utc, m.home_name, m.away_name, m.ft_home, m.ft_away, l.name FROM match m LEFT JOIN league l ON l.id=m.league_id
                             WHERE m.ft_home IS NOT NULL AND m.status='finished' AND m.kickoff_utc>=? ORDER BY m.kickoff_utc DESC, m.id""", (SINCE,)):
        if r[0] in best:
            k, p = best[r[0]]
            day = datetime.fromisoformat(canon_utc(r[1]).replace("Z", "+00:00")).astimezone(RO_TZ).date().isoformat()
            out.append({"d": day, "h": r[2], "a": r[3], "s": [r[4], r[5]], "l": league(r[6]), "k": k, "p": round(p, 3), "w": int(won(k, r[4], r[5]))})
    return out


def _sum(x: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {"n": len(x), "p": round(sum(y["p"] for y in x) / len(x), 4), "w": sum(y["w"] for y in x)}


def stats(hist: List[Dict[str, Any]]) -> Dict[str, Any]:
    by_day = collections.defaultdict(list)
    for y in hist:
        by_day[y["d"]].append(y)
    bands = [(n, [y for y in hist if a <= y["p"] < b]) for n, a, b in (("50–60%", .5, .6), ("60–65%", .6, .65), ("65–70%", .65, .7), ("70–75%", .7, .76))]
    kinds = [(g, [y for y in hist if kind(y["k"]) == g]) for g in ("Goluri", "Echipa nu pierde", "Victorie", "Marchează ambele")]
    return {"from": hist[-1]["d"], "to": hist[0]["d"], "all": _sum(hist), "b": [{"x": n, **_sum(x)} for n, x in bands if x],
            "k": [{"x": n, **_sum(x)} for n, x in kinds if x], "days": [{"d": d, **_sum(by_day[d])} for d in sorted(by_day, reverse=True)[:DAYS]]}


def _day(conn: sqlite3.Connection, day: date, now: datetime, days_dir: Optional[Path]) -> List[Dict[str, Any]]:
    """Meciurile zilei: din fișierul scris la rularea asta, altfel din bază (o zi durează ~1 s)."""
    from betpredict.publish.day import build_day

    f = days_dir / f"{day.isoformat()}.json" if days_dir else None
    if f and f.exists():
        d = json.loads(f.read_text(encoding="utf-8"))
        if datetime.fromisoformat(d["generated_at"].replace("Z", "+00:00")) >= now - timedelta(minutes=20):
            return d["matches"]
    return build_day(conn, day)["matches"]


def docs(conn: sqlite3.Connection, now: Optional[datetime] = None, days_dir: Optional[Path] = None) -> Dict[str, Any]:
    """Cele trei fișiere; salvează predicțiile principale ale meciurilor neîncepute."""
    now = now or datetime.now(timezone.utc)
    at, today = now.isoformat(timespec="seconds").replace("+00:00", "Z"), now.astimezone(RO_TZ).date()
    ensure(conn)
    first = conn.execute("SELECT MIN(first_at) FROM app2_pick").fetchone()[0]
    live_from = first or at
    # la prima rulare, meciurile deja începute nu au predicție salvată: intră doar în istoric
    saved = {i: (k, p) for i, k, p in conn.execute("SELECT match_id, k, p FROM app2_pick")}
    ms = [x for o in range(-1, AHEAD + 1) for m in _day(conn, today + timedelta(days=o), now, days_dir)
          for x in [match_doc(m, saved, canon_utc(m["kickoff_utc"]) <= at)] if x]
    with conn:
        conn.executemany("""INSERT INTO app2_pick VALUES (?,?,?,?,?) ON CONFLICT(match_id) DO UPDATE SET k=excluded.k, p=excluded.p, at=excluded.at""",
                         [(x["id"], x["k"], x["kp"], at, at) for x in ms if x["t"] > at])
    hist = history(conn, live_from)
    out = {"meciuri": ms, "rezumat": {"gen": at, "live_from": live_from, "tickets": tickets(conn, ms, today, at), "stats": stats(hist) if hist else None}}
    last = {z["d"] for z in out["rezumat"]["stats"]["days"]} if hist else set()
    return {**out, "rezultate": [y for y in hist if y["d"] in last]}


def publish(conn: sqlite3.Connection, out_root: Path) -> None:
    from betpredict.publish.day import write_json

    for name, d in docs(conn, days_dir=out_root / "api" / "days").items():
        write_json(out_root / "api" / "app2" / f"{name}.json", d)
