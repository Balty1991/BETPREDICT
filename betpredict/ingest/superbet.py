"""Cote JUCABILE Superbet (RO) → ``odds_snapshot`` (source='superbet').

Endpoint public (fără cont/cookie), găsit în ``legacy/src/superbet_recon.py`` / ``legacy/src/superbet_live_odds.py``:

* ``/v2/ro-RO/events/by-date?offerState=prematch&sportId=5&startDate&endDate`` — toate meciurile
  de fotbal din fereastră, dar DOAR piața preselectată (1X2);
* ``/v2/ro-RO/events/{id}`` — catalogul complet (1X2, șansă dublă, DNB, total goluri, GG).

Politețe / limite: cereri secvențiale, ≥ 0,5 s între ele, plafon de cereri pe rulare, oprire la
429/403 (fără reîncercări agresive), timeout 20 s. Detaliile se cer doar pentru meciurile unde Robotul
are ceva de spus (pick, grad A/B, EV > 0, selecții din bilete active) și doar dacă citirea anterioară
e veche (> 4 h; < 25 min în ultimele 2 h înainte de start — pentru linia de închidere).
Excepție de colectare pasivă (doar măsurare, fără reguli de selecție): meciurile din Championship
și Conference League (pentru cornere) și derby-urile locale semnalate de BSD în ``raw_json``
(pentru cartonașe) primesc detalii după aceleași reguli de vechime, ca prețurile lor să ajungă
în arhiva de închidere și când Robotul n-are nimic de spus pe ele (``_passive_watch``).

Potrivirea cu meciurile BSD (fără ID comun): ora de start (± 15 min) + similaritatea numelor de echipe
(fără diacritice/prefixe de club, tokeni + prefixe + SequenceMatcher), cu verificări de echipe
feminine/tineret și unicitate (un eveniment Superbet ↔ un meci BSD). Potrivirile sigure învață
aliasuri de echipă (ID Superbet → ID BSD), iar aliasurile fac potrivirile viitoare exacte.
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from betpredict.store import repo
from betpredict.timeutil import canon_utc

log = logging.getLogger(__name__)

SOURCE = "superbet"
BASE = "https://production-superbet-offer-ro.freetls.fastly.net/v2/ro-RO"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    "Accept": "application/json",
    "Referer": "https://superbet.ro/",
}
MIN_INTERVAL_S = 0.5
TIMEOUT_S = 20
TIME_TOL_MIN = 15
DETAIL_STALE_H = 4.0
DETAIL_STALE_FAR_H = 12.0   # meciurile de peste FAR_H ore: cotele se mișcă puțin, iar plafonul de cereri ajunge și la weekend
FAR_H = 48.0
CLOSING_WINDOW_H = 2.0
CLOSING_STALE_MIN = 25
FRESH_H = 6.0              # cotele Superbet mai vechi de atât nu se folosesc pentru EV
CLOSE_VALID_H = 3.0        # ultima citire trebuie să fie în ultimele 3 h înainte de start ca să fie „închidere”

M_1X2, M_DC, M_DNB, M_BTTS, M_TOTAL = 547, 531, 555, 539, 200734
NOISE = {"fc", "cf", "afc", "sc", "ac", "ss", "ssc", "cd", "ud", "sk", "sd", "fk", "if", "aif", "bk", "ff", "club", "de",
         "cs", "csm", "acs", "fcsb_", "sv", "vfb", "vfl", "tsg", "rc", "rcd", "sl", "ca", "cp", "the", "and", "kv", "krc",
         "nk", "hnk", "gnk", "pfc", "ofk", "fsv", "bsc", "real_", "athletic_", "sporting_", "1", "calcio", "f", "c"}
YOUTH = re.compile(r"\b(u ?\d{2}|sub ?\d{2}|youth|juniors?|ii|b|reserves?|w|women|fem(inin)?|feminino|femenino|ladies|dames)\b")


# ------------------------------------------------------------------ nume
def _ascii(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "")
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


def norm_name(name: str) -> str:
    n = re.sub(r"[^a-z0-9 ]", " ", _ascii(name))
    toks = [t for t in n.split() if t not in NOISE]
    return " ".join(toks)


def _flags(name: str) -> frozenset:
    n = re.sub(r"[^a-z0-9 ]", " ", _ascii(name))
    out = set()
    for m in YOUTH.finditer(n):
        t = m.group(0).replace(" ", "")
        if t in ("w", "women", "fem", "feminin", "feminino", "femenino", "ladies", "dames"):
            out.add("W")
        elif t.startswith(("u", "sub")):
            out.add("U" + re.sub(r"\D", "", t))
        else:
            out.add("R")  # rezerve / echipa a doua
    return frozenset(out)


def _tok_sim(a: str, b: str) -> float:
    if a == b:
        return 1.0
    if len(a) >= 3 and len(b) >= 3 and (a.startswith(b) or b.startswith(a)):
        return 0.9
    r = SequenceMatcher(None, a, b).ratio()
    return r if r >= 0.8 else 0.0


def name_sim(a: str, b: str) -> float:
    """0..1. Echipe feminine/tineret/rezerve nu se potrivesc niciodată cu prima echipă."""
    if _flags(a) != _flags(b):
        return 0.0
    na, nb = norm_name(a), norm_name(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ta, tb = na.split(), nb.split()
    short, long_ = (ta, tb) if len(ta) <= len(tb) else (tb, ta)
    tok = sum(max(_tok_sim(x, y) for y in long_) for x in short) / max(len(ta), len(tb))
    # nume compuse lipite ("Rapid Bucuresti" vs "Rapid Bucureşti", "Al-Ahli" vs "Al Ahli")
    whole = SequenceMatcher(None, na.replace(" ", ""), nb.replace(" ", "")).ratio()
    # tokenul principal identic (ex. "Galatasaray" vs "Galatasaray Istanbul")
    head = 0.8 if (len(short) == 1 and len(short[0]) >= 3 and short[0] in long_) else 0.0
    # inițiale: "PSG" ↔ "Paris Saint Germain", "QPR" ↔ "Queens Park Rangers"
    ini = 0.0
    if len(short) == 1 and 2 <= len(short[0]) <= 4 and len(long_) >= 2:
        if short[0] == "".join(t[0] for t in long_)[: len(short[0])] and len(long_) <= len(short[0]) + 1:
            ini = 0.8
    return max(tok, whole if whole >= 0.88 else 0.0, head, ini)


# ------------------------------------------------------------------ client
class SuperbetClient:
    def __init__(self, max_requests: int = 80, session=None, sleep=time.sleep):
        self.max_requests = max_requests
        self.calls = 0
        self.errors: List[str] = []
        self.blocked = False
        self._last = 0.0
        self._sleep = sleep
        self._session = session

    def _get(self, path: str) -> Optional[Dict[str, Any]]:
        if self.blocked or self.calls >= self.max_requests:
            return None
        if self._session is None:
            import requests

            self._session = requests.Session()
            self._session.headers.update(HEADERS)
        wait = MIN_INTERVAL_S - (time.monotonic() - self._last)
        if wait > 0:
            self._sleep(wait)
        self.calls += 1
        self._last = time.monotonic()
        try:
            r = self._session.get(BASE + path, timeout=TIMEOUT_S)
        except Exception as exc:  # noqa: BLE001 — rețea: nu oprim pipeline-ul
            self.errors.append(f"{type(exc).__name__}")
            if len(self.errors) >= 3:
                self.blocked = True
            return None
        if r.status_code in (403, 429):
            self.errors.append(str(r.status_code))
            self.blocked = True  # respectăm limita: nu mai cerem nimic în rularea asta
            return None
        if r.status_code >= 400:
            self.errors.append(str(r.status_code))
            if len(self.errors) >= 3:
                self.blocked = True
            return None
        try:
            return r.json()
        except ValueError:
            self.errors.append("json")
            return None

    def by_date(self, start: datetime, end: datetime) -> List[Dict[str, Any]]:
        f = lambda d: d.strftime("%Y-%m-%d+%H:%M:%S")  # noqa: E731
        js = self._get(f"/events/by-date?currentStatus=active&offerState=prematch&startDate={f(start)}&endDate={f(end)}&sportId=5")
        return (js or {}).get("data") or []

    def event(self, ext_id: Any) -> Optional[Dict[str, Any]]:
        js = self._get(f"/events/{ext_id}")
        data = (js or {}).get("data") or []
        return data[0] if data else None


# ------------------------------------------------------------------ parsare
def teams_of(ev: Dict[str, Any]) -> Tuple[str, str]:
    name = ev.get("matchName") or ""
    parts = re.split(r"\s*[·•]\s*|\s+-\s+|\s+vs\.?\s+", name, maxsplit=1)
    return (parts[0].strip(), parts[1].strip()) if len(parts) == 2 else (name.strip(), "")


def kickoff_of(ev: Dict[str, Any]) -> Optional[str]:
    if ev.get("utcDate"):
        return canon_utc(str(ev["utcDate"]))
    if ev.get("unixDateMillis"):
        return canon_utc(datetime.fromtimestamp(ev["unixDateMillis"] / 1000, tz=timezone.utc).isoformat())
    return None


def parse_odds(ev: Dict[str, Any]) -> List[Tuple[str, float, str, float]]:
    """(piață, linie, rezultat, cotă) în convenția BSD (1x2/double_chance/draw_no_bet/over_under/btts)."""
    home, away = teams_of(ev)
    out: List[Tuple[str, float, str, float]] = []
    dnb: List[Tuple[str, float]] = []
    for o in ev.get("odds") or []:
        if (o.get("status") or "active") != "active":
            continue
        try:
            price = float(o.get("price"))
        except (TypeError, ValueError):
            continue
        if price <= 1.0:
            continue
        mid, name = o.get("marketId"), str(o.get("name") or "").strip()
        if mid == M_1X2 and name in ("1", "X", "2"):
            out.append(("1x2", 0.0, {"1": "HOME", "X": "DRAW", "2": "AWAY"}[name], price))
        elif mid == M_DC and name in ("1X", "12", "X2"):
            out.append(("double_chance", 0.0, name, price))
        elif mid == M_BTTS and name in ("Da", "Nu"):
            out.append(("btts", 0.0, "YES" if name == "Da" else "NO", price))
        elif mid == M_TOTAL:
            m = re.match(r"(Peste|Sub)\s+([\d.]+)$", name)
            if m and float(m.group(2)) in (0.5, 1.5, 2.5, 3.5, 4.5):
                out.append(("over_under", float(m.group(2)), "OVER" if m.group(1) == "Peste" else "UNDER", price))
        elif mid == M_DNB:
            dnb.append((name, price))
    if len(dnb) == 2:
        (n1, p1), (n2, p2) = dnb
        s1h, s1a = name_sim(n1, home), name_sim(n1, away)
        first_home = s1h >= s1a  # implicit: ordinea Superbet (gazde, oaspeți)
        out.append(("draw_no_bet", 0.0, "HOME", p1 if first_home else p2))
        out.append(("draw_no_bet", 0.0, "AWAY", p2 if first_home else p1))
    return out


# ------------------------------------------------------------------ potrivire
def _minutes(a: str, b: str) -> float:
    pa = datetime.fromisoformat(a.replace("Z", "+00:00"))
    pb = datetime.fromisoformat(b.replace("Z", "+00:00"))
    return abs((pa - pb).total_seconds()) / 60.0


def _aliases(conn: sqlite3.Connection) -> Dict[str, int]:
    return {r[0]: r[1] for r in conn.execute("SELECT ext_team_id, team_id FROM team_alias WHERE source=?", (SOURCE,))}


def match_events(conn: sqlite3.Connection, events: Sequence[Dict[str, Any]], matches: Sequence[sqlite3.Row],
                 now_iso: Optional[str] = None) -> Dict[int, Dict[str, Any]]:
    """{match_id: {"ext_id", "score", "method", "ev"}} — greedy pe scor, unicitate în ambele sensuri."""
    alias = _aliases(conn)
    by_hour: Dict[str, List[Dict[str, Any]]] = {}
    for ev in events:
        ko = kickoff_of(ev)
        if ko:
            ev["_ko"] = ko
            ev["_teams"] = teams_of(ev)
            by_hour.setdefault(ko[:10], []).append(ev)
    cands: List[Tuple[float, int, str, str, Dict[str, Any]]] = []
    for m in matches:
        ko = m["kickoff_utc"]
        if not ko:
            continue
        day = ko[:10]
        pool = by_hour.get(day, []) + by_hour.get(_shift_day(day, -1), []) + by_hour.get(_shift_day(day, 1), [])
        for ev in pool:
            dt = _minutes(ko, ev["_ko"])
            ah = alias.get(str(ev.get("homeTeamId"))) == m["home_id"] if ev.get("homeTeamId") else False
            aa = alias.get(str(ev.get("awayTeamId"))) == m["away_id"] if ev.get("awayTeamId") else False
            if ah and aa and dt <= 180:
                cands.append((2.0 - dt / 1000, m["id"], str(ev["eventId"]), "alias", ev))
                continue
            if dt > TIME_TOL_MIN:
                continue
            sh, sa = name_sim(m["home_name"] or "", ev["_teams"][0]), name_sim(m["away_name"] or "", ev["_teams"][1])
            if ah:
                sh = 1.0
            if aa:
                sa = 1.0
            lo, avg = min(sh, sa), (sh + sa) / 2
            hi = max(sh, sa)
            ok = ((avg >= 0.8 and lo >= 0.5) or ((ah or aa) and lo >= 0.4) or (lo >= 0.7)
                  # o echipă identică + aceeași oră de start (o echipă nu joacă două meciuri deodată)
                  or (hi >= 0.99 and lo >= 0.25 and dt <= 5))
            if ok:
                cands.append((avg - dt / 1000, m["id"], str(ev["eventId"]), "alias+nume" if (ah or aa) else "nume", ev))
    cands.sort(key=lambda x: -x[0])
    used_m, used_e, out = set(), set(), {}
    for sc, mid, eid, how, ev in cands:
        if mid in used_m or eid in used_e:
            continue
        used_m.add(mid)
        used_e.add(eid)
        out[mid] = {"ext_id": eid, "score": round(min(sc, 1.0), 3), "method": how, "ev": ev}
    return out


def _shift_day(day: str, n: int) -> str:
    from datetime import date as _d

    return (_d.fromisoformat(day) + timedelta(days=n)).isoformat()


def learn_aliases(conn: sqlite3.Connection, m: sqlite3.Row, ev: Dict[str, Any], score: float, stamp: str) -> int:
    if score < 0.85:
        return 0
    n = 0
    home, away = ev.get("_teams") or teams_of(ev)
    for ext, tid, nm in ((ev.get("homeTeamId"), m["home_id"], home), (ev.get("awayTeamId"), m["away_id"], away)):
        if ext and tid is not None:
            conn.execute("INSERT INTO team_alias(source, ext_team_id, team_id, ext_name, learned_at) VALUES (?,?,?,?,?) "
                         "ON CONFLICT(source, ext_team_id) DO NOTHING", (SOURCE, str(ext), tid, nm, stamp))
            n += 1
    return n


# ------------------------------------------------------------------ ingestie
def _last_prices(conn: sqlite3.Connection, match_ids: Iterable[int]) -> Dict[Tuple, float]:
    ids = list(match_ids)
    if not ids:
        return {}
    out = {}
    for mid, mk in repo.latest_odds(conn, ids, source=SOURCE).items():
        for key, by in mk.items():
            for o, v in by.items():
                out[(mid, key, o)] = v
    return out


def _store(conn: sqlite3.Connection, mid: int, prices: List[Tuple[str, float, str, float]], last: Dict[Tuple, float], stamp: str) -> int:
    rows = []
    for market, line, outcome, price in prices:
        key = repo.market_key(market, line)
        if last.get((mid, key, outcome)) == price:
            continue  # stocăm doar schimbările (ultima citire e ținută în ext_event.checked_at/detail_at)
        rows.append({"match_id": mid, "market": market, "line": line, "period": "FT", "outcome": outcome, "decimal": price,
                     "opening_decimal": None, "previous_decimal": last.get((mid, key, outcome)), "movement": None,
                     "source": SOURCE, "observed_at": stamp})
        last[(mid, key, outcome)] = price
    return repo.insert_odds(conn, rows)


def _interesting(conn: sqlite3.Connection, start: str, end: str) -> List[int]:
    """Meciurile unde Robotul are ceva de spus: pick, A/B, EV > 0 sau selecții în bilete active."""
    from betpredict.robot import MODEL_VERSION

    rows = conn.execute(
        """SELECT DISTINCT p.match_id FROM prediction p JOIN match m ON m.id = p.match_id
           WHERE p.model_version = ? AND p.result IS NULL AND m.kickoff_utc >= ? AND m.kickoff_utc < ?
             AND (p.is_pick = 1 OR p.grade IN ('A','B') OR COALESCE(p.ev, -1) > 0)
           UNION
           SELECT DISTINCT tl.match_id FROM ticket_leg tl JOIN ticket t ON t.id = tl.ticket_id JOIN match m ON m.id = tl.match_id
           WHERE t.status = 'pending' AND m.kickoff_utc >= ? AND m.kickoff_utc < ?""",
        (MODEL_VERSION, start, end, start, end)).fetchall()
    return [r[0] for r in rows]


# Ligile urmărite pasiv pentru prețurile de cornere: acoperirea lor din arhiva de închidere era
# completă doar întâmplător (când Robotul avea ceva de spus pe meciurile lor).
PASSIVE_LEAGUES = ("Championship", "Conference League")


def _passive_watch(conn: sqlite3.Connection, start: str, end: str) -> List[int]:
    """Meciuri urmărite doar pentru măsurare: ligile pasive (cornere) + derby-urile locale BSD
    (cartonașe). Prețurile lor intră în ``sb_offer``/``sb_offer_close`` prin citirile de detaliu;
    nu influențează nicio selecție."""
    ids = set()
    try:
        ids.update(r[0] for r in conn.execute(
            """SELECT m.id FROM match m JOIN league l ON l.id = m.league_id
               WHERE m.kickoff_utc >= ? AND m.kickoff_utc < ? AND l.name IN (?, ?)""",
            (start, end, *PASSIVE_LEAGUES)).fetchall())
    except sqlite3.OperationalError:
        pass  # fără tabela ligilor rămân derby-urile
    for mid, raw in conn.execute(
            "SELECT id, raw_json FROM match WHERE kickoff_utc >= ? AND kickoff_utc < ? AND raw_json IS NOT NULL",
            (start, end)).fetchall():
        try:
            js = json.loads(raw)
        except (TypeError, ValueError):
            continue
        if isinstance(js, dict) and js.get("is_local_derby"):
            ids.add(mid)
    return sorted(ids)


def ingest_superbet(conn: sqlite3.Connection, now: Optional[datetime] = None, days_ahead: int = 3,
                    max_requests: int = 80, closing_only: bool = False, client: Optional[SuperbetClient] = None) -> Dict[str, Any]:
    """Bulk (1X2, toate meciurile) + detalii (toate piețele) pentru meciurile relevante."""
    now = now or datetime.now(timezone.utc)
    client = client or SuperbetClient(max_requests=max_requests)
    stamp = canon_utc(now.isoformat())
    horizon = now + (timedelta(hours=CLOSING_WINDOW_H + 1) if closing_only else timedelta(days=days_ahead + 1))
    events: List[Dict[str, Any]] = []
    t0 = now
    step = timedelta(hours=CLOSING_WINDOW_H + 1) if closing_only else timedelta(days=2)
    while t0 < horizon and not client.blocked:
        t1 = min(horizon, t0 + step)
        events.extend(client.by_date(t0, t1))
        t0 = t1
    stats: Dict[str, Any] = {"events": len(events), "matched": 0, "new_aliases": 0, "odds_rows": 0, "details": 0}
    if not events:
        stats.update(calls=client.calls, errors=client.errors[:5], blocked=client.blocked)
        return stats
    matches = conn.execute(
        "SELECT id, kickoff_utc, home_id, away_id, home_name, away_name FROM match WHERE kickoff_utc > ? AND kickoff_utc < ? "
        "AND (status IS NULL OR status IN ('notstarted','upcoming','scheduled'))",
        (stamp, canon_utc(horizon.isoformat()))).fetchall()
    by_id = {m["id"]: m for m in matches}
    # potrivirile existente rămân (ID Superbet stabil); restul se caută
    known = {r["match_id"]: r for r in conn.execute("SELECT * FROM ext_event WHERE source=?", (SOURCE,))}
    ev_by_id = {str(e.get("eventId")): e for e in events}
    mapping: Dict[int, Dict[str, Any]] = {}
    for mid, r in known.items():
        if mid in by_id and r["ext_id"] in ev_by_id:
            mapping[mid] = {"ext_id": r["ext_id"], "score": r["score"], "method": r["method"], "ev": ev_by_id[r["ext_id"]]}
    taken = {v["ext_id"] for v in mapping.values()} | {r["ext_id"] for r in known.values()}
    new = match_events(conn, [e for e in events if str(e.get("eventId")) not in taken],
                       [m for m in matches if m["id"] not in known])
    last = _last_prices(conn, list(mapping) + list(new))
    with conn:
        for mid, x in new.items():
            ev = x["ev"]
            conn.execute(
                "INSERT INTO ext_event(match_id, source, ext_id, score, method, ext_name, matched_at) VALUES (?,?,?,?,?,?,?) "
                "ON CONFLICT(match_id, source) DO UPDATE SET ext_id=excluded.ext_id, score=excluded.score, method=excluded.method, "
                "ext_name=excluded.ext_name, matched_at=excluded.matched_at",
                (mid, SOURCE, x["ext_id"], x["score"], x["method"], ev.get("matchName"), stamp))
            stats["new_aliases"] += learn_aliases(conn, by_id[mid], ev, x["score"] if x["method"] != "alias" else 1.0, stamp)
            mapping[mid] = x
        for mid, x in mapping.items():
            stats["odds_rows"] += _store(conn, mid, parse_odds(x["ev"]), last, stamp)
            conn.execute("UPDATE ext_event SET checked_at=? WHERE match_id=? AND source=?", (stamp, mid, SOURCE))
    stats["matched"] = len(mapping)
    stats["new_matches"] = len(new)
    # detalii: meciurile relevante, cele mai apropiate de start întâi
    detail_at = {r["match_id"]: r["detail_at"] for r in conn.execute("SELECT match_id, detail_at FROM ext_event WHERE source=?", (SOURCE,))}
    want = set(_interesting(conn, stamp, canon_utc(horizon.isoformat())))
    passive = set(_passive_watch(conn, stamp, canon_utc(horizon.isoformat())))
    want |= passive
    stats["passive_watch"] = len(passive)
    # meciurile cu cote mărite / Super Cota: citim detaliile ca să prindem ofertele mărite
    want |= {mid for mid, x in mapping.items() if any(t in str(x["ev"].get("matchTags") or "").split(",") for t in ("price_boost", "SC"))}
    todo = []
    for mid in sorted((m for m in mapping if m in want), key=lambda m: by_id[m]["kickoff_utc"]):
        ko = datetime.fromisoformat(by_id[mid]["kickoff_utc"].replace("Z", "+00:00"))
        last_d = detail_at.get(mid)
        age_h = 1e9 if not last_d else (now - datetime.fromisoformat(last_d.replace("Z", "+00:00"))).total_seconds() / 3600
        ahead_h = (ko - now).total_seconds() / 3600
        near = ahead_h <= CLOSING_WINDOW_H
        stale_h = DETAIL_STALE_FAR_H if ahead_h > FAR_H else DETAIL_STALE_H
        if age_h >= stale_h or (near and age_h * 60 >= CLOSING_STALE_MIN):
            todo.append(mid)
    # meciurile de pe biletele active fără id-urile Superbet (biletul precompletat) trec primele, o singură dată
    ensure_ref(conn)
    try:
        need = {r[0] for r in conn.execute(
            """SELECT DISTINCT tl.match_id FROM ticket_leg tl JOIN ticket t ON t.id=tl.ticket_id
               WHERE t.status='pending' AND tl.result IS NULL
                 AND NOT EXISTS (SELECT 1 FROM sb_offer o WHERE o.match_id=tl.match_id AND o.ref IS NOT NULL)""")}
    except sqlite3.OperationalError:
        need = set()
    first = sorted((m for m in mapping if m in need), key=lambda m: by_id[m]["kickoff_utc"])
    todo = first + [m for m in todo if m not in need]
    for mid in todo:
        ev = client.event(mapping[mid]["ext_id"])
        if client.blocked or ev is None:
            if client.blocked:
                break
            continue
        stats["details"] += 1
        with conn:
            stats["odds_rows"] += _store(conn, mid, parse_odds(ev), last, stamp)
            stats["offer_rows"] = stats.get("offer_rows", 0) + store_offer(conn, mid, ev, stamp)
            from betpredict.ingest.boosts import store as store_boosts

            stats["boosts"] = stats.get("boosts", 0) + store_boosts(conn, mid, ev, stamp)
            conn.execute("UPDATE ext_event SET detail_at=?, checked_at=? WHERE match_id=? AND source=?", (stamp, stamp, mid, SOURCE))
    with conn:  # păstrăm ultimul preț de dinaintea startului, apoi scoatem oferta live
        cutoff = canon_utc((now - timedelta(hours=6)).isoformat())
        stats["offer_archived"] = _archive_offers(conn, cutoff)
        stats["offer_pruned"] = conn.execute(
            "DELETE FROM sb_offer WHERE match_id IN (SELECT id FROM match WHERE kickoff_utc < ?)", (cutoff,)).rowcount
        stats["paper_markets"] = _track_new_markets(conn, stamp)
    stats.update(calls=client.calls, errors=client.errors[:5], blocked=client.blocked, wanted_details=len(todo))
    return stats


# piețele speciale păstrate brut (pentru piețe noi experimentale și Bet Builder): după nume, nu după id
OFFER_PREFIXES = ("Final - Super Cota", "Total goluri", "Prima repriză", "A doua repriză", "Total cornere", "Repriza cu cele mai multe goluri",
                  "1X2 & ", "Șansă dublă & ", "Total goluri & GG", "GG & ", "GG sau", "Ambele echipe marchează", "Conduce oricând", "Fiecare echipă",
                  "Interval goluri", "Gol marcat în ambele reprize", "Interval cornere", "Total cartonașe", "Handicap",
                  "1X2 sau Total goluri (", "Sub X goluri sau Egalitate", "Peste X goluri sau Egalitate")
OFFER_IDS = {231194,  # combinații predefinite („Bet Builder” Superbet), cu preț public
             547, 531, 555}  # 1X2, șansă dublă, egal = pariu returnat: id-urile lor intră în biletul precompletat


def sb_ref(o: Dict[str, Any]) -> Optional[str]:
    """„outcomeId,specialBetValue,uuid”: ce cere linkul biletului precompletat al aplicației Superbet."""
    if o.get("outcomeId") is None or not o.get("uuid"):
        return None
    return f"{o.get('outcomeId')},{o.get('specialBetValue') or ''},{o.get('uuid')}"


def ensure_ref(conn: sqlite3.Connection) -> None:
    try:
        conn.execute("ALTER TABLE sb_offer ADD COLUMN ref TEXT")
    except sqlite3.OperationalError:
        pass  # există deja


def _archive_offers(conn: sqlite3.Connection, cutoff: str) -> int:
    """Ultimul preț văzut înainte de start, pentru fiecare selecție din catalogul păstrat."""
    conn.execute(
        """CREATE TABLE IF NOT EXISTS sb_offer_close (
             match_id INTEGER NOT NULL, market_name TEXT NOT NULL, outcome TEXT NOT NULL,
             line TEXT, price REAL NOT NULL, observed_at TEXT,
             PRIMARY KEY (match_id, market_name, outcome))""")
    cur = conn.execute(
        """INSERT INTO sb_offer_close (match_id, market_name, outcome, line, price, observed_at)
           SELECT o.match_id, o.market_name, o.outcome, o.line, o.price, o.observed_at
           FROM sb_offer o JOIN match m ON m.id = o.match_id
           WHERE m.kickoff_utc < ?
           ON CONFLICT(match_id, market_name, outcome) DO UPDATE SET
             price=excluded.price, line=excluded.line, observed_at=excluded.observed_at""",
        (cutoff,))
    return cur.rowcount + _archive_snapshot_close(conn, cutoff)


# piețele din cotele „bulk” (odds_snapshot) → numele lor din oferta Superbet, ca arhiva să le aibă și fără detalii
_SNAP_NAMES = {
    ("1x2", "HOME"): ("Final", "1"), ("1x2", "DRAW"): ("Final", "X"), ("1x2", "AWAY"): ("Final", "2"),
    ("btts", "YES"): ("Ambele echipe marchează (GG)", "Da"), ("btts", "NO"): ("Ambele echipe marchează (GG)", "Nu"),
    ("double_chance", "1X"): ("Șansă dublă", "1X"), ("double_chance", "12"): ("Șansă dublă", "12"),
    ("double_chance", "X2"): ("Șansă dublă", "X2"),
}
SNAP_LOOKBACK_D = 14


def _snap_name(market: str, line: float, outcome: str) -> Optional[Tuple[str, str, str]]:
    if market == "over_under" and outcome in ("OVER", "UNDER"):
        ln = f"{float(line):.1f}"
        return "Total goluri", f"{'Peste' if outcome == 'OVER' else 'Sub'} {ln}", ln
    hit = _SNAP_NAMES.get((market, outcome))
    return (hit[0], hit[1], "") if hit else None


def _archive_snapshot_close(conn: sqlite3.Connection, cutoff: str, lookback_days: int = SNAP_LOOKBACK_D) -> int:
    """Rezervă pentru meciurile la care detaliile n-au mai fost citite (limita de cereri): ultima cotă Superbet „bulk”
    dinaintea startului (1X2, GG, șansă dublă, total goluri) intră în ``sb_offer_close`` doar unde lipsește — prețul
    din detalii, citit mai aproape de start, are întâietate."""
    since = canon_utc((datetime.fromisoformat(cutoff.replace("Z", "+00:00")) - timedelta(days=lookback_days)).isoformat())
    try:
        rows = conn.execute(
            """SELECT o.match_id, o.market, o.line, o.outcome, o.decimal, o.observed_at
               FROM odds_snapshot o JOIN match m ON m.id = o.match_id
               WHERE o.source = ? AND m.kickoff_utc < ? AND m.kickoff_utc >= ? AND o.observed_at <= m.kickoff_utc
                 AND o.observed_at = (SELECT MAX(o2.observed_at) FROM odds_snapshot o2
                                      WHERE o2.match_id = o.match_id AND o2.market = o.market AND o2.line = o.line
                                        AND o2.outcome = o.outcome AND o2.source = o.source AND o2.observed_at <= m.kickoff_utc)""",
            (SOURCE, cutoff, since)).fetchall()
    except sqlite3.OperationalError:
        return 0
    n = 0
    for mid, market, line, outcome, price, seen in rows:
        name = _snap_name(market, line or 0.0, outcome)
        if not name or not price or price <= 1.0:
            continue
        cur = conn.execute(
            "INSERT INTO sb_offer_close (match_id, market_name, outcome, line, price, observed_at) VALUES (?,?,?,?,?,?) "
            "ON CONFLICT(match_id, market_name, outcome) DO NOTHING", (mid, name[0], name[1], name[2], price, seen))
        n += cur.rowcount
    return n


# piețele de care au nevoie biletele și monitorul: prefixul numelui pieței Superbet
NEEDED_MARKETS = ("Final", "Total goluri", "Ambele echipe marchează (GG)", "Prima repriză - Total goluri",
                  "A doua repriză - Interval goluri", "Peste 0.5 goluri; Peste 7.5 cornere", "Șansă dublă")


def archive_health(conn: sqlite3.Connection, now: Optional[datetime] = None, days: int = 7) -> Dict[str, Any]:
    """Cât acoperă arhiva cotelor de închidere: meciuri terminate cu ID Superbet în ultimele ``days`` zile, câte au
    prețuri arhivate, pe piețele necesare, și câte rânduri are arhiva în total (trebuie doar să crească)."""
    now = now or datetime.now(timezone.utc)
    since = canon_utc((now - timedelta(days=days)).isoformat())
    out: Dict[str, Any] = {"days": days, "rows": 0, "matches": 0, "mapped_finished": 0, "archived_finished": 0, "markets": {}}
    try:
        out["rows"], out["matches"] = conn.execute("SELECT COUNT(*), COUNT(DISTINCT match_id) FROM sb_offer_close").fetchone()
        out["mapped_finished"] = conn.execute(
            """SELECT COUNT(*) FROM match m JOIN ext_event e ON e.match_id = m.id AND e.source = ?
               WHERE m.status = 'finished' AND m.kickoff_utc >= ? AND m.kickoff_utc < ?""",
            (SOURCE, since, canon_utc(now.isoformat()))).fetchone()[0]
        ids = [r[0] for r in conn.execute(
            """SELECT DISTINCT s.match_id FROM sb_offer_close s JOIN match m ON m.id = s.match_id
               WHERE m.status = 'finished' AND m.kickoff_utc >= ? AND m.kickoff_utc < ?""", (since, canon_utc(now.isoformat())))]
        out["archived_finished"] = len(ids)
        for name in NEEDED_MARKETS:
            out["markets"][name] = conn.execute(
                """SELECT COUNT(DISTINCT s.match_id) FROM sb_offer_close s JOIN match m ON m.id = s.match_id
                   WHERE m.status = 'finished' AND m.kickoff_utc >= ? AND m.kickoff_utc < ? AND s.market_name LIKE ? || '%'""",
                (since, canon_utc(now.isoformat()), name)).fetchone()[0]
    except sqlite3.OperationalError:
        return out
    base = out["mapped_finished"] or 0
    out["coverage"] = round(out["archived_finished"] / base, 3) if base else None
    return out


# Piețe urmărite doar pe hârtie: nu intră în bilete, rămân ca să avem preț și, mai târziu, rezultat.
PAPER_MARKETS = (
    "A doua repriză - Total goluri",
    "Gol marcat în ambele reprize",
    "GG în oricare repriză",
    "A doua repriză - Total cornere",
    "Handicap cornere",
    "Total cornere gazde",
    "Total cornere oaspeți",
    "Prima repriză - 1X2",
    "A doua repriză - 1X2",
    "Șansă dublă & Total goluri",
    "Fiecare echipă peste 1.5",
)


def _track_new_markets(conn: sqlite3.Connection, stamp: str) -> int:
    conn.execute(
        """CREATE TABLE IF NOT EXISTS sb_paper_market (
             match_id INTEGER NOT NULL, market_name TEXT NOT NULL, outcome TEXT NOT NULL,
             price REAL NOT NULL, observed_at TEXT, paper INTEGER NOT NULL DEFAULT 1,
             PRIMARY KEY (match_id, market_name, outcome))""")
    n = 0
    for name in PAPER_MARKETS:
        cur = conn.execute(
            """INSERT INTO sb_paper_market (match_id, market_name, outcome, price, observed_at, paper)
               SELECT match_id, market_name, outcome, price, ?, 1 FROM sb_offer
               WHERE market_name LIKE ? || '%'
               ON CONFLICT(match_id, market_name, outcome) DO UPDATE SET price=excluded.price, observed_at=excluded.observed_at""",
            (stamp, name))
        n += cur.rowcount
    return n


# Rândurile nevăzute la ultima citire a meciului sunt linii retrase de Superbet, cu preț vechi (biletul 1038: Sub 3.75 la 1,25, de acum
# 96 h). Se lipește după ``FROM sb_offer o``; 20 de minute acoperă o citire întinsă pe mai multe cereri.
SB_LIVE = ("JOIN (SELECT match_id AS live_id, MAX(julianday(observed_at)) AS live_at FROM sb_offer GROUP BY match_id) lv "
           "ON lv.live_id=o.match_id AND julianday(o.observed_at) >= lv.live_at - 20/1440.0")


def store_offer(conn: sqlite3.Connection, mid: int, ev: Dict[str, Any], stamp: str) -> int:
    from betpredict.ingest.sb_catalog import record as catalog

    catalog(conn, mid, ev, stamp)  # catalogul tuturor piețelor (nu doar cele păstrate mai jos)
    ensure_ref(conn)
    n = 0
    tags = str(ev.get("matchTags") or "")
    conn.execute("INSERT INTO sb_flags(match_id, sa, boost, tags, observed_at) VALUES (?,?,?,?,?) ON CONFLICT(match_id) DO UPDATE SET "
                 "sa=excluded.sa, boost=excluded.boost, tags=excluded.tags, observed_at=excluded.observed_at",
                 (mid, 1 if ev.get("superAdvantage") else 0, 1 if ("price_boost" in tags or "SC" in tags.split(",")) else 0, tags, stamp))
    for o in ev.get("odds") or []:
        if (o.get("status") or "active") != "active":
            continue
        mname = str(o.get("marketName") or "")
        if not (o.get("marketId") in OFFER_IDS or mname.startswith(OFFER_PREFIXES)):
            continue
        try:
            price = float(o.get("price"))
        except (TypeError, ValueError):
            continue
        if price <= 1.0:
            continue
        conn.execute(
            "INSERT INTO sb_offer(match_id, market_id, market_name, outcome, line, price, observed_at, ref) VALUES (?,?,?,?,?,?,?,?) "
            "ON CONFLICT(match_id, market_name, outcome) DO UPDATE SET price=excluded.price, observed_at=excluded.observed_at, "
            "line=excluded.line, ref=excluded.ref",
            (mid, o.get("marketId"), mname, str(o.get("name") or ""), str(o.get("specialBetValue") or ""), price, stamp, sb_ref(o)))
        n += 1
    return n


def playable_odds(conn: sqlite3.Connection, match_ids: List[int], now: Optional[datetime] = None) -> Dict[int, Dict[str, Dict[str, float]]]:
    """Cotele Superbet proaspete (citite în ultimele ``FRESH_H`` ore): 1X2 din bulk, restul din detalii."""
    if not match_ids:
        return {}
    now = now or datetime.now(timezone.utc)
    lim = canon_utc((now - timedelta(hours=FRESH_H)).isoformat())
    q = ",".join("?" for _ in match_ids)
    fresh = {r["match_id"]: r for r in conn.execute(
        f"SELECT match_id, checked_at, detail_at FROM ext_event WHERE source=? AND match_id IN ({q})", [SOURCE, *match_ids])}
    ids = [m for m, r in fresh.items() if (r["checked_at"] or "") >= lim]
    out: Dict[int, Dict[str, Dict[str, float]]] = {}
    for mid, mk in repo.latest_odds(conn, ids, source=SOURCE).items():
        det_ok = (fresh[mid]["detail_at"] or "") >= lim
        out[mid] = {k: v for k, v in mk.items() if k == "1x2" or det_ok}
    return out
