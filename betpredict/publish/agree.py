"""Unde se potrivesc analizele (cerut de Alin, 3.01.2027): selecțiile alese și de aplicație, și de Claude sau Muse.

``api/agree.json`` are două părți. ``who``: la selecțiile din joc alese de cel puțin doi, cine le-a ales; aplicația le pune un semn. ``groups``: cum
merg cele potrivite față de cele alese de unul singur. NU schimbă niciun bilet: e o urmărire.

De ce: la 2.01.2027, victoriile din SuperAvantaj alese și de aplicație, și de Claude valorau la start 1,018 ± 0,013 din 1 leu (22), față de
1,000 ± 0,009 la cele alese doar de aplicație (50). Diferența încape în noroc și s-a găsit căutând în aceleași date: numărătoarea pornește de la ``SINCE``.
Valoarea de la start (cota luată × șansa corectă Pinnacle la startul meciului) nu depinde de norocul rezultatului, așa că arată diferența mult mai repede.
Victoriile SuperAvantaj se țin separat: sunt mai bine plătite decât restul, iar amestecate ar arăta o potrivire bună care vine doar din felul pariului.
Ca potrivirea să însemne ceva, Claude alege fără să se uite întâi la biletele aplicației."""
from __future__ import annotations

import sqlite3
import statistics
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple

from betpredict.publish.close_value import _name, key_of
from betpredict.publish.leg_watch import key
from betpredict.timeutil import canon_utc

SINCE = "2027-01-03"
APP = frozenset({"acca_super", "acca_corners", "acca_week", "acca_sa", "acca_r2"})
MIN, FULL = 30, 200      # de la câte selecții potrivite se arată cifrele și la câte se trage concluzia
WON = {"won": 1.0, "lost": 0.0}


def source(t: Mapping[str, Any]) -> Optional[str]:
    """„Claude pe 7 zile” (``week``) îl face aplicația singură, cu aceleași reguli ca „Pe zile”: ar fi aplicația potrivită cu ea însăși."""
    kind = t.get("kind")
    return "app" if kind in APP or kind == "claude" and t.get("variant") == "week" else kind if kind in ("claude", "muse") else None


def same(leg: Mapping[str, Any]) -> Tuple[Any, ...]:
    """Aceeași selecție sub orice nume („1x2 HOME” = „Final 1”)."""
    k = key_of(dict(leg))
    return (k[0], *(_name(*k[1:]) or k[1:]))


def _stat(xs: List[float]) -> Dict[str, Any]:
    n = len(xs)
    return {"n": n, "avg": round(statistics.mean(xs), 4) if n else None, "se": round(statistics.stdev(xs) / n ** 0.5, 4) if n > 1 else None}


def _group(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    done = [x for x in rows if x["result"] in WON]
    return {"n": len(rows), "won": sum(x["result"] == "won" for x in done), "start": _stat([x["start"] for x in rows if x["start"] is not None]),
            "back": _stat([x["odds"] * WON[x["result"]] for x in done])}


def doc(conn: sqlite3.Connection, tickets: Iterable[Mapping[str, Any]], values: Mapping[Any, Tuple[float, float]], now: Optional[datetime] = None) -> Dict[str, Any]:
    iso = canon_utc((now or datetime.now(timezone.utc)).isoformat())
    sa = {r[0] for r in conn.execute("SELECT match_id FROM sb_flags WHERE sa=1")}
    sel: Dict[Tuple[Any, ...], Dict[str, Any]] = {}
    for t in tickets:
        src = source(t)
        if not src or t.get("status") == "replaced" or (t.get("test") and t["kind"] not in ("acca_sa", "acca_r2")):
            continue
        for leg in t.get("legs") or []:
            ko = canon_utc(leg["kickoff_utc"]) if leg.get("kickoff_utc") else ""
            if leg.get("match_id") is None or not leg.get("odds") or ko < SINCE:
                continue
            k = same(leg)
            x = sel.setdefault(k, {"who": {}, "names": set(), "ko": ko, "result": None, "start": None, "sa": k[0] in sa and k[1:] in (("Final", "1"), ("Final", "2"))})
            x["names"].add(key(leg["match_id"], leg["market"], leg.get("line"), leg["selection"]))
            # cota primului bilet al fiecăruia: aceeași selecție stă pe mai multe bilete, dar se numără o dată
            at = str(t.get("created_at") or "")
            if src not in x["who"] or at < x["who"][src][0]:
                x["who"][src] = (at, float(leg.get("odds_published") or leg["odds"]))
            if leg.get("result") and leg["result"] != "pending":
                x["result"] = leg["result"]
            v = values.get(key_of(dict(leg)))
            if v is not None:
                x["fair"] = v
    who = {}
    for x in sel.values():
        if len(x["who"]) > 1 and x["ko"] > iso:
            who.update({n: sorted(x["who"]) for n in x["names"]})
    groups: Dict[str, Dict[str, Any]] = {}
    over = [x for x in sel.values() if x["result"] and x["result"] != "void"]
    for x in over:
        x["odds"] = (x["who"].get("app") or next(iter(x["who"].values())))[1]
        if x.get("fair") is not None:
            x["start"] = x["odds"] * x["fair"][0] + x["fair"][1]
    for name, rows in (("sa", [x for x in over if x["sa"]]), ("rest", [x for x in over if not x["sa"]])):
        is_ = lambda x, *w: set(x["who"]) == set(w)  # noqa: E731
        groups[name] = {"app": _group([x for x in rows if is_(x, "app")]), "claude": _group([x for x in rows if is_(x, "claude")]), "muse": _group([x for x in rows if is_(x, "muse")]),
                        "app_claude": _group([x for x in rows if {"app", "claude"} <= set(x["who"])]), "app_muse": _group([x for x in rows if {"app", "muse"} <= set(x["who"])])}
    return {"schema": "betpredict.agree.v1", "generated_at": iso, "since": SINCE, "min": MIN, "full": FULL, "who": who, "groups": groups}
