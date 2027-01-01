"""Biletele Muse — duelul zilnic dintre analiza independentă a lui Muse și Robot.

Alegerile sunt scrise de Muse în ``betpredict/muse_picks.json`` (analiză din statistici
publice: formă, acasă/deplasare, medii de goluri, confruntări directe), NU din predicțiile
modelului. Builderul le potrivește cu meciurile din bază, le inserează ca bilete
``kind='muse'`` (țintele ~10 / ~50 / ~100 / ~500) și de aici sunt decontate și publicate
de mecanismele obișnuite; rubrica din aplicație e „Mai mult → Bilete Muse", cu
statistica ei de monitorizare (``stats_doc``), separată de Robot.
"""
from __future__ import annotations

import json
import sqlite3
import unicodedata
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from betpredict.timeutil import canon_utc

KIND = "muse"
PICKS_PATH = Path(__file__).resolve().parent.parent / "muse_picks.json"
TARGETS = (("m10", 10), ("m50", 50), ("m100", 100), ("m500", 500))
# Statistica se ține după cota reală, nu după ținta scrisă de Muse: 20–26.12 biletele „de 500” aveau cote de 18–101, iar cel
# câștigat pe 20.12 (36,68) apărea ca o reușită la ~500. Pragurile sunt la jumătatea distanței (geometric) dintre ținte.
REAL_TIERS = (("m5", 0, 5), ("m10", 5, 22), ("m50", 22, 70), ("m100", 70, 220), ("m500", 220, None))


def real_tier(odds: Optional[float]) -> str:
    return next(v for v, _lo, hi in REAL_TIERS if hi is None or float(odds or 0) < hi)


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return " ".join(s.lower().replace(".", " ").split())


def _load_picks() -> Dict[str, Any]:
    try:
        return json.loads(PICKS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _match_for(conn: sqlite3.Connection, home: str, away: str, day: date,
               leg_date: Optional[str] = None) -> Optional[sqlite3.Row]:
    """Meciul din bază pentru perechea de echipe.

    Biletele Muse pot avea orizont 1–7 zile (decizia lui Alin, 14.12.2026), deci
    fereastra de căutare acoperă ziua curentă + 7 zile. Dacă selecția își declară
    data meciului (``date`` în muse_picks.json), căutarea se restrânge la acea zi
    (±1 zi pe UTC), ca aceeași pereche de echipe jucând de două ori în săptămână
    să nu fie confundată. La potriviri multiple fără dată declarată se ia meciul
    cel mai apropiat în timp.
    """
    anchor = day
    span = 8  # azi + 7 zile, cu o zi tampon pe UTC
    if leg_date:
        try:
            anchor = date.fromisoformat(str(leg_date)[:10])
            span = 2
        except ValueError:
            pass
    rows = conn.execute(
        "SELECT * FROM match WHERE kickoff_utc >= ? AND kickoff_utc < ? ORDER BY kickoff_utc",
        ((anchor - timedelta(days=1)).isoformat(),
         (anchor + timedelta(days=span)).isoformat())).fetchall()
    nh, na = _norm(home), _norm(away)
    for r in rows:
        if _norm(r["home_name"]) == nh and _norm(r["away_name"]) == na:
            return r
    return None


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Inserează biletele Muse ale zilei din muse_picks.json (idempotent pe zi+variantă).

    Un bilet cu orice selecție nepotrivită în bază e sărit întreg — mai bine lipsește
    decât să apară cu meciuri greșite. Nu aruncă niciodată: rubrica nu oprește Robotul.
    """
    from betpredict.builder.claude_tickets import _best

    now = now or datetime.now(timezone.utc)
    day_doc = (_load_picks().get("days") or {}).get(today.isoformat())
    # Retragerea biletelor „Contra” (29.12.2026): o variantă extra scoasă din picks nu mai are
    # ce căuta în aplicație — biletul ei încă în joc devine 'replaced' (mecanismul casei: iese
    # din listări și din statistici). Se ating DOAR biletele cu contra=true, niciodată duelul.
    present = {t.get("variant") for t in (day_doc or {}).get("tickets") or []}
    withdrawn = _withdraw_contra(conn, today, present)
    if not day_doc:
        return {"tickets": 0, "withdrawn": withdrawn}
    made = 0
    created = now.isoformat(timespec="seconds").replace("+00:00", "Z")
    for t in day_doc.get("tickets") or []:
        variant = t.get("variant")
        # Variante extra (29.12.2026): în afara țintelor duelului, dar cu „label” explicit
        # (ex. biletele „Contra” pentru un bilet real al lui Alin) — se construiesc cu
        # identitatea lor și NU intră în statistica duelului (vezi _agg).
        label = t.get("label")
        extra = variant not in dict(TARGETS) and isinstance(label, str) and bool(label.strip())
        if variant not in dict(TARGETS) and not extra:
            continue
        if conn.execute("SELECT 1 FROM ticket WHERE kind=? AND variant=? AND day=?",
                        (KIND, variant, today.isoformat())).fetchone():
            continue
        legs: List[Any] = []
        ok = True
        for leg in t.get("legs") or []:
            m = _match_for(conn, leg.get("home") or "", leg.get("away") or "", today,
                           leg.get("date"))
            if m is None or canon_utc(m["kickoff_utc"]) <= canon_utc(created):
                ok = False  # nepotrivit sau început deja (24.12: 4 bilete făcute la 6 h după startul unui meci)
                break
            legs.append((m, _best(conn, {**leg, "match_id": m["id"], "odds": float(leg["odds"])})))
        if not ok or not legs:
            continue
        total = 1.0
        p = 1.0
        for _m, leg in legs:
            total *= float(leg["odds"])
            p *= 1.0 / float(leg["odds"])
        leg_reasons = [{"m": leg["market"], "s": leg["selection"], "r": [leg["reason"]]}
                       for _m, leg in legs if leg.get("reason")]
        if extra:
            notes = {"muse": True, "duel": False, "contra": True, "label": label, "tier": "contra",
                     "informational": True, "paper": True, "leg_reasons": leg_reasons}
            target_odds = int(t.get("target") or round(total))
        else:
            notes = {"muse": True, "duel": True, "leg_reasons": leg_reasons}
            target_odds = int(t.get("target") or dict(TARGETS)[variant])
        with conn:
            cur = conn.execute(
                """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (KIND, variant, "muse", target_odds, round(total, 2),
                 round(p, 8), 0.0, 1.0, "pending", created, json.dumps(notes, ensure_ascii=False), today.isoformat()))
            tid = cur.lastrowid
            for m, leg in legs:
                conn.execute(
                    "INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                    (tid, None, m["id"], f"{leg['market']}|{float(leg.get('line') or 0):g}", leg["selection"],
                     float(leg["odds"]), "superbet"))
        made += 1
    return {"tickets": made, "withdrawn": withdrawn}


def _is_contra(notes_raw: Any) -> bool:
    """Biletele „Contra” (variante extra, cu label) sunt asigurări urmărite, nu bilete de duel:
    nu intră în statistica din stats_doc, oricare ar fi cota lor."""
    try:
        return bool((json.loads(notes_raw or "{}") or {}).get("contra"))
    except (ValueError, TypeError):
        return False


def _withdraw_contra(conn: sqlite3.Connection, today: date, present: set) -> int:
    """Marchează 'replaced' biletele „Contra” încă în joc ale zilei al căror variant nu mai e în picks.

    Se aplică DOAR biletelor cu notes.contra=true (variantele extra cu label); variantele
    duelului (m10/m50/m100/m500) nu au contra în notes, deci nu sunt atinse niciodată.
    Idempotent: după retragere statusul nu mai e 'pending', deci rulările următoare nu-l mai văd.
    """
    rows = conn.execute(
        "SELECT id, variant, notes FROM ticket WHERE kind=? AND day=? AND status='pending'",
        (KIND, today.isoformat())).fetchall()
    gone = [r["id"] for r in rows if _is_contra(r["notes"]) and r["variant"] not in present]
    if gone:
        with conn:
            conn.executemany("UPDATE ticket SET status='replaced' WHERE id=?", [(i,) for i in gone])
    return len(gone)


def _agg(conn: sqlite3.Connection, variant: Optional[str], kind: str = KIND, since: Optional[str] = None,
         lo: Optional[float] = None, hi: Optional[float] = None) -> Dict[str, Any]:
    q = "SELECT id, status, total_odds, notes FROM ticket WHERE kind=? AND status!='replaced'"
    args: List[Any] = [kind]
    if since:
        q += " AND day>=?"
        args.append(since)
    if variant:
        q += " AND variant=?"
        args.append(variant)
    if lo is not None:
        q += " AND total_odds>=?"
        args.append(lo)
    if hi is not None:
        q += " AND total_odds<?"
        args.append(hi)
    rows = [r for r in conn.execute(q, args).fetchall() if not _is_contra(r["notes"])]
    done = [r for r in rows if r["status"] in ("won", "lost")]
    won = [r for r in done if r["status"] == "won"]
    roi = None
    if done:
        from betpredict.settle import settled_odds

        roi = round(sum(settled_odds(conn, r["id"]) or float(r["total_odds"] or 0) for r in won) / len(done) - 1, 4)
    ids = [r["id"] for r in rows]
    legs_hit = legs_settled = 0
    if ids:
        ph = ",".join("?" * len(ids))
        lr = conn.execute(
            f"SELECT SUM(result IN ('won','half_won')), SUM(result IN ('won','lost','half_won','half_lost')) "
            f"FROM ticket_leg WHERE ticket_id IN ({ph})", ids).fetchone()
        legs_hit, legs_settled = int(lr[0] or 0), int(lr[1] or 0)
    return {"n": len(done), "won": len(won), "lost": len(done) - len(won),
            "pending": sum(1 for r in rows if r["status"] == "pending"),
            "roi": roi, "legs_hit": legs_hit, "legs_settled": legs_settled,
            "leg_rate": round(legs_hit / legs_settled, 4) if legs_settled else None,
            "best": max((float(r["total_odds"] or 0) for r in won), default=None)}


def stats_doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Monitorizarea biletelor Muse: pe cota reală și total — jucate, câștigate, ROI la miză egală, selecții intrate."""
    tiers = [{"variant": v, "target": dict(TARGETS).get(v, 5), "range": [lo, hi], **_agg(conn, None, lo=lo, hi=hi)} for v, lo, hi in REAL_TIERS]
    return {"tiers": tiers, "total": _agg(conn, None)}


def muse_doc(conn: sqlite3.Connection, today: date) -> Dict[str, Any]:
    """Documentul publicat în api/muse.json: biletele de azi, istoricul decontat, monitorizarea și comparația cu Robotul."""
    from betpredict.publish.outputs import ticket_json

    def tj(rows) -> List[Dict[str, Any]]:
        out = [x for x in (ticket_json(conn, t) for t in rows) if not x.get("below_label")]
        for x in out:  # titlul și istoricul arată treapta cotei reale
            if x.get("variant") in dict(TARGETS):  # variantele extra își păstrează identitatea (label-ul)
                x["variant"] = real_tier(x.get("total_odds"))
        return out

    # Biletele de azi PLUS cele încă în joc din zilele trecute: un bilet pe
    # orizont de 2–7 zile nu are voie să dispară din rubrică a doua zi.
    today_rows = conn.execute(
        "SELECT * FROM ticket WHERE kind=? AND (day=? OR status='pending') AND status!='replaced' "
        "ORDER BY day DESC, target_odds, id",
        (KIND, today.isoformat())).fetchall()
    hist_rows = conn.execute(
        "SELECT * FROM ticket WHERE kind=? AND status IN ('won','lost','void') ORDER BY day DESC, id DESC LIMIT 400",
        (KIND,)).fetchall()
    robot: List[Dict[str, Any]] = []
    try:
        from betpredict.builder.super_tickets import stats_doc as super_stats

        robot = [t for t in super_stats(conn).get("tiers") or [] if t.get("variant") in ("s10", "s50", "s100", "s500")]
    except Exception:  # noqa: BLE001 — comparația e opțională
        robot = []
    return {"schema": "betpredict.muse.v1", "date": today.isoformat(),
            "today": tj(today_rows), "history": tj(hist_rows),
            "stats": stats_doc(conn), "robot": robot}
