"""``api/days/<YYYY-MM-DD>.json`` — meciurile zilei (ziua din România) + predicțiile Robotului."""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List

from betpredict import __version__
from betpredict.config import MIN_ODDS, img_url
from betpredict.robot import MODEL_VERSION, ROBOT_VERSION, is_recommended
from betpredict.robot.engine import BOOKMAKER_LABEL
from betpredict.publish.safety import is_high_safety, safety_score

MODEL_LABEL = "robot-v2"  # eticheta afișată (sincron cu publish.robot.MODEL_LABEL); cheia DB rămâne MODEL_VERSION
from betpredict.robot.markets import label_ro, market_key
from betpredict.store.repo import latest_odds
from betpredict.store.repo import market_key as store_market_key
from betpredict.timeutil import ro_day_bounds_utc

DAY_SCHEMA = "betpredict.day.v1"
GRADE_ORDER = {"A": 0, "B": 1, "C": 2, "D": 3}


def superbet_url(home: str, away: str, ext_id: str) -> str:
    import re
    import unicodedata

    def slug(x: str) -> str:
        x = unicodedata.normalize("NFKD", x or "").encode("ascii", "ignore").decode().lower()
        return re.sub(r"[^a-z0-9]+", "-", x).strip("-")
    return f"https://superbet.ro/cote/fotbal/{slug(home)}-vs-{slug(away)}-{ext_id}"


def _provider_probs(conn: sqlite3.Connection, match_ids: List[int]) -> Dict[int, Dict[str, Dict[str, float]]]:
    out: Dict[int, Dict[str, Dict[str, float]]] = {}
    if not match_ids:
        return out
    q = ",".join("?" for _ in match_ids)
    for r in conn.execute(
        f"SELECT match_id, market, line, selection, probability FROM provider_prediction "
        f"WHERE source='bsd' AND match_id IN ({q})",
        match_ids,
    ):
        out.setdefault(r["match_id"], {}).setdefault(store_market_key(r["market"], r["line"]), {})[r["selection"]] = r["probability"]
    return out


def _col(r: sqlite3.Row, k: str) -> Any:
    try:
        return r[k]
    except (IndexError, KeyError):
        return None


def prediction_json(r: sqlite3.Row) -> Dict[str, Any]:
    try:
        extra = json.loads(r["reasons_json"] or "{}")
    except ValueError:
        extra = {}
    line = r["line"] or 0.0
    p = r["p_calibrated"]
    return {
        "id": r["id"], "match_id": r["match_id"], "market": r["market"], "line": line or None,
        "selection": r["selection"], "label": label_ro(r["market"], line, r["selection"]),
        "p": p, "p_model": r["p_model"], "p_bsd": r["p_bsd"], "p_market": r["p_market_novig"],
        "odds": r["odds_shown"], "odds_source": r["odds_source"],
        "fair_odds": round(1 / p, 2) if p else None, "edge": r["edge"], "ev": r["ev"],
        "value": bool(r["ev"] is not None and r["ev"] > 0), "grade": r["grade"], "confidence": int(r["confidence"]) if r["confidence"] is not None else None,
        "safety": safety_score(p, r["confidence"], r["grade"]), "safety_high": is_high_safety(p, r["grade"], r["odds_shown"]),
        "is_pick": bool(r["is_pick"]), "market_healthy": bool(extra.get("healthy", True)),
        "recommended": is_recommended(p, r["odds_shown"], r["ev"], r["grade"], bool(extra.get("healthy", True)), extra.get("top", True)),
        "ev_capped": bool(r["ev"] is not None and r["ev"] >= 0.25),
        "robot_version": ROBOT_VERSION,
        "real_odds": bool(r["odds_source"]) and r["odds_source"] != "legacy",
        "bookmaker": BOOKMAKER_LABEL.get(r["odds_source"] or "", r["odds_source"]) if r["odds_shown"] else None,
        "odds_alt": extra.get("odds_alt"), "best_book": extra.get("best_book"),
        "odds_taken": _col(r, "odds_taken"), "closing_odds": r["closing_odds"], "clv": r["clv"],
        "reasons": extra.get("reasons", []), "result": r["result"], "profit": r["profit_1u"],
        "model_version": r["model_version"], "created_at": r["created_at"],
    }


def _attach_market_picks(conn: sqlite3.Connection, matches: List[Dict[str, Any]]) -> None:
    """Best value / safest / no-bet for every fixture, from the robot board plus Supersocial markets."""
    from betpredict.model.match_select import fit_from_connection, select_fixture

    try:
        cal = fit_from_connection(conn)
    except Exception:  # noqa: BLE001
        cal = None
    ss: Dict[int, List[Dict[str, Any]]] = {}
    try:
        from datetime import datetime, timezone

        from betpredict.experimental.supersocial import candidates, label

        for c in candidates(conn, datetime.now(timezone.utc), 24 * 8):
            ss.setdefault(c["match_id"], []).append(c)
    except Exception:  # noqa: BLE001
        label = lambda k: k  # noqa: E731
    for m in matches:
        league = (m.get("league") or {}).get("name") or ""
        offers = []
        for p in m.get("predictions") or []:
            if p.get("p") is None:
                continue
            offers.append({"market": f"{p['market']}:{p['selection']}" if not p.get("line") else f"{p['market']}_{p['line']:g}:{p['selection']}",
                           "selection": p["selection"], "line": p.get("line"), "label": p.get("label") or p["selection"],
                           "p": p["p"], "odds": p.get("odds"), "p_market": p.get("p_market"), "league": league})
        for c in ss.get(m["id"], []):
            offers.append({"market": c["key"], "selection": c["key"], "label": label(c["key"]), "p": c.get("p"),
                           "odds": c.get("odds"), "league": c.get("league") or league, "corner_conf": c.get("corner_conf") or 1})
        try:
            m["market_pick"] = select_fixture(offers, cal)
        except Exception:  # noqa: BLE001
            m["market_pick"] = {"decision": "no_bet", "best_value": None, "safest": None, "reason": "Selecția pe meci nu a putut fi calculată."}


def build_day(conn: sqlite3.Connection, day: date) -> Dict[str, Any]:
    from betpredict.robot.engine import odds_movement

    start, end = ro_day_bounds_utc(day)
    rows = conn.execute(
        """SELECT m.*, l.name AS league_name, l.country AS league_country
           FROM match m LEFT JOIN league l ON l.id = m.league_id
           WHERE m.kickoff_utc >= ? AND m.kickoff_utc < ?
           ORDER BY m.kickoff_utc, m.id""",
        (start, end),
    ).fetchall()
    ids = [r["id"] for r in rows]
    odds = latest_odds(conn, ids)
    odds_sb = latest_odds(conn, ids, source="superbet")
    sb_ev: Dict[int, str] = {}
    try:
        sb_ev = {r[0]: str(r[1]) for r in conn.execute(
            f"SELECT match_id, ext_id FROM ext_event WHERE source='superbet' AND match_id IN ({','.join('?' for _ in ids) or 'NULL'})", ids)}
    except sqlite3.Error:
        pass
    probs = _provider_probs(conn, ids)
    moves = odds_movement(conn, ids)
    q = ",".join("?" for _ in ids) or "NULL"
    ctx = {r["match_id"]: json.loads(r["context_json"]) for r in conn.execute(
        f"SELECT match_id, context_json FROM match_context WHERE match_id IN ({q})", ids)}
    models = {r["match_id"]: r for r in conn.execute(f"SELECT * FROM match_model WHERE match_id IN ({q})", ids)}
    preds: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    for r in conn.execute(
        f"SELECT * FROM prediction WHERE match_id IN ({q}) AND model_version=? AND shown_on_page='predictii'",
        ids + [MODEL_VERSION],
    ):
        if '"off": true' in (r["reasons_json"] or ""):  # Robotul a scos-o (cotă prea mică sau șansă scăzută)
            continue
        preds[r["match_id"]].append(prediction_json(r))
    matches = []
    for r in rows:
        score = None
        if r["ft_home"] is not None and r["ft_away"] is not None:
            score = {"ft": [r["ft_home"], r["ft_away"]],
                     "ht": [r["ht_home"], r["ht_away"]] if r["ht_home"] is not None else None}
            if r["corners_home"] is not None and r["corners_away"] is not None:
                score["corners"] = [r["corners_home"], r["corners_away"]]
        raw = {}
        try:
            raw = json.loads(r["raw_json"]) if r["raw_json"] else {}
        except ValueError:
            pass
        mm = models.get(r["id"])
        model = None
        if mm:
            extra = json.loads(mm["extra_json"] or "{}")
            model = {"lambda_home": mm["lambda_home"], "lambda_away": mm["lambda_away"], "elo_home": mm["elo_home"],
                     "elo_away": mm["elo_away"], **extra}
        plist = sorted(preds.get(r["id"], []), key=lambda p: (not p["is_pick"], GRADE_ORDER.get(p["grade"] or "D", 4), -(p["p"] or 0)))
        if r["id"] in sb_ev and r["status"] not in ("finished", "live", "inplay"):
            from betpredict.publish.outputs import _robot_pick

            for p_ in plist:  # piața și id-urile Superbet: biletele din generator se pot deschide precompletate
                if p_["result"] is None:
                    p_["sb_pick"] = _robot_pick(conn, r["id"], p_["market"], p_["line"], p_["selection"])
        pick = next((p["id"] for p in plist if p["is_pick"]), None)
        matches.append({
            "id": r["id"],
            "kickoff_utc": r["kickoff_utc"],
            "status": r["status"],
            "league": {"id": r["league_id"], "name": r["league_name"] or f"Liga #{r['league_id']}", "country": r["league_country"],
                       "logo": img_url("league", r["league_id"])},
            "home": {"id": r["home_id"], "name": r["home_name"], "logo": img_url("team", r["home_id"])},
            "away": {"id": r["away_id"], "name": r["away_name"], "logo": img_url("team", r["away_id"])},
            "round": r["round"] or raw.get("round_label"),
            "score": score,
            "odds": odds.get(r["id"], {}),
            "odds_superbet": odds_sb.get(r["id"]) or None,
            # link public Superbet (superbet.ro/cote/fotbal/<gazde>-vs-<oaspeți>-<id>), doar dacă meciul e asociat
            "superbet_event_id": sb_ev.get(r["id"]),
            "superbet_url": superbet_url(r["home_name"], r["away_name"], sb_ev[r["id"]]) if r["id"] in sb_ev else None,
            "odds_movement": moves.get(r["id"]) or None,
            "bsd_probabilities": probs.get(r["id"], {}),
            "model": model,
            "context": ctx.get(r["id"]),
            "predictions": plist,
            "pick_id": pick,
            "market_pick": None,
        })
    _attach_market_picks(conn, matches)
    try:
        from betpredict.publish.best_pick import attach

        attach(conn, matches)
    except Exception as exc:  # noqa: BLE001 — fără ea rămâne predicția principală
        print(f"[day] best_pick: {type(exc).__name__}: {exc}")
    return {
        "schema": DAY_SCHEMA,
        "date": day.isoformat(),
        "timezone": "Europe/Bucharest",
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "app_version": __version__,
        "model_version": MODEL_LABEL,
        "model_key": MODEL_VERSION,
        "min_odds": MIN_ODDS,
        "odds_source": "superbet+bsd_consensus",
        "count": len(matches),
        "markets": ["1x2", "double_chance", "draw_no_bet", "over_under_0.5", "over_under_1.5", "over_under_2.5",
                    "over_under_3.5", "over_under_4.5", "btts"],
        "matches": matches,
    }


def write_json(path: Path, payload: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(payload, dict) and "generated_at" not in payload:
        payload = {**payload, "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str), encoding="utf-8")
    return path


def write_day(conn: sqlite3.Connection, day: date, out_root: Path) -> Path:
    payload = build_day(conn, day)
    days_dir = Path(out_root) / "api" / "days"
    path = write_json(days_dir / f"{day.isoformat()}.json", payload)
    _update_index(days_dir)
    from betpredict.timeutil import ro_date_of
    if day == ro_date_of(datetime.now(timezone.utc).isoformat()):
        write_json(Path(out_root) / "api" / "widget" / "pick.json", widget_pick(payload))
    return path


def write_recent_scores(conn: sqlite3.Connection, out_root: Path, today: date, days: int = 60) -> Path:
    """Scoruri pentru biletele salvate după ce fișierul zilei a ieșit din index (ține doar câteva zile).

    60 de zile: cu 21, biletele nedeschise la timp pe telefon rămâneau „în joc” pentru totdeauna (27.12.2026, bilete din 21.11).
    Meciurile amânate sau anulate vin fără scor, doar cu starea: aplicația le trece la cota 1.00 după regula Superbet (48 h).
    """
    lo = (today - timedelta(days=days)).isoformat()
    hi = (today + timedelta(days=1)).isoformat()
    rows = conn.execute(
        """SELECT id, status, ft_home, ft_away, ht_home, ht_away, corners_home, corners_away
           FROM match
           WHERE kickoff_utc >= ? AND kickoff_utc < ? AND ft_home IS NOT NULL AND ft_away IS NOT NULL
             AND lower(status) IN ('finished', 'ft', 'ended', 'aet', 'pen')""",
        (lo, hi),
    ).fetchall()
    matches = []
    try:  # SuperAvantaj: cine a condus cu 2 goluri fără să câștige; „?” = încă nu știm, aplicația nu închide selecția pe pierdut
        from betpredict.ingest.superavantaj import MAX_TRIES

        led = {x[0]: "?" if x[1] is None else [x[1], x[2]] for x in conn.execute(
            "SELECT match_id, home, away FROM sa_led WHERE home=1 OR away=1 OR (home IS NULL AND tries<?)", (MAX_TRIES,))}
    except sqlite3.Error:
        led = {}
    for r in rows:
        item: Dict[str, Any] = {"id": r["id"], "status": "finished", "ft": [r["ft_home"], r["ft_away"]]}
        if r["id"] in led:
            item["led"] = led[r["id"]]
        if r["ht_home"] is not None and r["ht_away"] is not None:
            item["ht"] = [r["ht_home"], r["ht_away"]]
        if r["corners_home"] is not None and r["corners_away"] is not None:
            item["corners"] = [r["corners_home"], r["corners_away"]]
        matches.append(item)
    matches += [{"id": r[0], "status": r[1]} for r in conn.execute(
        """SELECT id, lower(status) FROM match WHERE kickoff_utc >= ? AND kickoff_utc < ? AND ft_home IS NULL
           AND lower(status) IN ('postponed', 'canceled', 'cancelled', 'abandoned')""", (lo, hi))]
    return write_json(Path(out_root) / "api" / "scores.json", {"days": days, "matches": matches})


def widget_pick(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Pontul zilei pentru widget-ul Android (fișier mic): recomandarea cu cea mai mare șansă, preferând meciurile neîncepute."""
    best = None
    for m in payload.get("matches", []):
        for p in m.get("predictions", []):
            if not p.get("recommended") or p.get("odds") is None:
                continue
            key = (m.get("status") == "notstarted", p.get("p") or 0)
            if best is None or key > best[0]:
                best = (key, m, p)
    pick = None
    if best:
        _, m, p = best
        pick = {"match_id": m["id"], "home": m["home"]["name"], "away": m["away"]["name"], "league": m["league"]["name"],
                "kickoff_utc": m["kickoff_utc"], "status": m.get("status"), "label": p.get("label"), "odds": p.get("odds"),
                "p": p.get("p"), "grade": p.get("grade"), "result": p.get("result")}
    return {"schema": "betpredict.widget_pick.v1", "date": payload.get("date"), "generated_at": payload.get("generated_at"), "pick": pick}


def _update_index(days_dir: Path) -> None:
    days = sorted(p.stem for p in days_dir.glob("????-??-??.json"))
    (days_dir / "index.json").write_text(json.dumps({"schema": "betpredict.days_index.v1", "days": days}, separators=(",", ":")), encoding="utf-8")
