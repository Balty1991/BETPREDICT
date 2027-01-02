"""Bilete, piramidă, statistici, învățare, meta → ``api/``."""

from __future__ import annotations

from betpredict.softwarn import soft as _soft

import json
import math
import re
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from betpredict import __version__
from betpredict.builder.tickets import VARIANTS
from betpredict.publish.day import write_json
from betpredict.publish.robot import MODEL_LABEL
from betpredict.robot import MODEL_VERSION, STATS_SINCE
from betpredict.robot.markets import label_ro, market_key
from betpredict.experimental.supersocial import short_bb_label
from betpredict.store import repo

KIND_NOTES = {
    "acca_safe": "Bilet sigur (cotă ~2/3/5): favoriți clari la cote 1.20–1.40; se publică zilnic, chiar și cu EV ușor negativ (marcat).",
    "acca_50": "Bilet de cotă ~50: șansă realistă ~1,5–3%.",
    "acca_100": "Bilet de cotă ~100: șansă realistă ~0,7–1,5%.",
    "acca_500": "Bilet de cotă ~500+: șansă realistă ~0,1–0,3%. Loterie cu fundament — mizează mic.",
}


from betpredict.robot.engine import BOOKMAKER_LABEL  # noqa: E402


INFO_ONLY_KINDS = frozenset({"acca_50", "acca_100", "acca_500", "acca_1000", "acca_boost"})


def _sb_pick(conn: sqlite3.Connection, match_id: int, market: str, outcome: str) -> Dict[str, Any]:
    """Piața și selecția Superbet + id-urile ei (``ref``), ca biletul precompletat să nu depindă de citirea ofertei din telefon."""
    try:
        r = conn.execute("SELECT ref FROM sb_offer WHERE match_id=? AND market_name=? AND outcome=?", (match_id, market, outcome)).fetchone()
    except sqlite3.OperationalError:
        r = None
    return {"market": market, "outcome": outcome, **({"ref": r[0]} if r and r[0] else {})}


def _claude_label(x: Dict[str, Any]) -> str:
    """Piața generală pe înțeles, cu numele echipelor: „Câștigă Anderlecht”, nu „Final: 1”."""
    mn, _, oc = str(x["selection"] or "")[3:].partition("|")
    h, a = x["home"], x["away"]
    win = {"1": f"Câștigă {h}", "2": f"Câștigă {a}", "X": "Egal"}
    named = oc.replace("{H}", h).replace("{A}", a)
    if ";" in mn:  # SuperPariu: piața și ieșirea au același text
        return " + ".join(re.sub(r"(\d)\.5", r"\1,5", named).split("; "))
    if mn == "Final":
        return win.get(oc, x["label"])
    if mn.startswith("Egal - Pariul"):
        return f"{named}, la egal se rambursează"
    if mn == "1X2 & GG":
        r, _, gg = oc.partition(" & ")
        return f"{win.get(r, r)} & {'ambele marchează' if gg == 'Da' else 'nu marchează ambele'}"
    return f"{mn.replace('{H}', h).replace('{A}', a)}: {named}"


def _sb_general_pick(conn: sqlite3.Connection, match_id: int, key: str) -> Optional[Dict[str, Any]]:
    """Cheia generală „SB:piață|ieșire” (echipele ca {H}/{A}) → piața și selecția exact cum sunt în oferta Superbet, cu id-urile."""
    from betpredict.builder import market_settle as MS

    try:
        rows = conn.execute("SELECT market_name, outcome, price, ref FROM sb_offer WHERE match_id=?", (match_id,)).fetchall()
    except sqlite3.OperationalError:
        return None
    t = MS.teams({(r[0] or "", r[1] or ""): float(r[2] or 0) for r in rows if r[2]}, MS.home_of(conn, match_id))
    for mn, oc, _p, ref in rows:
        if MS.key_of(MS.canon(mn or "", t), MS.canon(oc or "", t)) == key:
            return {"market": mn, "outcome": oc, **({"ref": ref} if ref else {})}
    return None


# Piețele Robotului principal în oferta Superbet: id-ul pieței și numele selecției (ca în aplicație).
SB_ROBOT = {"1x2": 547, "double_chance": 531, "draw_no_bet": 555, "btts": 539, "over_under": 200734}


def _robot_pick(conn: sqlite3.Connection, match_id: int, market: str, line: Optional[float], sel: str) -> Optional[Dict[str, Any]]:
    mid = SB_ROBOT.get(market)
    if not mid:
        return None
    try:
        rows = conn.execute("SELECT market_name, outcome, ref FROM sb_offer WHERE match_id=? AND market_id=? ORDER BY rowid",
                            (match_id, mid)).fetchall()
    except sqlite3.OperationalError:
        return None
    if market == "1x2":
        want = {"HOME": "1", "DRAW": "X", "AWAY": "2"}.get(sel)
    elif market == "double_chance":
        want = sel
    elif market == "btts":
        want = "Da" if sel == "YES" else "Nu"
    elif market == "over_under":
        want = f"{'Peste' if sel == 'OVER' else 'Sub'} {line:g}" if line is not None else None
    else:  # egal = pariu returnat: întâi gazdele, apoi oaspeții
        pick = rows[0] if sel == "HOME" and rows else rows[1] if sel == "AWAY" and len(rows) > 1 else None
        return {"market": pick[0], "outcome": pick[1], **({"ref": pick[2]} if pick[2] else {})} if pick else None
    r = next((r for r in rows if r[1].strip() == want), None) if want else None
    return {"market": r[0], "outcome": r[1], **({"ref": r[2]} if r[2] else {})} if r else None


PLAY_KINDS = ("acca_super", "acca_corners", "acca_week", "acca_sa", "acca_r2", "acca_promo", "claude", "muse")
PLAY_STALE_MIN = 20    # selecția necitită la ultima citire a meciului = scoasă din ofertă (ca la ``claude_markets``)
PLAY_MAX_H = 12        # ofertă mai veche de atât: nu știm cât plătește acum


OFF_STATUS = ("postponed", "cancelled", "canceled", "abandoned")


def play_now(conn: sqlite3.Connection, legs: List[Dict[str, Any]], now: datetime) -> Optional[Dict[str, Any]]:
    """Se mai poate pune biletul întreg pe Superbet și cât plătește acum, cu SuperBonus (None după startul primului meci).

    Nu spune „cota a scăzut, sari”: pe 14.273 de selecții (1X2 și goluri, 13.11–27.12.2026) cele scăzute cu 2–10% au întors 0,95 la
    noua cotă, față de 0,94 la cele neschimbate. Contează doar ce chiar strică biletul: o selecție scoasă sau SuperBonusul pierdut."""
    from betpredict.builder.calea100 import BONUS_MIN, bonus_on
    from betpredict.timeutil import canon_utc

    if not legs or any(x["result"] or not x["kickoff_utc"] or not x["odds"] for x in legs) \
            or min(canon_utc(x["kickoff_utc"]) for x in legs) <= canon_utc(now.isoformat()):
        return None
    ts = lambda s: datetime.fromisoformat(canon_utc(s).replace("Z", "+00:00"))  # noqa: E731
    was, cur, missing, unread, read = [], [], 0, 0, []
    for x in legs:
        was.append(x["odds"])
        price = None
        if x.get("postponed"):  # Superbet scoate oferta, deci ultima cotă citită n-ar mai arăta că lipsește
            missing += 1
            cur.append(x["odds"])
            continue
        last = conn.execute("SELECT MAX(observed_at) FROM sb_offer WHERE match_id=?", (x["match_id"],)).fetchone()[0]
        pk = x.get("sb_pick")
        if last and now - ts(last) <= timedelta(hours=PLAY_MAX_H):
            r = conn.execute("SELECT price, observed_at FROM sb_offer WHERE match_id=? AND market_name=? AND outcome=?",
                             (x["match_id"], pk["market"], pk["outcome"])).fetchone() if pk else None
            if x.get("unavailable") or (r and ts(last) - ts(r[1]) > timedelta(minutes=PLAY_STALE_MIN)):
                missing += 1
                x["unavailable"] = True
            elif r:
                price = float(r[0])
                read.append(last)
                if abs(price / x["odds"] - 1) >= 0.05 or price < BONUS_MIN <= x["odds"]:  # sub 1,40 nu mai intră la SuperBonus
                    x["odds_now"] = price
                else:
                    x.pop("odds_now", None)
        if price is None and not x.get("unavailable"):
            unread += 1
        cur.append(price or x["odds"])

    def pays(odds: List[float]) -> Tuple[float, float, float]:
        total, b = math.prod(odds), bonus_on(odds, [str(x.get("market")).startswith("boost") for x in legs])
        return round(total, 2), b, round(total + (total - 1) * b, 2)

    (_, b0, p0), (t1, b1, p1) = pays(was), pays(cur)
    return {"odds": t1, "pays": p1, "pays_was": p0, "bonus": b1, "bonus_was": b0, "missing": missing, "unread": unread,
            "read_at": canon_utc(min(read)) if read else None}


def ticket_json(conn: sqlite3.Connection, t: sqlite3.Row, with_reasons: bool = True) -> Dict[str, Any]:
    legs = conn.execute(
        """SELECT tl.*, p.p_calibrated, p.grade, p.line, p.market AS pmarket, m.kickoff_utc, m.home_name, m.away_name,
                  m.ft_home, m.ft_away, lower(m.status) AS mstatus, l.name AS league_name,
                  (SELECT ext_id FROM ext_event x WHERE x.match_id = tl.match_id AND x.source = 'superbet') AS sb_event_id
           FROM ticket_leg tl LEFT JOIN prediction p ON p.id = tl.prediction_id
           LEFT JOIN match m ON m.id = tl.match_id LEFT JOIN league l ON l.id = m.league_id
           WHERE tl.ticket_id = ? ORDER BY m.kickoff_utc""",
        (t["id"],),
    ).fetchall()
    out_legs = []
    eff = 1.0
    settled = 0
    # Re-prețuire pentru AFIȘARE: biletele încă în joc arată cota Superbet curentă (jucabilă) pe fiecare
    # selecție nedecontată; cota publicată rămâne în DB și în ``odds_published`` → statisticile nu se schimbă.
    pending = t["status"] == "pending"
    sb: Dict[int, Dict[str, Dict[str, float]]] = {}
    if pending:
        try:
            sb = repo.latest_odds(conn, sorted({l["match_id"] for l in legs if l["match_id"] and not l["result"]}), source="superbet")
        except sqlite3.Error:
            sb = {}
    # Super Cota pe același rezultat 1X2: plătește în medie cu ~4% mai mult decât „Final” (591 decontate, 13.11–10.12:
    # ROI +0.6% față de −3.5%). Doar un semn pe card: biletul și cota lui rămân cum au fost publicate.
    sc: Dict[Tuple[int, str], float] = {}
    if pending:
        ids = sorted({l["match_id"] for l in legs if l["match_id"] and not l["result"] and (l["market"] or "").startswith("1x2")})
        if ids:
            try:
                for mid, name, price in conn.execute(
                        f"SELECT match_id, name, price FROM sb_boost WHERE kind='super_cota' AND match_id IN ({','.join('?' * len(ids))})", ids):
                    sc[(mid, {"SC-1": "HOME", "SC-X": "DRAW", "SC-2": "AWAY"}.get(name, ""))] = float(price)
            except sqlite3.Error:
                sc = {}
    play_total = 1.0
    repriced = False
    for l in legs:
        market, _, line_s = (l["market"] or "").partition("|")
        line = float(line_s) if line_s else (l["line"] or 0.0)
        res = l["result"]
        if res:
            settled += 1
        eff *= 1.0 if res == "void" else l["odds"]
        o_play, src_play = l["odds"], l["odds_source"]
        if pending and not res and src_play != "superbet":
            o_sb = ((sb.get(l["match_id"]) or {}).get(market_key(market, line)) or {}).get(l["selection"])
            if o_sb and o_sb > 1.0:
                o_play, src_play, repriced = o_sb, "superbet", True
        play_total *= 1.0 if res == "void" else o_play
        out_legs.append({
            "prediction_id": l["prediction_id"], "match_id": l["match_id"], "kickoff_utc": l["kickoff_utc"],
            "sb_event_id": l["sb_event_id"],
            "superbet_url": _sb_url(l["home_name"], l["away_name"], l["sb_event_id"]) if l["sb_event_id"] else None,
            "league": l["league_name"] or "Ligă necunoscută", "home": l["home_name"], "away": l["away_name"],
            "market": market, "line": line or None, "selection": l["selection"], "label": label_ro(market, line, l["selection"]),
            "odds": o_play, "odds_published": l["odds"], "odds_source_published": l["odds_source"],
            "p": l["p_calibrated"], "grade": l["grade"], "result": res,
            "odds_source": src_play, "bookmaker": BOOKMAKER_LABEL.get(src_play or "bsd_consensus") if o_play else None,
            "closing_odds": l["closing_odds"],
            "score": f"{l['ft_home']}-{l['ft_away']}" if l["ft_home"] is not None else None,
            **({"unavailable": True, "postponed": True} if pending and not res and l["mstatus"] in OFF_STATUS else {}),
            **({"super_cota": sc[(l["match_id"], l["selection"])]} if not res and market == "1x2"
               and sc.get((l["match_id"], l["selection"]), 0) > (o_play or 0) + 0.005 else {}),
        })
    notes = {}
    try:
        notes = json.loads(t["notes"] or "{}")
    except ValueError:
        pass
    from betpredict.builder.v4tickets import LEG_SHRINK, LOTTERY_VALIDATED, TICKET_EV_CAP

    try:  # absenți de scurtă durată (API-Football), unde îi avem
        from betpredict.experimental.supersocial import absences

        ab = absences(conn)
    except Exception:  # noqa: BLE001
        ab = {}
    for x in out_legs:
        a_ = ab.get(x["match_id"])
        x["absences"] = {"home": a_[0], "away": a_[1]} if a_ and (a_[0] or a_[1]) else None
    if pending:  # piețele Robotului principal (și în biletele Stil, „R:1x2:0:HOME”): id-urile Superbet pentru biletul precompletat
        for x in out_legs:
            if x["result"]:
                continue
            if x["market"] in SB_ROBOT:
                pk = _robot_pick(conn, x["match_id"], x["market"], x["line"], x["selection"])
            elif x["market"] == "ss" and str(x["selection"]).startswith("R:"):
                _, m_, ln_, sel_ = x["selection"].split(":")
                pk = _robot_pick(conn, x["match_id"], m_, float(ln_), sel_)
            else:
                continue
            if pk:
                x["sb_pick"] = pk
    if pending:  # cotele mărite: piața și selecția exact ca în oferta Superbet, pentru biletul precompletat
        for x in out_legs:
            if x["market"] != "boost" or x["result"]:
                continue
            sel = x["selection"] or ""
            name = sel.replace("Super Cota ", "SC-") if sel.startswith("Super Cota ") else sel
            try:
                row = conn.execute("SELECT market_name, name, ref FROM sb_boost WHERE match_id=? AND name=? ORDER BY last_seen DESC LIMIT 1",
                                   (x["match_id"], name)).fetchone()
            except sqlite3.OperationalError:
                row = None
            if row and row[0]:
                x["sb_pick"] = {"market": row[0], "outcome": row[1], **({"ref": row[2]} if row[2] else {})}
    if pending and t["kind"] in ("acca_stil", "acca_seg", "acca_mono", "acca_test", "acca_super", "acca_week", "acca_sa", "acca_r2", "acca_promo", "pyramid"):  # se mai poate pune fiecare selecție pe Superbet, și la ce cotă (pyramid adăugat 15.12.2026: picioarele Stil din piramidă rămâneau fără sb_pick, doar pagină de meci)
        try:
            from betpredict.experimental.supersocial import BB_KEYS, bb_legs, offer_now, playable
            from datetime import datetime as _dt, timezone as _tz

            now_s = _dt.now(_tz.utc).isoformat()[:19] + "Z"
            for x in out_legs:
                if x["result"] or x["market"] != "ss" or not x["kickoff_utc"] or x["kickoff_utc"] <= now_s:
                    continue
                ok, now_p = playable(conn, x["match_id"], x["selection"], x["home"], x["away"])
                if not ok:
                    x["unavailable"] = True
                elif now_p and x["odds"] and abs(now_p / x["odds"] - 1) >= 0.10:
                    x["odds_now"] = now_p
                if not ok:
                    continue
                names = offer_now(conn, x["match_id"], x["home"], x["away"], names=True)
                if x["selection"] in BB_KEYS:  # Bet Builder: ce bifezi în meci, cu numele de pe Superbet
                    steps = [names.get(k) for k in bb_legs(x["selection"])]
                    if all(steps):
                        x["bb_steps"] = [f"{m}: {o}" for m, o in steps]
                        x["bb_picks"] = [_sb_pick(conn, x["match_id"], m, o) for m, o in steps]
                elif x["selection"] in names:  # selecție simplă: intră direct în biletul precompletat
                    x["sb_pick"] = _sb_pick(conn, x["match_id"], *names[x["selection"]])
        except Exception:  # noqa: BLE001
            pass
    lp = notes.get("leg_p") or {}
    if lp:  # Stil Supersocial: șansa realistă pe selecție (pentru variantele sistem), salvată la construirea biletului
        for x in out_legs:
            if x["p"] is None:
                x["p"] = lp.get(f"{x['match_id']}|{x['selection']}")
    leg_why = {(r.get("m"), r.get("s")): r.get("r") or [] for r in (notes.get("leg_reasons") or []) if isinstance(r, dict)}
    sa_saved = set(notes.get("sa_saved") or [])  # câștigate la Superbet fiindcă echipa a condus cu 2 goluri
    for x in out_legs:
        if x["match_id"] in sa_saved and x["market"] in ("1x2", "sb") and x["result"] == "won":
            x["sa_saved"] = True
        why = leg_why.get((x["match_id"], x["selection"]))
        if why:
            x["reasons"] = why
        if t["kind"] in ("claude", "acca_week", "acca_promo") and x["market"] == "sb":
            x["label"] = _claude_label(x)
        if x["market"] == "interval" and not x["result"]:
            x["label"] = "Interval 2–6 goluri"
            x["sb_pick"] = _sb_pick(conn, x["match_id"], "Interval goluri", x["selection"])
            continue
        if not x["result"] and x["market"] == "sb" and str(x["selection"] or "").startswith("SB:"):
            pk = _sb_general_pick(conn, x["match_id"], x["selection"])
            if pk:  # piață generală găsită de Robot (ex. „Total goluri asiatice: Sub 3.75”): selecția exactă din oferta Superbet
                x["sb_pick"] = pk
            continue
        if x["result"] or x["market"] != "bb" or "|" not in (x["selection"] or ""):
            continue
        mname, _, outcome = x["selection"].partition("|")
        x["label"] = short_bb_label(mname, outcome)
        x["sb_pick"] = _sb_pick(conn, x["match_id"], mname, outcome)
    if pending:  # „1”/„2” plătite și la 2 goluri avans
        from betpredict.builder.claude_markets import in_sa
        from betpredict.ingest import superavantaj as SA

        for x in out_legs:
            if not x["result"] and SA.side(x["market"], x["selection"]) is not None and in_sa(conn, x["match_id"]):
                x["sa"] = True
            # Super Cota n-are SuperAvantaj și nu se numără la SuperBonus: pierde mai mult decât aduce cota în plus
            if x.get("sa") or notes.get("superbonus"):
                x.pop("super_cota", None)
        try:  # cât valorează fiecare selecție la prețul corect de acum: după asta se aleg și se descriu biletele
            from betpredict.publish.leg_value import leg_q

            for x in out_legs:
                q = leg_q(conn, x) if x["match_id"] else None
                if q is not None:
                    x["q"] = q
        except Exception as exc:  # noqa: BLE001 — fără preț rămân treptele după cotă
            _soft("valoarea selecțiilor", exc)
    play = None
    if pending and t["kind"] in PLAY_KINDS:
        try:
            play = play_now(conn, out_legs, datetime.now(timezone.utc))
        except Exception as exc:  # noqa: BLE001 — verdictul nu oprește publicarea
            _soft("verdictul de pus biletul", exc)
    board = (t["variant"] or "") in ("t100", "t1000", "t10000", "i20", "i30")
    lottery = False if board else bool(notes.get("lottery"))
    sys_k = int((notes.get("backtest") or {}).get("system") or notes.get("system") or 0)
    risk_ack = lottery or bool(notes.get("risk_acknowledged")) or t["kind"] in ("acca_value", "acca_double")
    p_t, ev_t = t["p_ticket"], t["ev"]
    if lottery and p_t is not None and "p_raw" not in notes:  # bilete create înainte de corecție: aplicăm corecția la afișare
        p_t = p_t * LEG_SHRINK ** max(1, len(out_legs))
        ev_t = p_t * (t["total_odds"] or 0) - 1
    if ev_t is not None:
        ev_t = round(min(TICKET_EV_CAP, ev_t), 4)
    if p_t is not None:
        p_t = round(p_t, 6)
    from betpredict.settle import settled_odds, won_multiplier

    d: Dict[str, Any] = {
        "id": t["id"], "kind": t["kind"], "variant": t["variant"],
        "variant_label": VARIANTS.get(t["variant"], {"principal": "Principal", "alternativa": "Alternativă", "multi_zi": "Multi-zi",
                                                     # piramidele: numele, nu codul intern (apare și în notificările din aplicația Android)
                                                     "p120": "Piramida 1,45", "p120_alt": "Piramida 1,45",
                                                     "sa10": "SuperAvantaj ~10", "sa50": "SuperAvantaj ~50", "sa100": "SuperAvantaj ~100", "sa400": "SuperAvantaj ~400", "sl": "Promoția SuperLiga", "w1": "3 zile · cotă mică", "w2": "7 zile · SuperBonus", "w3": "7 zile · big win 4.000+", "w4": "7 zile · big win 1.000+", "w5": "7 zile · big win SuperAvantaj", "week": "7 zile",
                                                     "psa": "Piramida SuperAvantaj", "psa_alt": "Piramida SuperAvantaj"}.get(t["variant"], t["variant"])),
        "created_by": t["created_by"], "date": t["day"], "created_at": t["created_at"],
        "generated_label": _generated_label(t["created_at"]), "is_new": False,
        "target_odds": t["target_odds"],
        # Pentru pending, derivăm cota din selecțiile publicate; nu lăsăm agregatul vechi să eticheteze
        # drept 50+ un bilet căruia îi lipsesc picioare (ex. ID 3306). Cota la plasare rămâne produsul din DB.
        "total_odds": round(play_total, 2) if pending else t["total_odds"], "total_odds_published": round(eff, 2),
        "repriced": repriced,
        "bookmakers": sorted({x["bookmaker"] for x in out_legs if x["bookmaker"]}), "p_ticket": p_t, "ev": ev_t, "p_ticket_raw": notes.get("p_raw", t["p_ticket"]) if lottery else None,
        "status": t["status"], "payout": t["payout"], "settled_legs": settled, "legs_count": len(out_legs),
        "stake": t["stake"],
        # doar la câștigate cu selecții anulate sau pe jumătate: cota la care s-a plătit de fapt
        **({"paid": won_multiplier(conn, t["id"], t["total_odds"], t["notes"])} if t["status"] == "won" and notes.get("superbonus") and settled_odds(conn, t["id"])
           else {"paid": settled_odds(conn, t["id"]) or 0.0} if t["status"] == "partial" else {}),
        **({"settled_odds": so} if t["status"] == "won" and (so := settled_odds(conn, t["id"])) else {}),
        "effective_odds": round((t["payout"] or 0) / t["stake"], 2) if t["status"] in ("won", "lost", "partial") and t["stake"] else round(eff, 2),
        "system": sys_k or None, "system_label": f"sistem {len(out_legs) - sys_k}/{len(out_legs)}" if sys_k else None, "legs": out_legs,
        "stake_units": _stake_units(t),
        "clv": t["clv"] if "clv" in t.keys() else None,
        "safe": t["kind"] == "acca_safe",
        # EV<0 (sau bilet sigur) = doar informativ, nu se recomandă la joc
        # Alin (11.10): biletele de valoare/loterie/super sunt jucabile cu risc asumat (EV realist afișat); sigurul rămâne informativ
        # audit 17.10: 0 din 27 la cotele 50/100/500 și la biletele cu cote mărite → doar informative (urmărite, decontate)
        "informational": (not board) and (t["kind"] in INFO_ONLY_KINDS or (t["kind"] == "pyramid" and not (t["variant"] or "").startswith(("pmici", "pr5", "pr10", "pmix140", "pmix25", "pgoal130"))) or (not risk_ack and bool(notes.get("informational")
                         or (t["kind"] or "").startswith("acca_") and t["kind"] != "acca_safe" and ev_t is not None and ev_t < 0))),  # 25.10: sigurul are miză reală
        "risk_acknowledged": risk_ack, "backtest": notes.get("backtest"),
        # v4: coș de statistici + variante sistem Superbet (k/n) cu tabel de câștig la 0/1/2 ratări
        "bucket": ticket_bucket(t["kind"], t["variant"], notes),
        "lottery": lottery,
        "system_pick": notes.get("system_pick"),
        "systems": [],  # utilizatorul joacă bilete simple; nu publicăm nici calcule de sistem vechi/stale
    }
    if play:
        d["play"] = play
    if notes.get("label") and (lottery or notes.get("tier") or notes.get("superbonus_tier")):
        d["variant_label"] = notes["label"]
    elif lottery:
        d["variant_label"] = "Loterie · miză mică" + (" · multi-zi" if t["variant"] == "multi_zi" else "")
    if notes.get("tier"):
        d["tier"] = notes["tier"]
        d["recommended"] = bool(notes.get("recommended"))
    if notes.get("paper"):
        d["paper"] = d["experimental"] = True
    for key in ("superbonus", "extra", "test", "one_in_n", "p_market", "market_ev", "breakeven_leg_roi", "safer_swap", "stuck_reason", "no_data", "p_mc", "p_mc_lo", "p_mc_hi", "ev_mc", "round_first"):
        if notes.get(key) is not None:
            d[key] = notes[key]
    if isinstance(d.get("superbonus"), (int, float)) and (d["superbonus"] > 1.0 or d["superbonus"] == 1.0 and t["kind"] == "acca_corners"):
        # biletele de cornere de până la 1.01.2027 îl țin în procente (75, dar și 1 = 1%), aplicația așteaptă 0.75; 100% cere 25 de selecții
        d["superbonus"] = round(d["superbonus"] / 100, 4)
    if notes.get("market_ev") is not None:
        d["ev"] = notes["market_ev"]
        d["p_ticket"] = notes.get("p_market", d.get("p_ticket"))
    weak = notes.get("weakest") or {}
    for x in out_legs:
        x["is_weakest"] = bool(weak) and x["match_id"] == weak.get("match_id") and x["selection"] == weak.get("selection")
        x["steam"] = x["selection"] in (notes.get("steam") or [])
    if notes.get("pattern"):
        d["variant_label"] = notes.get("label") or "Tiparul 80%+"
    if notes.get("segments"):
        d["variant_label"] = notes.get("label") or "Meciuri potrivite"
    if notes.get("mono"):  # „O singură piață” și rubrica Test
        d["variant_label"] = notes.get("label") or "O singură piață"
    if notes.get("stil"):
        d["variant_label"] = notes.get("label") or "Stil Supersocial"
        d["playable"] = notes.get("playable") is True
        d["experimental"] = not d["playable"]
    if notes.get("super"):
        d["variant_label"] = notes.get("label") or "Robot 1000+"
        d["paper"] = True
    if notes.get("soft_draw"):
        d["variant_label"] = notes.get("label") or "Egaluri Superbet"
        d["experimental"] = True
        d["soft_events"] = notes.get("events") or []
    if notes.get("super"):
        d["variant_label"] = "Super bilet · " + ((notes.get("backtest") or {}).get("label") or "")
    trk = {"principal": "2.00", "p120": "1.20", "p140": "1.40", "p160": "1.60", "pboost": "boost", "pmici": "mici", "pr5": "r5", "pr10": "r10", "pr100": "r100", "pmix140": "mix140", "pmix25": "mix25", "pgoal130": "goal130"}.get(t["variant"] or "") if t["kind"] == "pyramid" else None
    if trk and t["status"] == "pending":  # instrucțiunea zilei (folosită și de notificări)
        a = _pyr_action(conn, trk, t["id"]) or {}
        d["pyr_track"], d["pyr_action"], d["pyr_action_text"] = trk, a.get("short"), " ".join(x for x in (a.get("text"), a.get("today")) if x)
    if t["kind"] in PAPER_KINDS or notes.get("stil"):  # păstrează marcajul vechi pe hârtie; noile bilete pot declara explicit că sunt jucabile
        if notes.get("stil") and notes.get("playable") is True:
            d["playable"] = True
            d["experimental"] = d["paper"] = False
        else:
            d["experimental"] = d["paper"] = True
    if t["kind"] == "pyramid" and (t["variant"] or "").startswith("pr100"):
        d["experimental"] = d["paper"] = True  # Piramida 100+: pe hârtie până la un eșantion live
        d["variant_label"] = "Piramida 100+ · pe hârtie"
    if t["kind"] == "pyramid" and t["variant"] == "pmix140":
        d["variant_label"] = "Piramida Mix 1.40"
    if t["kind"] == "pyramid" and t["variant"] == "pmix25":
        d["variant_label"] = "Piramida Mix 2.5×5"
    if t["kind"] == "pyramid" and t["variant"] == "pgoal130":
        d["variant_label"] = "Piramida 1.50–1.70"
    if any(str(x.get("selection") or "").startswith("Super Cota") for x in out_legs if x.get("market") == "boost"):
        d["experimental"] = d["paper"] = True  # 25.10 (Alin): Super Cota (−10% istoric) = pe hârtie, urmărită mai departe
    if notes.get("calea"):
        d["variant_label"] = notes.get("label") or "Calea 100+"
        d["calea"] = True
        d["p_honest"] = notes.get("p_honest")
        d["calea_tier"] = notes.get("tier")
        d["calea_tier_label"] = notes.get("tier_label")
    from betpredict.builder.label_gate import below_label

    # 25.10 (Alin): „100+ / 500+ / 1000+” doar dacă cota reală (re-prețuită la Superbet acum) atinge pragul; altfel nu se publică
    d["below_label"] = bool(t["status"] == "pending" and not settled and below_label(t["kind"], d.get("total_odds"), d.get("variant_label")))
    if with_reasons:
        d["reasons"] = notes.get("reasons", [])
    return d


PAPER_KINDS = {"acca_test", "acca_mono", "acca_stil"}


def ticket_bucket(kind: Optional[str], variant: Optional[str], notes: Optional[Dict[str, Any]] = None) -> str:
    kind = kind or ""
    if kind == "pyramid":
        v = variant or ""
        return ("Piramidă Cote mărite" if v.startswith("pboost") else "Piramidă 1,45" if v.startswith("p120") else "Piramidă 1.60" if v.startswith("p160") else "Piramidă 1.40" if v.startswith("p140") else "Piramidă Ligi mici" if v.startswith("pmici") else "Piramidă Mix 1.40" if v.startswith("pmix140") else "Piramidă Mix 2.5×5" if v.startswith("pmix25") else "Piramidă 1.50–1.70" if v.startswith("pgoal130") else "Piramidă 100+" if v.startswith("pr100") else "Piramidă ~5" if v.startswith("pr5")
            else "Piramidă ~10" if v.startswith("pr10") else "Piramidă")
    if kind == "acca_10000" or (variant or "") == "t10000":
        return "Lung 10.000+ · experimental"
    if kind == "acca_1000" or (variant or "") == "t1000":
        return "Lung 1.000+ · experimental"
    if (variant or "") == "t100":
        return "Scurt 100+"
    if kind == "acca_board":
        return "Mediu ~300" if (variant or "").startswith("mediu") else "Acumulator scurt"
    if kind == "acca_soft" or (notes or {}).get("soft_draw"):
        return "Egaluri Superbet"
    if kind == "acca_super":
        return "Robot 1000+"
    if kind == "acca_r2":
        return "Robot 2"
    if kind == "acca_sa":
        return "SuperAvantaj"
    if kind == "acca_promo":
        return "Promoția SuperLiga"
    if kind == "acca_week":
        return "3 zile" if variant == "w1" else "7 zile"
    if kind == "acca_safe":
        return "Sigur"
    if kind == "acca_double":
        return "Dublu de valoare"
    if kind == "acca_value":
        return "Valoare"
    if (notes or {}).get("superbonus_tier") or (variant or "") == "superbonus":
        return "SuperBonus"
    if (notes or {}).get("lung") or (variant or "").startswith("lung"):
        return "Lung 20-30"
    if (notes or {}).get("lottery") or (variant or "").startswith("loterie") or (variant or "") == "scurt":
        return "Loterie scurtă" if (notes or {}).get("tier") == "short" or (variant or "") == "scurt" else "Loterie"
    if kind == "acca_stil" or (variant or "") == "stil_supersocial":
        return "Pe val"
    if kind == "acca_80":
        return "Tiparul 80%+"
    if kind == "acca_seg":
        return "Meciuri potrivite"
    if kind == "acca_mono":
        return "O singură piață"
    if kind == "acca_test":
        return "Test"
    if kind == "acca_calea":
        return "Calea 100+"
    if kind in ("claude", "muse"):
        return kind.capitalize()
    if kind.startswith("acca_"):
        return "Acumulator"
    return "Altele"


def _systems_for(legs: List[Dict[str, Any]], stake: Optional[float]) -> List[Dict[str, Any]]:
    if len(legs) < 3 or any(not l.get("odds") or not l.get("p") for l in legs):
        return []
    from betpredict.builder.system import system_variants

    return system_variants([l["odds"] for l in legs], [min(0.99, l["p"]) for l in legs], stake if stake else 1.0)


def _stake_units(t) -> Optional[float]:
    """Miză sugerată în unități (1u = 1% din bancă): ¼ Kelly plafonat. Piramida: plafon 2u (bancă separată)."""
    from betpredict.builder.tickets import suggested_stake

    kind = t["kind"] or ""
    if kind.startswith("acca_"):
        return t["stake"] if t["stake"] is not None else None
    if kind == "pyramid" and t["p_ticket"] and t["total_odds"]:
        return suggested_stake(t["p_ticket"], t["total_odds"], 2.0)
    return None


def exposure_report(tickets: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Suprapunerea biletelor active: câte bilete cad dacă pică o singură selecție.

    Adaugă pe fiecare bilet ``overlap`` (câte alte bilete au cel puțin o selecție comună) și ``shared_legs``."""
    from betpredict.builder.tickets import MAX_TICKETS_PER_SELECTION

    active = [t for t in tickets if t.get("status") == "pending"]
    by_sel: Dict[Any, List[Dict[str, Any]]] = {}
    for t in active:
        for l in t["legs"]:
            key = l.get("prediction_id") or f"{l['match_id']}|{l['market']}|{l['selection']}"
            by_sel.setdefault(key, []).append(t)
    shared_pairs = set()
    for t in tickets:
        others = {o["id"] for l in t["legs"] for o in by_sel.get(l.get("prediction_id") or f"{l['match_id']}|{l['market']}|{l['selection']}", []) if o["id"] != t["id"]}
        t["overlap"] = len(others)
        t["shared_legs"] = sum(1 for l in t["legs"] if len(by_sel.get(l.get("prediction_id") or f"{l['match_id']}|{l['market']}|{l['selection']}", [])) > 1)
        for o in others:
            shared_pairs.add(tuple(sorted((str(t["id"]), str(o)))))
    top = []
    for key, ts in sorted(by_sel.items(), key=lambda kv: -len(kv[1])):
        if len(ts) < 2:
            break
        leg = next(l for l in ts[0]["legs"] if (l.get("prediction_id") or f"{l['match_id']}|{l['market']}|{l['selection']}") == key)
        top.append({"prediction_id": leg.get("prediction_id"), "label": leg["label"], "home": leg["home"], "away": leg["away"],
                    "kickoff_utc": leg["kickoff_utc"], "tickets": len(ts), "ticket_ids": [t["id"] for t in ts],
                    "stake_units": round(sum(t.get("stake_units") or 0 for t in ts), 2)})
    n = len(active)
    worst = max((len(v) for v in by_sel.values()), default=0)
    return {"max_tickets_per_selection": MAX_TICKETS_PER_SELECTION, "tickets": n, "selections": len(by_sel),
            "max_tickets_on_one_selection": worst, "shared_pairs": len(shared_pairs),
            "pairs_total": n * (n - 1) // 2, "independent_tickets": sum(1 for t in active if not t.get("overlap")),
            "top": top[:15]}


def pick_of_day(tickets: List[Dict[str, Any]]) -> Optional[Any]:
    """„Biletul zilei”: biletul dedicat „biletul_zilei” (~5, 4–6 selecții sigure); altfel cea mai mare șansă cu EV > −5%
    dintre valoare/dublu/Super în curs; altfel cel mai bun EV."""
    c = [t for t in tickets if t.get("status") == "pending" and (t["kind"] in ("acca_value", "acca_double") or t.get("variant") == "super")]
    for t in c:
        if (t.get("variant") or "").startswith("biletul_zilei"):
            return t["id"]
    if not c:
        return None
    ev = lambda t: t.get("ev") if t.get("ev") is not None else -9  # noqa: E731
    ok = [t for t in c if ev(t) > -0.05]
    return (max(ok, key=lambda t: t.get("p_ticket") or 0) if ok else max(c, key=ev))["id"]


def _generated_label(created_at: Optional[str]) -> Optional[str]:
    from betpredict.timeutil import parse_utc, RO_TZ

    dt = parse_utc(created_at or "")
    if not dt:
        return None
    return "generat " + dt.astimezone(RO_TZ).strftime("%H:%M")


def _leg_fp(leg: Dict[str, Any]) -> str:
    line = leg.get("line") or 0
    try:
        ln = f"{float(line):g}"
    except (TypeError, ValueError):
        ln = "0"
    return f"{leg.get('match_id')}|{leg.get('market')}|{ln}|{leg.get('selection')}"


def ticket_fingerprint(t: Dict[str, Any]) -> str:
    import hashlib

    keys = ",".join(sorted(_leg_fp(l) for l in t.get("legs") or []))
    raw = f"{t.get('kind')}|{t.get('variant')}|{keys}"
    return hashlib.sha1(raw.encode()).hexdigest()[:16]


def stamp_freshness(conn: sqlite3.Connection, tickets: List[Dict[str, Any]], prev: Optional[set] = None) -> set:
    """Marchează NOU biletele care nu erau în rularea anterioară. Reîntoarce amprentele de acum."""
    if prev is None:
        import json as _json

        raw = repo.get_state(conn, "tickets.seen_fingerprints") or "{}"
        try:
            prev = set(_json.loads(raw).get("fps") or [])
        except ValueError:
            prev = set()
    current = set()
    for t in tickets:
        fp = ticket_fingerprint(t)
        t["fp"] = fp
        t["is_new"] = t.get("status") == "pending" and fp not in prev
        current.add(fp)
    return current


def publish_tickets(conn: sqlite3.Connection, out_root: Path, days: List[date], today: date) -> None:
    import json as _json

    prev_raw = repo.get_state(conn, "tickets.seen_fingerprints") or "{}"
    try:
        prev = set(_json.loads(prev_raw).get("fps") or [])
    except ValueError:
        prev = set()
    seen: set = set()
    for d in days:
        ts = conn.execute("SELECT * FROM ticket WHERE day=? AND kind LIKE 'acca_%' AND status!='replaced' ORDER BY target_odds, id",
                          (d.isoformat(),)).fetchall()
        tj = [x for x in (ticket_json(conn, t) for t in ts) if not x.get("below_label")]  # „100+” sub prag după re-prețuire: nepublicat
        seen |= stamp_freshness(conn, tj, prev)
        payload = {"schema": "betpredict.tickets.v1", "date": d.isoformat(), "targets": [50, 100, 500], "safe_targets": [2, 3, 5],
                   "tickets": tj, "pick_id": pick_of_day(tj),
                   "notes": [KIND_NOTES[k] for k in ("acca_safe", "acca_50", "acca_100", "acca_500")]}
        write_json(out_root / "api" / "tickets" / f"{d.isoformat()}.json", payload)
        if d == today:
            write_json(out_root / "api" / "tickets" / "today.json", payload)
    try:
        from betpredict.builder.soft_draw import events_doc

        write_json(out_root / "api" / "soft_draw.json", events_doc(conn))
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("egalurile", exc)
    try:  # biletele Muse (duelul zilnic): azi + istoric + monitorizare → api/muse.json
        from betpredict.builder.muse_tickets import muse_doc

        write_json(out_root / "api" / "muse.json", muse_doc(conn, today))
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("biletele Muse", exc)
    try:  # biletele Claude (analiza scrisă de mână) → api/claude.json
        from betpredict.builder.claude_tickets import claude_doc

        write_json(out_root / "api" / "claude.json", claude_doc(conn, today))
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("biletele Claude", exc)
    try:
        from betpredict.builder.super_tickets import stats_doc as super_stats

        write_json(out_root / "api" / "stats" / "super_tickets.json", super_stats(conn))
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("statistica Robotului", exc)
    try:  # raportul de sănătate a predicțiilor (calibrare pe bilete, ROI cu interval pe piețe, alerte)
        from betpredict.builder.health_report import doc as health_doc

        write_json(out_root / "api" / "stats" / "health.json", health_doc(conn))
    except Exception as exc:  # noqa: BLE001
        _soft("raport sănătate", exc)
    try:  # verificarea regulilor de clasare pe meciurile noi
        from betpredict.builder.rule_check import doc as rule_doc

        write_json(out_root / "api" / "stats" / "rule_check.json", rule_doc(conn))
    except Exception as exc:  # noqa: BLE001
        _soft("verificarea regulilor", exc)
    try:  # urmărirea rubricii Cornere
        from betpredict.builder.corner_tickets import stats_doc as corner_stats

        write_json(out_root / "api" / "stats" / "corner_tickets.json", corner_stats(conn))
    except Exception as exc:  # noqa: BLE001
        _soft("cornere stats", exc)
    try:
        from betpredict.builder.super_tickets import recommended_doc

        write_json(out_root / "api" / "recommended.json", recommended_doc(conn))
    except Exception as exc:  # noqa: BLE001 — lista recomandată nu oprește publicarea biletelor
        _soft("recomandate", exc)
    try:
        from betpredict.builder.sa_tickets import list_doc

        write_json(out_root / "api" / "superavantaj.json", list_doc(conn, datetime.now(timezone.utc)))
    except Exception as exc:  # noqa: BLE001
        _soft("lista SuperAvantaj", exc)
    try:  # verificarea zilnică a ofertei SuperAvantaj
        from betpredict.publish.sa_watch import doc as sa_watch_doc

        write_json(out_root / "api" / "stats" / "superavantaj.json", sa_watch_doc(conn))
    except Exception as exc:  # noqa: BLE001
        _soft("verificarea SuperAvantaj", exc)
    promo = None
    try:  # promoția SuperLiga: biletul etapei
        from betpredict.builder.promo_tickets import doc as promo_doc

        promo = promo_doc(conn)
        write_json(out_root / "api" / "promo.json", promo)
    except Exception as exc:  # noqa: BLE001
        _soft("promoția SuperLiga", exc)
    try:  # „Ce joc azi”: lista zilei, salvată și măsurată față de toate biletele; din el și din bilete ies anunțurile pentru telefon
        from betpredict.publish import day_plan, notify

        day_plan.save(conn)
        plan = day_plan.doc(conn)
        write_json(out_root / "api" / "stats" / "plan.json", plan)
        write_json(out_root / "api" / "notify.json", notify.doc(conn, plan, promo=promo))
    except Exception as exc:  # noqa: BLE001
        _soft("planul zilei", exc)
    try:  # cotele de acum la meciurile apropiate: telefonul le compară cu biletele marcate „Îl joc”
        from betpredict.publish.leg_watch import doc as leg_watch_doc

        write_json(out_root / "api" / "leg_watch.json", leg_watch_doc(conn))
    except Exception as exc:  # noqa: BLE001
        _soft("urmărirea biletelor jucate", exc)
    try:  # datele celei de-a doua aplicații (informativă, fără cote)
        from betpredict.publish.app2 import publish as publish_app2

        publish_app2(conn, out_root)
    except Exception as exc:  # noqa: BLE001
        _soft("a doua aplicație", exc)
    try:  # analiza pe meci: api/match/<id>.json (ofertă Superbet, următoarele 3 zile)
        from betpredict.publish.match_analysis import publish_match_analysis

        publish_match_analysis(conn, out_root)
    except Exception as exc:  # noqa: BLE001
        _soft("analiza meciurilor", exc)
    upcoming_days = [d for d in days if d >= today]
    if upcoming_days:
        rows = conn.execute(
            "SELECT * FROM ticket WHERE day>=? AND day<=? AND kind LIKE 'acca_%' AND created_by='robot' AND status!='replaced' "
            "ORDER BY day, CASE WHEN variant='multi_zi' THEN 1 ELSE 0 END, target_odds, id",
            (upcoming_days[0].isoformat(), upcoming_days[-1].isoformat())).fetchall()
        tickets = [x for x in (ticket_json(conn, t) for t in rows) if not x.get("below_label")]
        seen |= stamp_freshness(conn, tickets, prev)
        expo = exposure_report(tickets)
        write_json(out_root / "api" / "tickets" / "upcoming.json",
                   {"schema": "betpredict.tickets_upcoming.v1", "from": upcoming_days[0].isoformat(), "to": upcoming_days[-1].isoformat(),
                    "tickets": tickets, "exposure": expo})
    since = max((today - timedelta(days=90)).isoformat(), STATS_SINCE)  # doar Robotul 3.0
    hist = conn.execute("SELECT * FROM ticket WHERE day >= ? AND status!='replaced' ORDER BY day DESC, target_odds, id", (since,)).fetchall()
    hist_json = [x for x in (ticket_json(conn, t, with_reasons=False) for t in hist) if not x.get("below_label")]
    for x in hist_json:  # istoric: pe biletele încheiate, câmpurile „live” de pe selecții (linkuri și date de plasare)
        if x.get("status") != "pending":  # nu mai sunt folosite de interfață, dar umflă history.json (MB întregi la parsare)
            for leg in x.get("legs") or []:
                for k in ("superbet_url", "sb_event_id", "sb_pick", "bb_steps", "bb_picks", "odds_now", "unavailable", "postponed", "super_cota"):
                    leg.pop(k, None)
    seen |= stamp_freshness(conn, hist_json, prev)
    write_json(out_root / "api" / "tickets" / "history.json",
               {"schema": "betpredict.tickets_history.v1", "tickets": hist_json})
    # Varianta ușoară a istoricului, pentru paginile principale (Acasă, Bilete, Statistici): biletele
    # încheiate intră fără selecții (doar numărători), cele în joc rămân întregi. history.json complet
    # se încarcă doar la cerere (fila Istoric și pagina Istoric) — parsarea lui costa MB întregi peste tot.
    lite_json = []
    for x in hist_json:
        if x.get("status") == "pending":
            lite_json.append(x)
            continue
        legs = x.get("legs") or []
        y = {k: v for k, v in x.items() if k != "legs"}
        y["legs"] = []
        y["legs_n"] = len(legs)
        y["legs_hit"] = sum(1 for l in legs if l.get("result") in ("won", "half_won"))
        y["legs_settled"] = sum(1 for l in legs if l.get("result") not in (None, "pending"))
        lite_json.append(y)
    write_json(out_root / "api" / "tickets" / "history_lite.json",
               {"schema": "betpredict.tickets_history_lite.v1", "tickets": lite_json})
    # Biletele câștigate, întregi (cu selecții): lista „Câștigate” din Statistici, fără cele ~10 MB ale istoricului complet.
    write_json(out_root / "api" / "tickets" / "won.json", won_doc(hist_json))
    # Pierdute la limită (o selecție sau două): fila „La limită” din Bilete.
    write_json(out_root / "api" / "tickets" / "near.json", near_doc(hist_json))
    try:
        from betpredict.publish import close_value
        from betpredict.publish.contest import contest_doc

        try:
            values = close_value.update(conn, hist_json)
        except Exception as exc:  # noqa: BLE001 — fără prețul de la start rămân rezultatele
            _soft("prețul de la start", exc)
            values = {}
        write_json(out_root / "api" / "stats" / "contest.json", contest_doc(hist_json, today, values))
    except Exception as exc:  # noqa: BLE001 — concursul nu oprește publicarea biletelor
        _soft("concurs", exc)
        values = {}
    try:
        from betpredict.builder.r2_tickets import compare_doc

        write_json(out_root / "api" / "stats" / "robot2.json", compare_doc(hist_json, values))
    except Exception as exc:  # noqa: BLE001
        _soft("Robot 2 față de Robot", exc)
    try:
        from betpredict.publish.agree import doc as agree_doc

        write_json(out_root / "api" / "agree.json", agree_doc(conn, hist_json, values))
    except Exception as exc:  # noqa: BLE001
        _soft("potrivirea analizelor", exc)
    # Rezultatele selecțiilor (aceleași 90 de zile ca history.json; biletele mele „Plasat” pot fi vechi de o lună+), pentru decontarea biletelor mele în aplicație: în loc de
    # history.json întreg (~10 MB, secunde de așteptare pe telefon), un fișier mic doar cu meci/piață/rezultat.
    write_json(out_root / "api" / "tickets" / "leg_results.json", leg_results_doc(hist_json, today))
    repo.set_state(conn, "tickets.seen_fingerprints", _json.dumps({"fps": sorted(seen)}))



def won_doc(hist_json: list) -> dict:
    """Doar biletele câștigate, cu selecțiile lor, cele mai noi primele."""
    return {"schema": "betpredict.tickets_won.v1", "tickets": [x for x in hist_json if x.get("status") == "won"]}


_NEAR_SKIP = {"reasons", "absences", "steam", "is_weakest", "closing_odds", "odds_published", "odds_source_published",
              "superbet_url", "sb_event_id", "prediction_id"}


def near_missed(x: dict) -> int:
    """Câte selecții i-au lipsit unui bilet pierdut la limită: 1 (din minimum 4) sau 2 (din minimum 6); altfel 0.

    Biletele cu meciuri nedecontate nu intră: nu se știe încă cât de aproape au fost.
    """
    legs = x.get("legs") or []
    if x.get("status") != "lost" or any(l.get("result") in (None, "pending") for l in legs):
        return 0
    # jumătatea pierdută la linii asiatice strică biletul la fel: un bilet cu 1 pierdută și 6 pe jumătate nu a fost „la un meci”
    k = sum(1 for l in legs if l.get("result") in ("lost", "half_lost"))
    return k if (k == 1 and len(legs) >= 4) or (k == 2 and len(legs) >= 6) else 0


def near_doc(hist_json: list) -> dict:
    """Biletele pierdute la una sau două selecții, cu selecțiile lor, fără câmpurile grele."""
    return {"schema": "betpredict.tickets_near.v1", "tickets": [
        {**x, "legs": [{k: v for k, v in l.items() if k not in _NEAR_SKIP} for l in x["legs"]]}
        for x in hist_json if near_missed(x)]}


def leg_results_doc(hist_json: list, today: date, days: int = 90) -> dict:
    """[match_id, market, line, selection, result, score] pentru fiecare selecție decontată, fără dubluri."""
    since = (today - timedelta(days=days)).isoformat()
    seen: dict = {}
    for x in hist_json:
        if (x.get("date") or "") < since:
            continue
        for l in x.get("legs") or []:
            r = l.get("result")
            if not r or r == "pending" or l.get("match_id") is None:
                continue
            key = (l["match_id"], l.get("market"), l.get("line"), l.get("selection"))
            seen.setdefault(key, [*key, r, l.get("score")])
    return {"schema": "betpredict.leg_results.v1", "since": since, "legs": list(seen.values())}

def publish_pyramid(conn: sqlite3.Connection, out_root: Path, today: date) -> None:
    """Publică separat piramida 1,45 și SuperAvantaj, cu bănci/istorice independente. Value 2.00 s-a oprit (28.12, cerut)."""
    from betpredict.builder.pyramid import KEY_120, RULES_145, ensure_track_tables

    ensure_track_tables(conn, "pyramid120")
    ensure_track_tables(conn, "pyramidvalue200")
    _publish_pyramid_track(conn, out_root, today, KEY_120, "pyramid120_run", "pyramid120_step", RULES_145,
                           "state_120.json", "pyramid_120.json", "1.20")
    try:  # Piramida SuperAvantaj
        from betpredict.builder.pyramid import KEY_SA, RULES_SA

        ensure_track_tables(conn, "pyramidsa")
        _publish_pyramid_track(conn, out_root, today, KEY_SA, "pyramidsa_run", "pyramidsa_step", RULES_SA,
                               "state_sa.json", "pyramid_sa.json", "sa")
    except Exception as exc:  # noqa: BLE001
        _soft("piramida SuperAvantaj", exc)


def _publish_pyramid_track(conn, out_root: Path, today: date, key: str, run_t: str, step_t: str, rules: Dict[str, Any],
                           fname: str, wname: str, track: str) -> None:
    raw = repo.get_state(conn, f"{key}{today.isoformat()}")
    st = json.loads(raw) if raw else {"status": "no_bet", "reason": "Încă nu s-a generat propunerea zilei.", "main": None, "alternatives": []}

    def tk(tid: Optional[int]):
        if not tid:
            return None
        row = conn.execute("SELECT * FROM ticket WHERE id=?", (tid,)).fetchone()
        return ticket_json(conn, row) if row else None

    run = conn.execute(f"SELECT * FROM {run_t} WHERE status='active' ORDER BY id DESC LIMIT 1").fetchone()
    if not run:
        run = conn.execute(f"SELECT * FROM {run_t} WHERE status!='reset' ORDER BY id DESC LIMIT 1").fetchone()
    history = []
    for k in conn.execute("SELECT key, value FROM ingest_state WHERE key LIKE ? ORDER BY key DESC LIMIT 120", (key + '%',)):
        v = json.loads(k["value"])
        t = conn.execute("SELECT * FROM ticket WHERE id=?", (v.get("main"),)).fetchone() if v.get("main") else None
        history.append({"date": k["key"].rsplit(".", 1)[1], "status": v.get("status"), "ticket_id": v.get("main"),
                        "odds": t["total_odds"] if t else None, "p": t["p_ticket"] if t else None,
                        "result": t["status"] if t else None})
    history = [h for h in history if h["date"] >= STATS_SINCE]
    # Seria de cotă 2 a pornit pe 15 noiembrie. Pașii de dinainte (cota ~1.16) nu mai sunt ai ei.
    # Nu tăiem la seria activă: seria pierdută trebuie să rămână vizibilă.
    if track == "1.20":
        from betpredict.builder.pyramid import CORNER2_SINCE

        history = [h for h in history if h["date"] >= CORNER2_SINCE]
    runs = []
    for r in conn.execute(f"SELECT * FROM {run_t} WHERE status!='reset' ORDER BY id DESC LIMIT 50"):
        mx = conn.execute(f"SELECT MAX(bank_after), MAX(date) FROM {step_t} WHERE run_id=?", (r["id"],)).fetchone()
        runs.append({"id": r["id"], "start_date": r["start_date"], "end_date": mx[1] if r["status"] != "active" else None,
                     "steps": r["current_step"], "max_bank": mx[0], "withdrawn": r["withdrawn_total"], "status": r["status"],
                     "bank": r["current_bank"]})
    if track == "1.20":
        from betpredict.builder.pyramid import CORNER2_SINCE

        runs = [x for x in runs if str(x["start_date"] or "") >= CORNER2_SINCE]
    # probabilitatea reală de a ajunge la pasul k (din run-urile încheiate + cel activ)
    reach = []
    steps_reached = [r["steps"] for r in runs]
    if steps_reached:
        for k in range(1, max(steps_reached + [1]) + 1):
            reach.append({"step": k, "p": round(sum(1 for s in steps_reached if s >= k) / len(steps_reached), 3)})
    payload = {
        "schema": "betpredict.pyramid.v1", "date": today.isoformat(), "track": track, "rules": _eff_rules(conn, track, rules),
        "today": {"status": st.get("status"), "reason": st.get("reason"), "main": tk(st.get("main")),
                  "alternatives": [x for x in (tk(a) for a in st.get("alternatives", [])) if x]},
        "run": ({"id": run["id"], "start_date": run["start_date"], "status": run["status"], "step": run["current_step"],
                 "bank": run["current_bank"], "start_bank": run["start_bank"], "withdrawn": run["withdrawn_total"]} if run else None),
        "history": history, "runs": runs, "reach_probability": reach,
        "action": _pyr_action(conn, track, st.get("main")),
        **({"backtest": _pyr_backtest()} if track == "1.40" else {"backtest": _pyr_backtest("pyramid_mici_backtest.json")} if track == "mici"
           else {"backtest": _pyr_backtest(f"pyramid{track.replace('.', '')}_backtest.json")} if track in ("1.60",) else {}),
        # recordul: cei mai mulți pași câștigați la rând (seria activă inclusă)
        "record": _pyr_record(conn, run_t, CORNER2_SINCE if track == "1.20" else None),
        "grid": _pyr_grid(track) if track in ("2.00", "1.40") else None,
        **({"backtest": (_pyr_backtest("pyramid_risk_backtest.json") or {}).get(track)} if track in ("r5", "r10") else {}),
        **({"backtest": _pyr_backtest("pyramid100_backtest.json"), "paper": True, "experimental": True} if track == "r100" else {}),
    }
    if track == "goal130" and not payload.get("backtest"):
        try:
            from betpredict.builder.pyramid_mix import streak_backtest_doc

            payload["backtest"] = streak_backtest_doc(conn)
        except Exception:  # noqa: BLE001
            payload["backtest"] = None
    write_json(out_root / "api" / "pyramid" / fname, payload)
    m = payload["today"]["main"] or {}
    r = payload["run"] or {}
    for w in (wname, "pyramid.json") if track == "1.20" else (wname,):  # „pyramid.json” = cel citit de widget-ul din APK
        write_json(out_root / "api" / "widget" / w, {**widget_pyramid(conn, today, payload["today"], m, r, step_t, track),
                                                       "action": (payload["action"] or {}).get("short"), "action_text": (payload["action"] or {}).get("text"),
                                                       "stake_today": (payload["action"] or {}).get("stake")})


def _eff_rules(conn: sqlite3.Connection, track: str, rules: Dict[str, Any]) -> Dict[str, Any]:
    from betpredict.builder.pyramid_auto import effective_rules

    try:
        return effective_rules(conn, track)
    except Exception:  # noqa: BLE001
        return rules


def _pyr_action(conn: sqlite3.Connection, track: str, tid: Optional[int]) -> Optional[Dict[str, Any]]:
    from betpredict.builder.pyramid_auto import action

    try:
        return action(conn, track, tid)
    except Exception as exc:  # noqa: BLE001
        return {"kind": "error", "text": str(exc)}


def _pyr_grid(track: str) -> Optional[Dict[str, Any]]:
    """Rezumatul grilei de variante (betpredict/lab/pyramid_grid.py) pentru piramida dată."""
    p = Path(__file__).resolve().parents[1] / "lab" / "pyramid_grid.json"
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    x = d["pyramids"].get(track) or {}
    return {"matches": d["matches"], "split": d["split"], "tested": x.get("tested"), "both_positive": x.get("both_positive"),
            "test_positive_share": x.get("test_positive_share"), "baseline": x.get("baseline"), "top": x.get("top_by_train", [])[:5],
            "verdict": x.get("verdict")}


def _pyr_record(conn: sqlite3.Connection, run_t: str, since: Optional[str] = None) -> Dict[str, Any]:
    # seriile închise la pornirea curată („reset”) nu mai intră în record
    sql = f"SELECT id, current_step, start_date FROM {run_t} WHERE status != 'reset'"
    args: tuple = ()
    if since:
        sql += " AND start_date >= ?"
        args = (since,)
    r = conn.execute(sql + " ORDER BY current_step DESC, id DESC LIMIT 1", args).fetchone()
    return {"steps": r["current_step"] if r else 0, "run_id": r["id"] if r else None, "since": r["start_date"] if r else None}


def _pyr_backtest(name: str = "pyramid140_backtest.json") -> Optional[Dict[str, Any]]:
    p = Path(__file__).resolve().parents[1] / "lab" / name
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None


def widget_pyramid(conn: sqlite3.Connection, today: date, td: Dict[str, Any], m: Dict[str, Any], r: Dict[str, Any],
                   step_t: str = "pyramid_step", track: str = "2.00") -> Dict[str, Any]:
    """Starea piramidei pentru widget. ``step`` = pași câștigați ÎNAINTEA biletului de azi (0-based: widget-ul afișează step+1);
    ``step_no`` = același pas, 1-based;
    după o pierdere run-ul e „lost”: ``restart`` = True, următorul pas e 1 cu banca de start."""
    step_row = conn.execute(f"SELECT step_no, bank_before, bank_after, result FROM {step_t} WHERE ticket_id=?",
                            (m.get("id"),)).fetchone() if m.get("id") else None
    run_status = r.get("status")
    restart = run_status in ("lost", "completed")
    return {
        "schema": "betpredict.widget_pyramid.v2", "track": track, "date": today.isoformat(), "status": td.get("status"),
        "reason": td.get("reason"), "odds": m.get("total_odds"), "p": m.get("p_ticket"), "legs": len(m.get("legs") or []),
        "result": m.get("status"),
        "step": (step_row["step_no"] - 1) if step_row else (0 if restart or not r else (r.get("step") or 0)),
        "step_no": step_row["step_no"] if step_row else (1 if restart or not r else (r.get("step") or 0) + 1),
        "stake_bank": step_row["bank_before"] if step_row else None,
        "bank": r.get("bank"), "run_status": run_status, "steps_won": r.get("step"),
        "restart": restart, "next_step": 1 if restart else (r.get("step") or 0) + 1,
        "next_bank": r.get("start_bank") if restart else r.get("bank"),
    }


def publish_settled_csv(conn: sqlite3.Connection, out_root: Path) -> int:
    """One CSV per month of settled predictions. The day JSON only keeps a short window."""
    import csv

    try:
        rows = conn.execute(
            """SELECT substr(p.day, 1, 7) AS month, p.day, p.match_id, m.home_name, m.away_name, l.name,
                      p.market, p.line, p.selection, p.odds_shown, p.p_calibrated, p.p_market_novig, p.result, p.profit_1u
               FROM prediction p JOIN match m ON m.id = p.match_id LEFT JOIN league l ON l.id = m.league_id
               WHERE p.result IN ('won','lost','void','half_won','half_lost') AND p.day IS NOT NULL
               ORDER BY p.day, p.match_id"""
        ).fetchall()
    except sqlite3.Error:
        return 0
    by: Dict[str, List] = {}
    for r in rows:
        by.setdefault(r["month"] or "unknown", []).append(r)
    header = ["day", "match_id", "home", "away", "league", "market", "line", "selection", "odds", "p", "p_market", "result", "profit_1u"]
    n = 0
    for month, items in by.items():
        path = out_root / "api" / "stats" / "settled" / f"{month}.csv"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(header)
            for r in items:
                w.writerow([r["day"], r["match_id"], r["home_name"], r["away_name"], r["name"], r["market"], r["line"],
                            r["selection"], r["odds_shown"], r["p_calibrated"], r["p_market_novig"], r["result"], r["profit_1u"]])
                n += 1
    return n


def publish_stats(conn: sqlite3.Connection, out_root: Path) -> None:
    from betpredict.learn import learning_doc
    from betpredict.stats import compute_stats

    docs = compute_stats(conn)
    for name, doc in docs.items():
        write_json(out_root / "api" / "stats" / f"{name}.json", doc)
    try:
        from betpredict.publish.skill import doc as skill_doc

        write_json(out_root / "api" / "stats" / "skill.json", skill_doc(conn))
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("unde ne pricepem", exc)
    write_json(out_root / "api" / "stats" / "learning.json", learning_doc(conn))
    write_json(out_root / "api" / "lab" / "results.json", lab_doc(conn))
    from betpredict.lab.signals import load as signals_doc

    n_xg = conn.execute("SELECT COUNT(*) FROM match WHERE xg_home IS NOT NULL").fetchone()[0]
    write_json(out_root / "api" / "stats" / "signals.json", {**(signals_doc(conn) or {"sources": []}), "xg_matches": n_xg})
    try:
        from betpredict.publish.steam import steam_doc

        write_json(out_root / "api" / "stats" / "steam.json", steam_doc(conn))
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("mișcarea cotelor", exc)
    try:
        publish_settled_csv(conn, out_root)
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("arhiva predicțiilor", exc)
    try:  # bancă și performanță: ~10, bilete lungi, piramida 1,45 + simulator
        from betpredict.publish.bankroll import publish_bankroll

        publish_bankroll(conn, out_root)
    except Exception as exc:  # noqa: BLE001 — restul se publică
        _soft("bancă și performanță", exc)


def publish_turcia_watch(conn: sqlite3.Connection, out_root: Path) -> Dict[str, Any]:
    """Logarea prospectivă Süper Lig (favorite în deplasare): colectare + decontare + ``api/turcia_watch.json``.

    Doar măsurare, după regula înghețată din cercetarea val-200 (ext-turcia) — nu atinge builderul de bilete.
    """
    from betpredict.builder.turcia_watch import doc as turcia_doc
    from betpredict.builder.turcia_watch import track as turcia_track

    res = turcia_track(conn)
    write_json(out_root / "api" / "turcia_watch.json", turcia_doc(conn))
    return res


def lab_doc(conn: sqlite3.Connection) -> Dict[str, Any]:
    """Rezultatele laboratorului + urmărirea live a „Super biletelor” pe strategie."""
    from betpredict.lab.superbilete import VARIANT, load_results

    doc = load_results()
    live: Dict[str, Dict[str, Any]] = {}
    for t in conn.execute("SELECT status, stake, payout, notes FROM ticket WHERE variant=? AND status!='replaced'", (VARIANT,)):
        try:
            name = (json.loads(t["notes"] or "{}").get("backtest") or {}).get("strategy") or "?"
        except ValueError:
            continue
        r = live.setdefault(name, {"n": 0, "won": 0, "lost": 0, "pending": 0, "staked_u": 0.0, "profit_u": 0.0})
        r["n"] += 1
        st = "won" if t["status"] == "won" else "lost" if t["status"] in ("lost", "partial") else "pending"
        r[st] += 1
        if st != "pending" and (t["stake"] or 0) > 0:
            r["staked_u"] += t["stake"] or 0
            r["profit_u"] += (t["payout"] or 0) - (t["stake"] or 0)  # plata reală, inclusiv sub miză la sisteme
    doc["live"] = live
    from betpredict.experimental.supersocial import live_stats

    doc["stil_supersocial_live"] = live_stats(conn)
    return doc


def publish_meta(conn: sqlite3.Connection, out_root: Path, today: date, quota: Optional[Dict[str, Any]],
                 warnings: List[Any], step: str) -> None:
    last = json.loads(repo.get_state(conn, "meta.last_steps") or "{}")
    last[step] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    with conn:
        repo.set_state(conn, "meta.last_steps", json.dumps(last))
    q = quota or {}
    degraded = bool(warnings) or bool(q.get("exhausted"))
    write_json(out_root / "api" / "meta.json", {
        "schema": "betpredict.meta.v1", "day": today.isoformat(), "model_version": MODEL_LABEL, "model_key": MODEL_VERSION, "app_version": __version__,
        "status": "degraded" if degraded else "ok",
        "quota": {k: q.get(k) for k in ("effective_remaining", "daily_quota", "exhausted")},
        "last_steps": last, "warnings": warnings[:20],
    })


def _sb_url(h, a, e):
    from betpredict.publish.day import superbet_url
    return superbet_url(h, a, e)
