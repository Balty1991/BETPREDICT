"""Raportul săptămânal (luni, după reantrenare): ROI, rată de câștig, CLV, ce a schimbat Robotul.

Publicat în ``api/stats/weekly.json`` = {"latest": raport, "history": [rezumate]}. ``latest.notify``
(id unic pe săptămână) e semnalul pentru aplicație: o notificare pe raport nou.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional

from betpredict.store import repo

KEY_PREFIX = "weekly.report."
HISTORY = 12
REFRESH_WEEKS = 3
LIVE_KEYS = ("blocks", "tickets", "projects", "systems", "best_markets", "worst_markets", "superbet_share", "vs_previous")


def week_id(d: date) -> str:
    y, w, _ = d.isocalendar()
    return f"{y}-W{w:02d}"


def _pct(x: Optional[float]) -> str:
    return "—" if x is None else f"{x:+.1f}%"


def build_weekly(conn: sqlite3.Connection, run_day: date) -> Dict[str, Any]:
    """Săptămâna încheiată înainte de ``run_day`` (luni → lunea–duminica precedentă)."""
    from betpredict.robot import MODEL_VERSION, is_recommended
    from betpredict.robot.markets import market_key
    from betpredict.segments import segment_action  # noqa: F401  (documentare)
    from betpredict.learn import _short
    from betpredict.stats import _agg, _group

    start = run_day - timedelta(days=7)
    end = run_day - timedelta(days=1)
    rows = conn.execute(
        """SELECT p.*, m.league_id, l.name AS league_name FROM prediction p JOIN match m ON m.id = p.match_id
           LEFT JOIN league l ON l.id = m.league_id
           WHERE p.model_version = ? AND p.shown_on_page = 'predictii' AND p.day >= ? AND p.day <= ?""",
        (MODEL_VERSION, start.isoformat(), end.isoformat())).fetchall()
    rec = [r for r in rows if is_recommended(r["p_calibrated"], r["odds_shown"], r["ev"], r["grade"], True, _rtop(r))]
    picks = [r for r in rows if r["is_pick"]]
    blocks = {"toate": _agg(rows), "pick": _agg(picks), "recomandate": _agg(rec), "valoare": _agg([r for r in rows if (r["ev"] or 0) > 0])}
    by_market = [g for g in _group(picks + [r for r in rec if not r["is_pick"]], lambda r: market_key(r["market"], r["line"] or 0.0))
                 if (g["won"] + g["lost"]) >= 5]
    by_market.sort(key=lambda g: -(g["roi_pct"] or -999))
    tickets = _tickets_week(conn, start, end)
    projects = _projects(conn, tickets, start, end)
    systems = _systems_week(conn, start, end)
    sb = sum(1 for r in picks if (r["odds_taken_source"] or r["odds_source"]) == "superbet")
    changes = []
    for r in conn.execute(
        """SELECT run_at, change_type, market, league_id, before, after, evidence_json FROM learning_log
           WHERE change_type NOT IN ('legacy_performance_snapshot') AND run_at >= ? ORDER BY id DESC LIMIT 40""",
        ((run_day - timedelta(days=6)).isoformat(),)):
        ev = json.loads(r["evidence_json"] or "{}") or {}
        changes.append({"type": r["change_type"], "market": r["market"], "league_id": r["league_id"],
                        "before": _short(r["before"]), "after": _short(r["after"]), "why": ev.get("why"), "run_at": r["run_at"]})
    from betpredict.learn import _short  # noqa: F401
    from betpredict.robot.params import load_params

    segs = (load_params(conn).get("segments") or {})
    seg_list = [{"key": k, **v} for k, v in segs.items()]
    p = blocks["pick"]
    prev = get_report(conn, week_id(start - timedelta(days=7)))
    prev_p = (prev or {}).get("blocks", {}).get("pick", {})
    title = f"Raport săptămânal {start.strftime('%d.%m')}–{end.strftime('%d.%m')}"
    decided = (p.get("won") or 0) + (p.get("lost") or 0)
    body_parts = []
    if decided:
        body_parts.append(f"Pick-uri: {p['won']}/{decided} câștigate, ROI {_pct(p.get('roi_pct'))}")
    if p.get("clv_n"):
        body_parts.append(f"CLV {p['clv_avg'] * 100:+.1f}% ({p['clv_n']})")
    body_parts.append(f"{len(changes)} ajustări ale Robotului" if changes else "fără ajustări ale Robotului")
    doc = {
        "schema": "betpredict.weekly.v1", "id": week_id(start), "from": start.isoformat(), "to": end.isoformat(),
        "generated_at": repo.now_iso(), "title": title,
        "blocks": blocks, "tickets": tickets, "projects": projects, "systems": systems,
        "best_markets": by_market[:3], "worst_markets": list(reversed(by_market[-3:])) if len(by_market) > 3 else [],
        "superbet_share": round(sb / len(picks), 3) if picks else None,
        "vs_previous": {"roi_pct": [prev_p.get("roi_pct"), p.get("roi_pct")], "clv_avg": [prev_p.get("clv_avg"), p.get("clv_avg")]} if prev else None,
        "changes": changes,
        "change_counts": _counts(changes),
        "segments": {"off": [s for s in seg_list if s.get("action") == "off"], "boost": [s for s in seg_list if s.get("action") == "boost"]},
        "notify": {"id": f"weekly-{week_id(start)}", "title": title, "body": " · ".join(body_parts)},
    }
    try:
        from betpredict.selflearn import learned_section

        doc["learned"] = learned_section(conn, start, end)
    except Exception as exc:  # noqa: BLE001
        doc["learned"] = {"title": "Ce a învățat Robotul", "error": str(exc)}
    return doc


def _tickets_week(conn: sqlite3.Connection, start: date, end: date) -> List[Dict[str, Any]]:
    """Biletele Robotului din săptămână, pe fel, cu miză egală (1u pe bilet) și SuperBonus, ca în Statistici. Miza scrisă pe bilet e 0,02u
    la Robot și lipsește la Cornere: profitul ieșea din unele bilete, iar „câștigate” din toate."""
    from betpredict.settle import won_multiplier

    acc: Dict[str, Dict[str, Any]] = {}
    for r in conn.execute(
            """SELECT id, kind, status, total_odds, stake, payout, notes, clv FROM ticket
               WHERE created_by='robot' AND status != 'replaced' AND day >= ? AND day <= ? ORDER BY kind, id""", (start.isoformat(), end.isoformat())):
        a = acc.setdefault(r["kind"], {"kind": r["kind"], "n": 0, "won": 0, "lost": 0, "pending": 0, "profit": 0.0, "staked": 0.0, "clv": []})
        st = r["status"]
        a["n"] += 1
        if st in ("won", "lost", "pending"):
            a[st] += 1
        if st in ("won", "lost", "partial"):
            back = won_multiplier(conn, r["id"], r["total_odds"], r["notes"]) if st == "won" else \
                (r["payout"] or 0) / r["stake"] if st == "partial" and r["stake"] else 0.0
            a["staked"] += 1
            a["profit"] += back - 1
        if r["clv"] is not None:
            a["clv"].append(r["clv"])
    return [{**{k: v for k, v in a.items() if k != "clv"}, "profit": round(a["profit"], 2), "staked": round(a["staked"], 2),
             "roi_pct": round(100 * a["profit"] / a["staked"], 1) if a["staked"] else None,
             "clv_avg": round(sum(a["clv"]) / len(a["clv"]), 4) if a["clv"] else None, "clv_n": len(a["clv"])} for a in acc.values()]


def _counts(changes: List[Dict[str, Any]]) -> Dict[str, int]:
    out: Dict[str, int] = {}
    for c in changes:
        out[c["type"]] = out.get(c["type"], 0) + 1
    return out


def get_report(conn: sqlite3.Connection, wid: str) -> Optional[Dict[str, Any]]:
    raw = repo.get_state(conn, KEY_PREFIX + wid)
    return json.loads(raw) if raw else None


def save_weekly(conn: sqlite3.Connection, run_day: date) -> Dict[str, Any]:
    doc = build_weekly(conn, run_day)
    with conn:
        repo.set_state(conn, KEY_PREFIX + doc["id"], json.dumps(doc, ensure_ascii=False, default=str))
    return doc


def refresh(conn: sqlite3.Connection, today: date) -> int:
    """Raportul se scrie luni, cu bilete încă în joc: cifrele ultimelor ``REFRESH_WEEKS`` săptămâni se refac la fiecare publicare.
    Ce s-a schimbat la Robot și notificarea (id-ul) rămân cele de luni."""
    n = 0
    for (key, raw) in conn.execute("SELECT key, value FROM ingest_state WHERE key LIKE ? ORDER BY key DESC LIMIT ?",
                                   (KEY_PREFIX + "%", REFRESH_WEEKS)).fetchall()[::-1]:  # de la cea mai veche: comparația cu săptămâna dinainte
        old = json.loads(raw)
        start, end = date.fromisoformat(old["from"]), date.fromisoformat(old["to"])
        if (end - start).days != 6 or (today - end).days > 7 * REFRESH_WEEKS + 7:
            continue
        new = build_weekly(conn, end + timedelta(days=1))
        doc = {**old, **{k: new[k] for k in LIVE_KEYS}}
        head = [x for x in new["notify"]["body"].split(" · ") if "ajustări" not in x]
        doc["notify"] = {**old["notify"], "body": " · ".join(head + [x for x in old["notify"]["body"].split(" · ") if "ajustări" in x])}
        if json.dumps(doc, ensure_ascii=False, default=str) != raw:
            with conn:
                repo.set_state(conn, key, json.dumps(doc, ensure_ascii=False, default=str))
            n += 1
    return n


def weekly_doc(conn: sqlite3.Connection, today: date) -> Dict[str, Any]:
    keys = [r[0] for r in conn.execute("SELECT key FROM ingest_state WHERE key LIKE ? ORDER BY key DESC", (KEY_PREFIX + "%",))]
    if not keys:  # primul raport: săptămâna încheiată cel mai recent
        save_weekly(conn, today)  # ultimele 7 zile încheiate (până ieri)
        keys = [r[0] for r in conn.execute("SELECT key FROM ingest_state WHERE key LIKE ? ORDER BY key DESC", (KEY_PREFIX + "%",))]
    docs = [json.loads(repo.get_state(conn, k)) for k in keys[:HISTORY]]
    hist = [{"id": d["id"], "from": d["from"], "to": d["to"], "title": d["title"],
             "pick": {k: d["blocks"]["pick"].get(k) for k in ("won", "lost", "win_rate", "roi_pct", "profit", "clv_avg", "clv_n")},
             "changes": len(d.get("changes") or [])} for d in docs]
    return {"schema": "betpredict.weekly_index.v1", "latest": docs[0] if docs else None, "history": hist}


PROJECTS = (("stil", "Stil Supersocial", ("acca_stil",)), ("egaluri", "Proiectul Egaluri", ("acca_soft",)),
            ("piramida", "Piramida", ("pyramid",)),
            ("robot", "Biletele Robotului", ("acca_super", "acca_value", "acca_boost", "acca_double", "acca_pont")),
            ("cornere", "Bilete cornere", ("acca_corners",)), ("zile", "Bilete pe zile", ("acca_week",)), ("sa", "Bilete SuperAvantaj", ("acca_sa",)))


def _projects(conn: sqlite3.Connection, tickets: List[Dict[str, Any]], start: date, end: date) -> List[Dict[str, Any]]:
    """Bilanțul săptămânii pe proiecte (bilete decontate), plus egalurile A urmărite una câte una."""
    out = []
    for key, name, kinds in PROJECTS:
        ts = [t for t in tickets if t["kind"] in kinds]
        won, lost = sum(t["won"] for t in ts), sum(t["lost"] for t in ts)
        staked, profit = sum(t["staked"] for t in ts), sum(t["profit"] for t in ts)
        item = {"key": key, "name": name, "won": won, "lost": lost, "pending": sum(t["pending"] for t in ts),
                "profit": round(profit, 2), "roi": round(profit / staked, 4) if staked else None}
        if key == "egaluri":
            try:
                rows = conn.execute("""SELECT odds, result FROM sd_track WHERE tier='A' AND result IN ('won','lost')
                                       AND kickoff_utc >= ? AND kickoff_utc < ?""",
                                    (start.isoformat(), (end + timedelta(days=1)).isoformat())).fetchall()
            except sqlite3.OperationalError:
                rows = []
            w = [r for r in rows if r["result"] == "won"]
            item["singles"] = {"n": len(rows), "won": len(w), "roi": round(sum(r["odds"] for r in w) / len(rows) - 1, 4) if rows else None}
        out.append(item)
    return out


def _systems_week(conn: sqlite3.Connection, start: date, end: date, min_legs: int = 5) -> Optional[Dict[str, Any]]:
    """Biletele lungi ale Robotului decontate în săptămână: cât au adus întregi față de sistemul N−1/N (miză 1 pe bilet)."""
    from betpredict.builder.system import _esym

    rows = conn.execute(
        """SELECT t.id, t.status FROM ticket t WHERE t.created_by='robot' AND t.status IN ('won','lost') AND t.kind LIKE 'acca_%'
           AND t.kind != 'acca_safe' AND t.day >= ? AND t.day <= ?""", (start.isoformat(), end.isoformat())).fetchall()
    n = full_won = sys_paid = 0
    full_ret = sys_ret = 0.0
    for t in rows:
        legs = conn.execute("SELECT odds, result FROM ticket_leg WHERE ticket_id=?", (t["id"],)).fetchall()
        if len(legs) < min_legs or any(l["result"] not in ("won", "lost", "void") or not l["odds"] for l in legs):
            continue
        n += 1
        won = [1.0 if l["result"] == "void" else l["odds"] for l in legs if l["result"] != "lost"]
        if len(won) == len(legs):
            full_won += 1
            full_ret += 1.0 * _prod(won)
        k = len(legs) - 1
        if len(won) >= k:
            sys_paid += 1
            sys_ret += _esym(won, k) / len(legs)  # C(N, N−1) = N combinații
    if not n:
        return None
    return {"n": n, "full_won": full_won, "full_roi": round(full_ret / n - 1, 4), "sys_paid": sys_paid,
            "sys_roi": round(sys_ret / n - 1, 4), "min_legs": min_legs}


def _prod(xs: List[float]) -> float:
    out = 1.0
    for x in xs:
        out *= x
    return out


def _frac(pct: Optional[float]) -> Optional[float]:
    return None if pct is None else round(pct / 100.0, 4)


def contract_report(d: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """``api/report/weekly.json`` (``betpredict.report.weekly.v1``, docs/data-contract.md §11) — citit de aplicația Android.

    Publicat doar când săptămâna are ceva decontat (altfel 404, tolerat): nu notificăm rapoarte goale."""
    p = d["blocks"]["pick"]
    decided = (p.get("won") or 0) + (p.get("lost") or 0)
    tk = d.get("tickets") or []
    t_dec = sum(t["won"] + t["lost"] for t in tk)
    if not decided and not t_dec:
        return None
    roi, wr = _frac(p.get("roi_pct")), p.get("win_rate")
    if decided:
        head = (f"Săptămână {'pe plus' if (roi or 0) > 0 else 'pe minus' if (roi or 0) < 0 else 'pe zero'}: "
                f"ROI {(roi or 0) * 100:+.1f}%, {round((wr or 0) * 100)}% câștigate")
    else:
        head = f"Bilanț bilete: {sum(t['won'] for t in tk)}/{t_dec} câștigate"
    if p.get("clv_n"):
        head += f", CLV {p['clv_avg'] * 100:+.1f}%"
    hl: List[str] = []
    if decided:
        hl.append(f"Pick-uri: {p['won']}/{decided} câștigate, profit {p.get('profit') or 0:+.2f}u")
    rec = d["blocks"]["recomandate"]
    if (rec.get("won") or 0) + (rec.get("lost") or 0):
        hl.append(f"Recomandate: ROI {_pct(rec.get('roi_pct'))}, {rec['won']}/{rec['won'] + rec['lost']} câștigate")
    if t_dec:
        prof = sum(t["profit"] for t in tk)
        hl.append(f"Bilete: {sum(t['won'] for t in tk)}/{t_dec} câștigate, profit {prof:+.2f}u")
    for pr in d.get("projects") or []:
        dec = pr["won"] + pr["lost"]
        line = f"{pr['name']}: {pr['won']}/{dec} bilete" + (f", profit {pr['profit']:+.2f}u" if dec else "") if dec else ""
        sg = pr.get("singles") or {}
        if sg.get("n"):
            line = (line + " · " if line else f"{pr['name']}: ") + f"egaluri A {sg['won']}/{sg['n']}"
        if line:
            hl.append(line)
    sy = d.get("systems")
    if sy:
        hl.append(f"Ca sistem N−1: {sy['sys_paid']}/{sy['n']} bilete ar fi plătit (întregi {sy['full_won']}), "
                  f"ROI {sy['sys_roi'] * 100:+.0f}% vs {sy['full_roi'] * 100:+.0f}%")
    segs = d.get("segments") or {}
    if segs.get("off") or segs.get("boost"):
        hl.append(f"Focus: {len(segs.get('boost') or [])} segmente întărite, {len(segs.get('off') or [])} oprite")
    if d.get("changes"):
        hl.append(f"Robotul a făcut {len(d['changes'])} ajustări după reantrenare")
    t_pyr = [t for t in tk if t["kind"] == "pyramid"]
    t_acc = [t for t in tk if t["kind"] != "pyramid"]

    def tsum(ts):
        st = sum(t.get("staked") or 0 for t in ts)
        return {"n": sum(t["n"] for t in ts), "won": sum(t["won"] for t in ts), "lost": sum(t["lost"] for t in ts),
                "roi": round(sum(t["profit"] for t in ts) / st, 4) if st else None}
    recs = []
    for m in d.get("worst_markets") or []:
        if (m.get("roi_pct") or 0) < 0:
            recs.append(f"Atenție la piața {m['key']}: ROI {_pct(m['roi_pct'])} săptămâna aceasta")
    for m in d.get("best_markets") or []:
        if (m.get("roi_pct") or 0) > 0:
            recs.append(f"Piața {m['key']} a mers bine: ROI {_pct(m['roi_pct'])}")
    return {
        "schema": "betpredict.report.weekly.v1", "week": d["id"], "period": {"from": d["from"], "to": d["to"]},
        "generated_at": d["generated_at"], "headline": head[:120], "highlights": [h[:80] for h in hl[:7]],
        "projects": d.get("projects") or [], "systems": d.get("systems"),
        "summary": {"predictions": {"n": p.get("n") or (p.get("won", 0) + p.get("lost", 0) + p.get("void", 0) + p.get("pending", 0)),
                                    "won": p.get("won") or 0, "lost": p.get("lost") or 0, "winrate": wr, "roi": roi,
                                    "clv": p.get("clv_avg")},
                    "tickets": tsum(t_acc), "pyramid": tsum(t_pyr)},
        "recommendations": recs[:4],
        "learned": d.get("learned"),  # „Ce a învățat Robotul”: schimbări, segmente oprite/întărite, tendința metricilor
    }


def publish_weekly(conn: sqlite3.Connection, out_root: Path, today: date) -> None:
    from betpredict.publish.day import write_json

    try:
        refresh(conn, today)
    except Exception as exc:  # noqa: BLE001 — rămân cifrele de luni
        print(f"[raport săptămânal] {type(exc).__name__}: {exc}", flush=True)
    doc = weekly_doc(conn, today)
    write_json(out_root / "api" / "stats" / "weekly.json", doc)
    rep = contract_report(doc["latest"]) if doc.get("latest") else None
    if rep:
        write_json(out_root / "api" / "report" / "weekly.json", rep)


def _rtop(r) -> bool:
    import json as _j
    try:
        return bool(_j.loads(r["reasons_json"] or "{}").get("top", True))
    except (ValueError, KeyError, IndexError, TypeError):
        return True
