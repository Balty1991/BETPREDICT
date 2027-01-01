"""Câte cornere se așteaptă la un meci, din istoricul echipelor (2.01.2027, pe probă; vezi ``publish/corner_trial``).

Meciurile se parcurg în ordinea orei de start și fiecare semnal se citește ÎNAINTE de meci: cât face și cât primește fiecare echipă față
de media ligii (cornere, goluri, șuturi, ocazii mari, xG, cartonașe), Elo, arbitrul, ultimele meciuri directe, odihna. Rezultatul unui
meci intră în medii abia la 3 ore după start. Din semnale, un LightGBM cu țintă Poisson dă numărul de cornere așteptat."""
from __future__ import annotations

import heapq
import math
import sqlite3
from collections import Counter, defaultdict, deque
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from betpredict.timeutil import canon_utc

WARM_FROM, TRAIN_FROM = "2019-07-01T00:00:00Z", "2021-07-01T00:00:00Z"
VALID_D = 120
ALPHA = {"g": .06, "hg": .05, "xg": .1, "sot": .1, "sh": .1, "bc": .1, "c": .07, "k": .07}
NAMES = [f"{x}{k}{s}" for k in ALPHA for x, s in (("e", "h"), ("e", "a"), ("L", ""))] + [
    "elo", "nc", "nk", "ref_k", "refn_k", "ref_c", "ref_g", "hh_c", "hh_k", "hh_n", "hh_d", "rh", "ra", "f5h", "f5a", "month", "hour", "dow", "gph", "gpa"]
PARAMS = {"objective": "poisson", "learning_rate": .03, "num_leaves": 15, "min_data_in_leaf": 200, "feature_fraction": .6, "bagging_fraction": .7,
          "bagging_freq": 1, "lambda_l2": 20, "verbose": -1, "num_threads": 0, "deterministic": True, "force_row_wise": True}
SEEDS = (1, 2, 3)
ZERO = (0.0, 0.0, 0)


class _State:
    """Ce se știe până la un moment dat."""

    def __init__(self) -> None:
        self.team: Dict[Tuple[int, str], Tuple[float, float, int]] = {}   # cât face, cât primește (față de ligă), meciuri
        self.league: Dict[Tuple[Any, str], List[float]] = {}              # medie gazde, medie oaspeți, meciuri
        self.ref: Dict[Tuple[Any, str], List[float]] = {}
        self.elo: Dict[int, float] = defaultdict(lambda: 1500.0)
        self.h2h: Dict[Tuple[int, int], deque] = {}
        self.form: Dict[int, deque] = defaultdict(lambda: deque(maxlen=5))
        self.last: Dict[int, float] = {}
        self.games: Counter = Counter()

    def learn(self, lg: Any, h: int, a: int, rf: Any, v: Dict[str, Tuple[Any, Any]], t: float) -> None:
        fh, fa = v["g"]
        if fh is None or fa is None:
            return
        for k, (x, y) in v.items():
            if x is None or y is None:
                continue
            g = self.league.setdefault((lg, k), [x, y, 0])
            if g[2] >= 10:
                th, ta = self.team.get((h, k), ZERO), self.team.get((a, k), ZERO)
                if rf and k in "kgc":
                    r = self.ref.setdefault((rf, k), [0.0, 0])
                    r[0] += x + y - (g[0] + th[0] + ta[1] + g[1] + ta[0] + th[1])
                    r[1] += 1
                for q, made, got, mm, mg, o in ((h, x, y, g[0], g[1], ta), (a, y, x, g[1], g[0], th)):
                    z0, z1, n = self.team.get((q, k), ZERO)
                    al = max(ALPHA[k], 1 / (n + 4))
                    self.team[(q, k)] = (z0 + al * (made - mm - o[1] - z0), z1 + al * (got - mg - o[0] - z1), n + 1)
            al = max(.01, 1 / (g[2] + 1))
            g[0] += al * (x - g[0])
            g[1] += al * (y - g[1])
            g[2] += 1
        r = (fh > fa) + .5 * (fh == fa)
        d = 24 * (1 + .5 * math.log1p(max(abs(fh - fa) - 1, 0))) * (r - 1 / (1 + 10 ** (-(self.elo[h] + 60 - self.elo[a]) / 400)))
        self.elo[h] += d
        self.elo[a] -= d
        self.h2h.setdefault((min(h, a), max(h, a)), deque(maxlen=6)).append((t, *v["c"], *v["k"]))
        self.form[h].append(r)
        self.form[a].append(1 - r)

    def read(self, lg: Any, season: Any, h: int, a: int, rf: Any, ko: datetime, t: float) -> List[float]:
        out, n_of = [], {}
        for k in ALPHA:
            g = self.league.get((lg, k))
            if g and g[2] >= 10:
                th, ta = self.team.get((h, k), ZERO), self.team.get((a, k), ZERO)
                out += [g[0] + th[0] + ta[1], g[1] + ta[0] + th[1], g[0] + g[1]]
                n_of[k] = min(th[2], ta[2])
            else:
                out += [np.nan] * 3
        ref = {k: self.ref.get((rf, k)) if rf else None for k in "kcg"}
        rate = lambda k: ref[k][0] / (ref[k][1] + 10) if ref[k] else 0.0  # noqa: E731
        past = self.h2h.get((min(h, a), max(h, a))) or []
        mean = lambda i: float(np.mean(q)) if (q := [x[i] + x[i + 1] for x in past if x[i] is not None and x[i + 1] is not None]) else np.nan  # noqa: E731
        f5 = lambda q: sum(self.form[q]) / max(len(self.form[q]), 1)  # noqa: E731
        rest = lambda q: min(t - self.last.get(q, t - 60), 60)  # noqa: E731
        return out + [self.elo[h] - self.elo[a], n_of.get("c", np.nan), n_of.get("k", np.nan), rate("k"), ref["k"][1] if ref["k"] else 0, rate("c"), rate("g"),
                      mean(1), mean(3), len(past) or np.nan, t - past[-1][0] if past else np.nan, rest(h), rest(a), f5(h), f5(a), ko.month, ko.hour, ko.weekday(),
                      self.games[(h, season)], self.games[(a, season)]]

    def played(self, season: Any, h: int, a: int, t: float) -> None:
        for q in (h, a):
            self.last[q] = t
            self.games[(q, season)] += 1


def table(conn: sqlite3.Connection, until: str, warm: str = WARM_FROM) -> Tuple[np.ndarray, np.ndarray, List[Tuple[int, str]]]:
    """(semnale, cornere în meci sau NaN, [(meci, ora startului)]) pentru toate meciurile din ``TRAIN_FROM`` până la ``until``."""
    st: Dict[int, Dict[Tuple[str, str], float]] = defaultdict(dict)
    for m, side, k, v in conn.execute("SELECT match_id, team_side, key, value FROM match_stats WHERE key IN ('shots_on_target','total_shots','big_chances')"):
        st[m][(side, k)] = v
    try:
        refs = dict(conn.execute("SELECT match_id, referee FROM fd_match WHERE match_id IS NOT NULL AND referee IS NOT NULL").fetchall())
    except sqlite3.OperationalError:  # bază fără istoricul football-data
        refs = {}
    S, queue = _State(), []
    X, y, ids = [], [], []
    for (mid, ko, lg, season, h, a, fh, fa, hh, ha, xh, xa, ch, ca, kh, ka, rf) in conn.execute(
            """SELECT id, kickoff_utc, league_id, season_id, home_id, away_id, ft_home, ft_away, ht_home, ht_away, xg_home, xg_away, corners_home, corners_away,
                      cards_home, cards_away, referee_id FROM match WHERE kickoff_utc>=? AND kickoff_utc<=? AND home_id IS NOT NULL AND away_id IS NOT NULL
               ORDER BY kickoff_utc, id""", (warm, until)).fetchall():
        at = datetime.fromisoformat(ko.replace("Z", "+00:00"))
        t, rf = at.timestamp() / 86400, rf or refs.get(mid)
        while queue and queue[0][0] <= t:
            S.learn(*heapq.heappop(queue)[2])
        if ko >= TRAIN_FROM:
            X.append(S.read(lg, season, h, a, rf, at, t))
            y.append(ch + ca if ch is not None and ca is not None else np.nan)
            ids.append((mid, ko))
        S.played(season, h, a, t)
        s = st.get(mid, {})
        pair = lambda k: (s.get(("home", k)), s.get(("away", k)))  # noqa: E731
        heapq.heappush(queue, (t + .125, mid, (lg, h, a, rf, {"g": (fh, fa), "hg": (hh, ha), "xg": (xh, xa), "sot": pair("shots_on_target"), "sh": pair("total_shots"),
                                                              "bc": pair("big_chances"), "c": (ch, ca), "k": (kh, ka)}, t)))
    return np.array(X, float), np.array(y, float), ids


def expected(conn: sqlite3.Connection, now: datetime, until: Optional[datetime] = None, seeds: Tuple[int, ...] = SEEDS) -> Dict[int, float]:
    """Meciurile de după ``now`` → numărul de cornere așteptat, doar din ce se știa la ``now``. Gol dacă lipsește lightgbm sau istoricul."""
    try:
        import lightgbm as lgb
    except Exception:  # noqa: BLE001
        return {}
    iso = lambda d: canon_utc(d.isoformat())  # noqa: E731
    X, y, ids = table(conn, iso(until or now + timedelta(days=8)))
    if not ids:
        return {}
    ko, t0, tv = np.array([k for _, k in ids]), iso(now), iso(now - timedelta(days=VALID_D))
    known = np.isfinite(y) & np.isfinite(X[:, NAMES.index("ech")])
    tr, va, new = known & (ko < tv), known & (ko >= tv) & (ko < t0), (ko >= t0) & np.isfinite(X[:, NAMES.index("ech")])
    if tr.sum() < 5000 or va.sum() < 200 or not new.any():
        return {}
    out = np.zeros(int(new.sum()))
    for s in seeds:
        m = lgb.train({**PARAMS, "seed": s}, lgb.Dataset(X[tr], y[tr]), 1500, valid_sets=[lgb.Dataset(X[va], y[va])], callbacks=[lgb.early_stopping(60, verbose=False)])
        out += m.predict(X[new], num_iteration=m.best_iteration)
    return {ids[i][0]: round(float(v) / len(seeds), 3) for i, v in zip(np.flatnonzero(new), out)}
