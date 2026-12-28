"""Ce ajută cu adevărat peste prețul pieței: fiecare sursă (Robot, BSD, media caselor, Elo, xG, șuturi) e pusă la proba Pinnacle.

Pe meciurile terminate din ultimele ``DAYS`` zile: ultimul preț Pinnacle dinainte de start, fără marjă, apoi același preț plus sursa.
Ponderea se învață pe prima jumătate a perioadei și se verifică pe a doua, pe victorie gazde, victorie oaspeți și peste 2,5 goluri.
O sursă „ajută” doar dacă pe a doua jumătate prognoza e mai bună clar peste noroc (z ≥ ``Z_OK``, erori pe meci, nu pe selecție).

Rulează săptămânal (sau la prima rulare, dacă lipsește) și se publică în ``api/stats/signals.json``. Nu schimbă singur biletele: doar arată ce merită folosit."""

from __future__ import annotations

import json
import math
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from betpredict.timeutil import canon_utc

DAYS, MIN_TEST, Z_OK = 180, 600, 2.5
KEYS = ("H", "A", "O25")
XG_ALPHA, XG_MIN = 0.12, 5
NAMES = {"consensus": "Media caselor", "bsd": "Prognoza BSD", "robot": "Modelul Robotului", "elo": "Elo (forța echipelor)",
         "xg": "xG (calitatea ocaziilor)", "shots": "Șuturi pe poartă"}


def _logit(p: float) -> float:
    p = min(0.999, max(0.001, p))
    return math.log(p / (1 - p))


def _fair(conn: sqlite3.Connection, mid: int, source: str, ko: str) -> Optional[Dict[str, float]]:
    from betpredict.builder.claude_tickets import devig

    d: Dict[tuple, float] = {}
    for mk, ln, oc, x in conn.execute(
            """SELECT market, line, UPPER(outcome), decimal FROM odds_snapshot WHERE match_id=? AND source=? AND period='FT'
               AND market IN ('1x2','over_under') AND observed_at<=? ORDER BY observed_at""", (mid, source, ko)):
        d[(mk, float(ln or 0), oc)] = float(x)
    a = [d.get(("1x2", 0.0, o)) for o in ("HOME", "DRAW", "AWAY")]
    b = [d.get(("over_under", 2.5, o)) for o in ("OVER", "UNDER")]
    if not all(a) or not all(b):
        return None
    h, _x, g = devig(a)
    return {"H": h, "A": g, "O25": devig(b)[0]}


def _robot(lh: float, la: float) -> Dict[str, float]:
    ph, pa = ([math.exp(-m) * m ** k / math.factorial(k) for k in range(11)] for m in (lh, la))
    g = np.outer(ph, pa)
    return {"H": float(np.tril(g, -1).sum()), "A": float(np.triu(g, 1).sum()), "O25": 1 - float(sum(g[i, j] for i in range(3) for j in range(3 - i)))}


def _form(rows: List[Tuple]) -> Dict[int, Tuple[float, float]]:
    """(diferența, suma) valorilor medii ale echipelor DINAINTEA fiecărui meci. rows: (id, gazde, oaspeți, valoare gazde, valoare oaspeți)."""
    st: Dict[Any, List[float]] = {}
    out = {}
    for mid, h, a, x, y in rows:
        s, t = st.get(h), st.get(a)
        if s and t and min(s[2], t[2]) >= XG_MIN:
            eh, ea = (s[0] + t[1]) / 2, (t[0] + s[1]) / 2
            out[mid] = (eh - ea, eh + ea)
        if x is None or y is None:
            continue
        for k, f, g in ((h, x, y), (a, y, x)):
            r = st.setdefault(k, [f, g, 0])
            r[0] += XG_ALPHA * (f - r[0])
            r[1] += XG_ALPHA * (g - r[1])
            r[2] += 1
    return out


def _fit(X: np.ndarray, y: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    b = np.zeros(X.shape[1])
    for _ in range(30):
        p = 1 / (1 + np.exp(-X @ b))
        H = X.T @ (X * (p * (1 - p))[:, None]) + 1e-6 * np.eye(len(b))
        b = b + np.linalg.solve(H, X.T @ (y - p))
    return b, np.sqrt(np.diag(np.linalg.inv(H)))


def evaluate(rows: List[Tuple[int, str, str, float, float, int]]) -> Dict[str, Any]:
    """rows: (meci, start, piață, șansa Pinnacle, semnal, rezultat 0/1). Semnalul e 0 când sursa nu are nimic de adăugat."""
    if not rows:
        return {"n": 0, "verdict": "wait"}
    kos = sorted({r[1] for r in rows})
    cut = kos[len(kos) // 2]
    loss: Dict[int, float] = {}
    tr = [r for r in rows if r[1] < cut]
    n = len({r[0] for r in rows if r[1] >= cut})
    if n < MIN_TEST or len(tr) < MIN_TEST:
        return {"n": n, "verdict": "wait"}
    base = 0.0
    for k in KEYS:
        A = [r for r in tr if r[2] == k]
        B = [r for r in rows if r[1] >= cut and r[2] == k]
        if len(A) < 100 or not B:
            continue
        mat = lambda R: np.array([[_logit(r[3]), 1.0, r[4]] for r in R])  # noqa: E731
        XA, yA, XB = mat(A), np.array([r[5] for r in A], float), mat(B)
        b0, _ = _fit(XA[:, :2], yA)
        b1, _ = _fit(XA, yA)
        for r, z0, z1 in zip(B, XB[:, :2] @ b0, XB @ b1):
            l0, l1 = (math.log1p(math.exp(-z if r[5] else z)) for z in (z0, z1))
            loss[r[0]] = loss.get(r[0], 0.0) + l0 - l1
            base += l0
    d = np.array(list(loss.values()))
    z = float(d.mean() / d.std() * len(d) ** 0.5) if len(d) > 1 and d.std() > 0 else 0.0
    return {"n": len(d), "gain_pct": round(100 * float(d.sum()) / base, 3) if base else 0.0, "z": round(z, 2),
            "verdict": "helps" if z >= Z_OK else "no"}


def run(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    lo = canon_utc((now - timedelta(days=DAYS)).isoformat())
    M = conn.execute("""SELECT id, kickoff_utc, home_id, away_id, ft_home, ft_away, xg_home, xg_away FROM match
                        WHERE ft_home IS NOT NULL AND ft_away IS NOT NULL AND kickoff_utc>=? AND kickoff_utc<=? ORDER BY kickoff_utc, id""",
                     (lo, canon_utc(now.isoformat()))).fetchall()
    sot = {(r[0], r[1]): r[2] for r in conn.execute("SELECT match_id, team_side, value FROM match_stats WHERE key='shots_on_target'")}
    form = {"xg": _form([(m[0], m[2], m[3], m[6], m[7]) for m in M]),
            "shots": _form([(m[0], m[2], m[3], sot.get((m[0], "home")), sot.get((m[0], "away"))) for m in M])}
    model = {r[0]: r[1:] for r in conn.execute("SELECT match_id, lambda_home, lambda_away, elo_home, elo_away FROM match_model")}
    bsd: Dict[int, Dict[str, float]] = {}
    pk = {("1x2", "HOME"): "H", ("1x2", "AWAY"): "A", ("over_under", "OVER"): "O25"}
    for mid, mk, s, p in conn.execute("""SELECT match_id, market, UPPER(selection), probability FROM provider_prediction
                                         WHERE source='bsd' AND (market='1x2' OR (market='over_under' AND line=2.5))"""):
        if (mk, s) in pk and p:
            bsd.setdefault(mid, {})[pk[(mk, s)]] = float(p)
    rows: Dict[str, List[Tuple]] = {k: [] for k in NAMES}
    used = 0
    for mid, ko, _h, _a, x, y, _xh, _xa in M:
        pin = _fair(conn, mid, "bsd:pinnacle", ko)
        if not pin:
            continue
        used += 1
        res = {"H": int(x > y), "A": int(x < y), "O25": int(x + y > 2)}
        mm = model.get(mid)
        probs = {"consensus": _fair(conn, mid, "bsd_consensus", ko), "bsd": bsd.get(mid),
                 "robot": _robot(mm[0], mm[1]) if mm and mm[0] and mm[1] else None}
        for k in KEYS:
            for s, p in probs.items():
                if p and p.get(k):
                    rows[s].append((mid, ko, k, pin[k], _logit(p[k]) - _logit(pin[k]), res[k]))
            sgn = {"H": 1, "A": -1}.get(k, 0)
            if mm and mm[2] and mm[3] and sgn:
                rows["elo"].append((mid, ko, k, pin[k], sgn * (mm[2] - mm[3]) / 400, res[k]))
            for s in ("xg", "shots"):
                f = form[s].get(mid)
                if f:
                    rows[s].append((mid, ko, k, pin[k], sgn * f[0] if sgn else f[1], res[k]))
    return {"schema": "betpredict.lab.signals.v1", "generated_at": now.isoformat(timespec="seconds"), "days": DAYS, "matches": used,
            "sources": [{"id": k, "name": NAMES[k], **evaluate(rows[k])} for k in NAMES]}


def load(conn: sqlite3.Connection) -> Optional[Dict[str, Any]]:
    from betpredict.lab.markets import KV

    conn.execute(KV)
    r = conn.execute("SELECT body FROM lab_store WHERE name='signals'").fetchone()
    return json.loads(r[0]) if r else None


def due(conn: sqlite3.Connection, now: Optional[datetime] = None) -> bool:
    doc = load(conn)
    return not doc or (now or datetime.now(timezone.utc)) - datetime.fromisoformat(doc["generated_at"]) > timedelta(days=6.5)


def run_db(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    doc = run(conn, now)
    load(conn)  # creează tabela la nevoie
    with conn:
        conn.execute("INSERT INTO lab_store(name, body, updated_at) VALUES ('signals', ?, ?) ON CONFLICT(name) DO UPDATE SET "
                     "body=excluded.body, updated_at=excluded.updated_at", (json.dumps(doc, ensure_ascii=False), doc["generated_at"]))
    return {"matches": doc["matches"], **{s["id"]: s["verdict"] for s in doc["sources"]}}
