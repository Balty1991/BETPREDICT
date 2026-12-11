"""Piramida zilnică ~2.00: 1–4 evenimente, reinvestire totală, retrageri parțiale (paper tracker)."""

from __future__ import annotations

import itertools
import json
import math
import sqlite3
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from betpredict.builder.pool import Cand, load_pool, ticket_probability
from betpredict.store import repo
from betpredict.timeutil import canon_utc, parse_utc, ro_date_of, ro_day_bounds_utc, ro_today


def one_league_each(combo) -> bool:
    """Meciurile din aceeași ligă, în aceeași zi, nu sunt independente. Un bilet ia o singură ligă o dată."""
    ids = [c.league_id for c in combo]
    known = [i for i in ids if i is not None]
    return len(known) == len(set(known))


# v4 (research §5): edge ≥ 3%, preferă single-uri (o dublă plătește marja de 2 ori), pauză 1 zi după 2 pierderi la rând.
# Fără retragere automată: piramida merge până la 7 pași reinvestind tot; de la pasul „suggest_at” (cel mai bun punct de
# încasare din backtest) aplicația doar PROPUNE retragerea, decizia e a ta (cererea lui Alin, 21.10.2026).
RULES: Dict[str, Any] = {
    "target_odds": 2.0, "band": [1.85, 2.2], "max_legs": 3, "min_p": 0.45, "min_ev": -0.06,
    "start_bank": 100.0, "withdraw_steps": [], "withdraw_pct": 0.0, "profit_withdraw_pct": 0.0,
    "max_steps": 10, "suggest_at": 4, "pause_after_losses": 2, "leg_penalty": 0.03,
    "target_multiple": 10**9, "target_withdraw_pct": 0.0,
    "leg_max": 1.40,  # cel mult 1.40 pe selecție (cererea lui Alin, 22.10.2026): ~2.00 din 2–3 selecții sigure
}


def best_combos(pool: List[Cand], rules=RULES, top: int = 24) -> List[Tuple[List[Cand], float]]:
    lo, hi = rules["band"]
    # probabilitate prudentă (model tras spre piață), ca EV-ul piramidei să nu fie supraestimat
    leg_hi = min(hi, rules.get("leg_max") or hi)
    leg_lo = max(float(rules.get("leg_min", 1.15)), lo ** (1 / rules["max_legs"]) * 0.97)
    cands = [c for c in pool if c.playable and c.grade in ("A", "B") and c.p >= 0.55 and c.p_honest >= 0.50 and leg_lo <= c.odds <= leg_hi]
    best_per_match: Dict[int, Cand] = {}
    for c in cands:
        if c.match_id not in best_per_match or c.ev_honest > best_per_match[c.match_id].ev_honest:
            best_per_match[c.match_id] = c
    cands = sorted(best_per_match.values(), key=lambda c: c.p_honest, reverse=True)[:top]
    out: List[Tuple[List[Cand], float]] = []
    for k in range(1, rules["max_legs"] + 1):
        for combo in itertools.combinations(cands, k):
            if not one_league_each(combo):
                continue
            o = math.prod(c.odds for c in combo)
            if lo <= o <= hi:
                out.append((list(combo), math.prod(c.p_honest for c in combo)))  # p onest (blend spre piață)
    # v4: scor = p − 3 pp pe fiecare selecție în plus (single-urile câștigă la egalitate)
    out.sort(key=lambda x: x[1] - rules.get("leg_penalty", 0.0) * (len(x[0]) - 1), reverse=True)
    return out


def pick_pyramid(pool: List[Cand], rules=RULES) -> Dict[str, Any]:
    combos = best_combos(pool, rules)
    if not combos:
        return {"status": "no_bet", "reason": "Nicio combinație de 1–4 selecții sigure în intervalul de cotă 1.85–2.20.", "main": None, "alternatives": []}
    # v4: prima combinație care trece de edge ≥ 3% (în ordinea scorului)
    ok = [(l, p) for l, p in combos if p * math.prod(c.odds for c in l) - 1 >= rules["min_ev"] and p >= rules["min_p"]]
    main, p_main = ok[0] if ok else combos[0]
    o_main = math.prod(c.odds for c in main)
    ev = p_main * o_main - 1
    if p_main < rules["min_p"] or ev < rules["min_ev"]:
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": f"Azi fără piramidă: cea mai bună combinație are p={p_main:.0%}, EV={ev:+.1%} (minim p≥{rules['min_p']:.0%}, edge≥{rules['min_ev']:.0%}). Zilele fără piramidă cresc șansa reală a seriei."}
    used = {c.match_id for c in main}
    alts = []
    for legs, p in combos[1:]:
        if used & {c.match_id for c in legs}:
            continue
        if p < rules["min_p"] * 0.95:
            break
        alts.append((legs, p))
        used |= {c.match_id for c in legs}
        if len(alts) == 2:
            break
    return {"status": "pick", "reason": f"Combinație p realist={p_main:.0%}, EV realist={ev:+.1%}" + (" — urmărire pe hârtie (EV ≤ 0)" if ev <= 0 else ""), "main": (main, p_main), "alternatives": alts}


def _tuned_rules() -> Dict[str, Any]:
    from betpredict.selflearn import tuned

    return {**RULES, "min_p": tuned("pyramid", "min_p", RULES["min_p"])}  # auto-tuning zilnic (selflearn)


def _insert_ticket(conn, legs: List[Cand], p: float, variant: str, day: date, created: str, target: float = 2.0) -> int:
    total = math.prod(c.odds for c in legs)
    cur = conn.execute(
        """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
           VALUES ('pyramid',?, 'robot', ?, ?, ?, ?, 1.0, 'pending', ?, ?, ?)""",
        (variant, target, round(total, 2), round(p, 6), round(p * total - 1, 4), created,
         json.dumps({"reasons": [f"{len(legs)} selecții, p={p:.0%}"]}, ensure_ascii=False), day.isoformat()),
    )
    tid = cur.lastrowid
    for c in legs:
        market = c.market if c.market == "bb" else f"{c.market}|{c.line:g}"
        conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                     (tid, c.prediction_id if c.prediction_id and c.prediction_id > 0 else None, c.match_id, market, c.selection, c.odds,
                      getattr(c, "odds_source", None)))
    return tid


def build_pyramid_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False) -> Dict[str, Any]:
    key = f"pyramid.day.{day.isoformat()}"
    prev = repo.get_state(conn, key)
    if prev and not replace and json.loads(prev).get("status") == "pick":
        return {"skipped_existing": True}
    pause = _pause_reason(conn, day)
    res = {"status": "no_bet", "reason": pause, "main": None, "alternatives": []} if pause else pick_pyramid(load_pool(conn, day, now), _tuned_rules())
    created = repo.now_iso()
    state: Dict[str, Any] = {"status": res["status"], "reason": res["reason"], "main": None, "alternatives": [], "rules": "v4"}
    if res["status"] == "pick":
        p0 = res["main"][1]
        state["streak_odds"] = {str(k): round(p0 ** k, 4) for k in range(1, RULES["max_steps"] + 1)}  # șansa estimată a seriei de N
    with conn:
        if res["status"] == "pick":
            legs, p = res["main"]
            state["main"] = _insert_ticket(conn, legs, p, "principal", day, created)
            # o singură variantă: cea mai bună (alternativele doar încurcau alegerea)
            run = _active_run(conn, day)
            step_no = (conn.execute("SELECT COALESCE(MAX(step_no), 0) FROM pyramid_step WHERE run_id=?",
                                    (run["id"],)).fetchone()[0]) + 1
            conn.execute(
                "INSERT OR IGNORE INTO pyramid_step (run_id, step_no, date, ticket_id, stake, odds, bank_before) VALUES (?,?,?,?,?,?,?)",
                (run["id"], step_no, day.isoformat(), state["main"], run["current_bank"],
                 round(math.prod(c.odds for c in legs), 2), run["current_bank"]),
            )
        repo.set_state(conn, key, json.dumps(state, ensure_ascii=False))
    return state


def _pause_reason(conn: sqlite3.Connection, day: date) -> Optional[str]:
    """Pauză 1 zi după 2 pierderi la rând (ultima decontată ieri sau azi)."""
    from datetime import timedelta

    rows = conn.execute("SELECT status, day FROM ticket WHERE kind='pyramid' AND variant='principal' AND status IN ('won','lost') "
                        "AND day < ? ORDER BY day DESC LIMIT ?", (day.isoformat(), RULES["pause_after_losses"])).fetchall()
    if len(rows) == RULES["pause_after_losses"] and all(r["status"] == "lost" for r in rows) and rows[0]["day"] >= (day - timedelta(days=1)).isoformat():
        return f"Pauză azi: {RULES['pause_after_losses']} pierderi la rând — verificăm calibrarea înainte de un nou pas."
    return None


def _active_run(conn: sqlite3.Connection, day: date) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM pyramid_run WHERE status='active' ORDER BY id DESC LIMIT 1").fetchone()
    if row:
        return row
    conn.execute("INSERT INTO pyramid_run (start_date, start_bank, status, current_step, current_bank, rule_json) VALUES (?,?,?,?,?,?)",
                 (day.isoformat(), RULES["start_bank"], "active", 0, RULES["start_bank"], json.dumps(RULES)))
    return conn.execute("SELECT * FROM pyramid_run WHERE status='active' ORDER BY id DESC LIMIT 1").fetchone()


def advance_pyramid(conn: sqlite3.Connection, rules: Optional[Dict[str, Any]] = None,
                    run_t: str = "pyramid_run", step_t: str = "pyramid_step") -> Dict[str, int]:
    R = rules or RULES
    """Aplică rezultatele biletelor principale pe run-ul curent (reinvestire + retrageri)."""
    stats = {"steps": 0}
    with conn:
        steps = conn.execute(
            f"""SELECT s.*, t.status AS tstatus, t.payout, t.total_odds FROM {step_t} s JOIN ticket t ON t.id = s.ticket_id
               WHERE s.result IS NULL AND t.status != 'pending' ORDER BY s.date"""
        ).fetchall()
        for s in steps:
            run = conn.execute(f"SELECT * FROM {run_t} WHERE id=?", (s["run_id"],)).fetchone()
            bank = run["current_bank"]
            withdrawn = 0.0
            if run["status"] != "active":
                # pas creat înainte ca run-ul să se încheie: doar îl consemnăm
                conn.execute(f"UPDATE {step_t} SET result=? WHERE run_id=? AND step_no=?",
                             (s["tstatus"], s["run_id"], s["step_no"]))
            elif s["tstatus"] == "lost":
                bank = float(bank or 0)
                stake = float(s["stake"] or 0)
                frac = (stake / bank) if bank > 0 and stake > 0 else float(R.get("stake_fraction") or 1.0)
                frac = min(1.0, max(0.0, frac))
                left = round(bank * (1 - frac), 2) if frac < 0.999 else 0.0
                # O pierdere închide seria, chiar dacă a rămas jumătate de bancă.
                # Banii rămași sunt startul seriei următoare, nu pasul 2 al aceleiași serii.
                conn.execute(f"UPDATE {step_t} SET result='lost', bank_after=? WHERE run_id=? AND step_no=?",
                             (left, s["run_id"], s["step_no"]))
                conn.execute(f"UPDATE {run_t} SET status='lost', current_bank=? WHERE id=?",
                             (left, run["id"]))
            else:
                mult = (s["payout"] or 1.0)  # stake 1 → payout = multiplicatorul (void → 1)
                bank = float(bank or 0)
                stake = float(s["stake"] or 0)
                frac = (stake / bank) if bank > 0 and stake > 0 else float(R.get("stake_fraction") or 1.0)
                frac = min(1.0, max(0.0, frac))
                bank = round(bank * (1 + frac * (mult - 1)), 2)
                step = run["current_step"] + (1 if s["tstatus"] == "won" else 0)
                status = "active"
                if s["tstatus"] == "won":  # v4: retragem 50% din profitul pasului
                    withdrawn = round(max(0.0, bank - run["current_bank"]) * R.get("profit_withdraw_pct", 0.0), 2)
                    if step in R.get("withdraw_steps", []):
                        withdrawn += round((bank - withdrawn) * R["withdraw_pct"], 2)
                if s["tstatus"] == "won" and step >= R.get("max_steps", 99):  # plafon de pași: încasăm și reluăm
                    withdrawn = round(bank, 2)
                    status = "completed"
                if bank - withdrawn >= R["start_bank"] * R["target_multiple"]:
                    withdrawn += round((bank - withdrawn) * R["target_withdraw_pct"], 2)
                    status = "completed"
                bank = round(bank - withdrawn, 2)
                conn.execute(f"UPDATE {step_t} SET result=?, bank_after=?, withdrawn=? WHERE run_id=? AND step_no=?",
                             (s["tstatus"], bank, withdrawn, s["run_id"], s["step_no"]))
                conn.execute(f"UPDATE {run_t} SET current_step=?, current_bank=?, withdrawn_total=withdrawn_total+?, status=? WHERE id=?",
                             (step, bank, withdrawn, status, run["id"]))
            stats["steps"] += 1
    return stats


# Pornire curată (cererea lui Alin, 22.10.2026): seriile active se închid („reset”), biletul de azi devine treapta 1 a unei
# serii noi, iar recordul se numără de la pornire. O singură dată pe pistă (marcaj în ingest_state).
RESET_ID = "2026-10-22"
RESET_TRACKS = ("pyramid120", "pyramid140", "pyramid160", "pyramidboost")
# 15.11.2026: piramida publicată ca „1.20” trece pe cornere, cotă ~2, jumătate de bancă.
# Seria veche se închide o singură dată. Biletul de 1,20 nu se mută în seria nouă.
CORNER2_RESET_ID = "corner2-2026-11-15"
CORNER2_SINCE = "2026-11-15"
# Biletul de cotă 2 e al zilei din România. O dată: cel făcut pe 36 de ore, cu meciuri de mâine, se scoate.
CORNER2_SAMEDAY_ID = "corner2-sameday-v1"


def reset_tracks(conn: sqlite3.Connection, day: date, rules_by_prefix: Dict[str, Dict[str, Any]], reset_id: str = RESET_ID) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for pre, rules in rules_by_prefix.items():
        key = f"pyramid.reset.{pre}.{reset_id}"
        ensure_track_tables(conn, pre)
        if repo.get_state(conn, key):
            continue
        with conn:
            pend = conn.execute(f"""SELECT s.* FROM {pre}_step s JOIN {pre}_run r ON r.id=s.run_id
                                    WHERE r.status='active' AND s.result IS NULL AND s.date=?""", (day.isoformat(),)).fetchone()
            n = conn.execute(f"UPDATE {pre}_run SET status='reset' WHERE status='active'").rowcount
            if pend:
                start = float(rules["start_bank"])
                cur = conn.execute(f"INSERT INTO {pre}_run (start_date, start_bank, status, current_step, current_bank, rule_json) VALUES (?,?,?,?,?,?)",
                                   (day.isoformat(), start, "active", 0, start, json.dumps(rules)))
                conn.execute(f"DELETE FROM {pre}_step WHERE run_id=? AND step_no=?", (pend["run_id"], pend["step_no"]))
                conn.execute(f"INSERT INTO {pre}_step (run_id, step_no, date, ticket_id, stake, odds, bank_before) VALUES (?,?,?,?,?,?,?)",
                             (cur.lastrowid, 1, pend["date"], pend["ticket_id"], start, pend["odds"], start))
            repo.set_state(conn, key, json.dumps({"at": repo.now_iso(), "closed_runs": n, "moved_today": bool(pend)}))
        out[pre] = {"closed_runs": n, "today_is_step_1": bool(pend)}
    return out


def split_corner_lost_series(conn: sqlite3.Connection) -> bool:
    """Seria pierdută pe 15 noiembrie a rămas deschisă, iar biletul de a doua zi e pasul 2 al aceluiași rând.

    O dată: închide seria la pierdere și mută biletul încă neînceput pe o serie nouă, treapta 1,
    cu banca rămasă. Miza noului pas e jumătate din ce a rămas.
    """
    key = "pyramid.series-split.pyramid120.v1"
    ensure_track_tables(conn, "pyramid120")
    if repo.get_state(conn, key):
        return False
    run = conn.execute("SELECT * FROM pyramid120_run WHERE status='active' ORDER BY id DESC LIMIT 1").fetchone()
    moved = 0
    with conn:
        if run:
            steps = conn.execute(
                "SELECT * FROM pyramid120_step WHERE run_id=? ORDER BY date, step_no", (run["id"],)).fetchall()
            lost_at = next((i for i, s in enumerate(steps) if s["result"] == "lost"), None)
            if lost_at is not None:
                lost = steps[lost_at]
                left = float(lost["bank_after"] if lost["bank_after"] is not None else (run["current_bank"] or 0))
                wins = sum(1 for s in steps[:lost_at] if s["result"] == "won")
                conn.execute("UPDATE pyramid120_run SET status='lost', current_step=?, current_bank=? WHERE id=?",
                             (wins, left, run["id"]))
                later = steps[lost_at + 1:]
                if later:
                    cur = conn.execute(
                        "INSERT INTO pyramid120_run (start_date, start_bank, status, current_step, current_bank, rule_json) VALUES (?,?,?,?,?,?)",
                        (later[0]["date"], left, "active", 0, left, run["rule_json"]))
                    new_id = cur.lastrowid
                    frac = 0.5
                    try:
                        frac = float(json.loads(run["rule_json"] or "{}").get("stake_fraction") or 0.5)
                    except ValueError:
                        pass
                    stake = round(left * frac, 2)
                    for s in later:
                        conn.execute("DELETE FROM pyramid120_step WHERE run_id=? AND step_no=?", (s["run_id"], s["step_no"]))
                    for i, s in enumerate(later, 1):
                        conn.execute(
                            """INSERT INTO pyramid120_step (run_id, step_no, date, ticket_id, stake, odds, result, bank_before, bank_after, withdrawn)
                               VALUES (?,?,?,?,?,?,?,?,?,?)""",
                            (new_id, i, s["date"], s["ticket_id"], stake if s["result"] is None else s["stake"],
                             s["odds"], s["result"], left, s["bank_after"], s["withdrawn"] or 0))
                        moved += 1
        repo.set_state(conn, key, json.dumps({"at": repo.now_iso(), "moved": moved}))
    return moved > 0


def reset_corner2_series(conn: sqlite3.Connection, day: date) -> bool:
    """Închide seria de cotă 1,20 și șterge biletul pending, ca următorul pas să fie 1, pe cornere."""
    key = f"pyramid.reset.pyramid120.{CORNER2_RESET_ID}"
    ensure_track_tables(conn, "pyramid120")
    if repo.get_state(conn, key):
        return False
    with conn:
        conn.execute("UPDATE pyramid120_run SET status='reset' WHERE status='active'")
        conn.execute("UPDATE ticket SET status='replaced' WHERE kind='pyramid' AND variant='p120' AND status='pending'")
        conn.execute("DELETE FROM ingest_state WHERE key=?", (f"{KEY_120}{day.isoformat()}",))
        repo.set_state(conn, key, json.dumps({"at": repo.now_iso(), "reason": "serie nouă, cotă 2 pe cornere"}))
    return True


def replace_offday_corner_ticket(conn: sqlite3.Connection) -> bool:
    """O dată: biletul pending de cotă 2 care are meciuri din altă zi decât ziua biletului se înlocuiește.

    Seria și banca rămân. Pasul neînceput se șterge, ca următorul bilet să fie tot pasul 1.
    """
    key = f"pyramid.sameday.pyramid120.{CORNER2_SAMEDAY_ID}"
    ensure_track_tables(conn, "pyramid120")
    if repo.get_state(conn, key):
        return False
    rows = conn.execute(
        "SELECT id, day FROM ticket WHERE kind='pyramid' AND variant='p120' AND status='pending'").fetchall()
    changed = []
    with conn:
        for t in rows:
            kicks = conn.execute(
                """SELECT m.kickoff_utc FROM ticket_leg tl JOIN match m ON m.id=tl.match_id
                   WHERE tl.ticket_id=?""", (t["id"],)).fetchall()
            ticket_day = t["day"]
            off = not kicks or any(ro_date_of(k["kickoff_utc"]) is None or ro_date_of(k["kickoff_utc"]).isoformat() != ticket_day for k in kicks)
            if not off:
                continue
            conn.execute("UPDATE ticket SET status='replaced' WHERE id=?", (t["id"],))
            conn.execute("DELETE FROM pyramid120_step WHERE ticket_id=? AND result IS NULL", (t["id"],))
            if ticket_day:
                conn.execute("DELETE FROM ingest_state WHERE key=?", (f"{KEY_120}{ticket_day}",))
                changed.append(ticket_day)
        repo.set_state(conn, key, json.dumps({"at": repo.now_iso(), "replaced_days": changed}))
    return bool(changed)


# ───────────────────────── Piramida 1.40 (paralelă, stare separată) ─────────────────────────
# Metoda lui Alin (a ajuns manual la pasul 17): 1–4 dintre cele mai sigure selecții, din meciuri diferite, până la cota ~1.40.
# Prioritate = șansa maximă de a trece pasul (nu EV-ul), corectată cu cât de des a intrat de fapt fiecare piață.
# Reinvestire totală, reluare de la banca de start după o pierdere; retragerea e doar propusă.
# Backtest football-data (2020–2026), cota pe selecție ≤ 1.40: UN SINGUR MECI (1.35–1.40, ≥ 65%) e cel mai bun —
# 72% pași câștigați, serie medie 2.6, record 17 — față de 1–2 selecții (71%) și 2 selecții (67%). Când nu există un
# meci potrivit, rezervă: 2 selecții. Scopul: cât mai mulți pași verzi la rând (recordul lui Alin: 17).
RULES_140: Dict[str, Any] = {
    "target_odds": 1.40, "band": [1.35, 1.45], "max_legs": 1, "fallback_legs": 2, "min_leg_p": 0.65, "min_p": 0.62,
    "min_ev": -0.15, "leg_odds": [1.04, 1.40], "drift_max": 0.05, "start_bank": 100.0, "profit_withdraw_pct": 0.0,
    "withdraw_steps": [], "withdraw_pct": 0.0, "max_steps": 20, "suggest_at": 4,  # backtest: „ia tot după 4” = cel mai bun
    "target_multiple": 10**9, "target_withdraw_pct": 0.0,
    "pause_after_losses": 0, "variant": "p140", "alt_variant": "p140_alt",
}
KEY_140 = "pyramid140.day."

# ~1.20: UN SINGUR MECI la cota 1.16–1.25 (≥ 75%); rezervă 2 selecții. Întâi căutăm un meci la care cota a SCĂZUT cu
# ≥ 2% de la deschidere (piața confirmă); dacă nu există, regula de bază. Backtest 2020–2026: 83.5% pași câștigați (bază
# 81%), serie medie 5.0 (bază 4.2), record 47; stabil pe ambele jumătăți (2020–23: 83.2% vs 80.7%, 2023–26: 84.1% vs 81.3%).
# La 1.40 și 1.60 același filtru nu se ține pe ambele jumătăți, deci nu îl folosim acolo.
RULES_120: Dict[str, Any] = {
    **RULES_140, "target_odds": 1.20, "band": [1.16, 1.25], "max_legs": 1, "fallback_legs": 2, "min_leg_p": 0.75, "min_p": 0.72,
    "min_ev": -0.08, "pause_after_losses": 2, "prefer_drift": -0.02,
    "leg_odds": [1.04, 1.25], "max_steps": 31, "suggest_at": 10, "variant": "p120", "alt_variant": "p120_alt",
}
# Cotă ~2 din combinația măsurată (peste 0,5 goluri și peste 7,5 cornere).
# Două selecții, fiecare cu preț 1,40–1,70: acolo stă plusul pe selecție.
# Trei cote din banda asta trec de 2,20, deci nu facem triple. Un meci singur doar dacă are deja cota.
# Șansa modelului e sub cea reală (~75%), deci nu tăiem biletul pe EV-ul modelului.
# Miza e jumătate din bancă: o pierdere nu șterge seria. RULES_120 rămâne pentru testele vechi.
# Cercetarea din 19.11.2026 (arhiva football-data 2020–2026, împărțită în timp: antrenare până la 30.06.2024, test după;
# plus cotele de închidere Superbet 13–19.11, cluburi, meciuri de zi):
# - Orice bilet de 1,85–2,20 intră cam o dată din două (pas câștigat 50–53%), oricum ar fi făcut. Seria medie e ~1 pas
#   câștigat până la prima pierdere; 5 la rând ~3% din serii, 10 la rând ~0,1%. Nicio regulă nu face seriile lungi „sigure”.
# - Un singur meci la ~1,90 plătește marja mare (Superbet −11% la 1,85–2,05); 2 selecții de 1,30–1,55 au ieșit cel mai bine
#   (test: 50% pași câștigați, cotă 1,95); a ridica minimul la 1,35/1,38 a scăzut șansa pasului (47% / 42%). 3 selecții doar rezervă.
# - Pauza după pierderi nu ajută: după 2 pierderi la rând pasul următor a intrat la fel de des (50–64%). Nu o folosim.
# - Miza: jumătate din bancă, fără retrageri, pierde aproape toată banca într-un an (−91% în test). Cu retragerea a 50% din
#   bancă la pașii 2, 4 și 6 seria merge mai departe, iar pierderea scade mult (arhivă: antrenare −5%, test +7% din banii puși;
#   Monte Carlo cu 50% pe pas: în medie −119 pe an la o bancă de 100, față de −875 fără retrageri). Marja casei rămâne.
RULES_CORNER2: Dict[str, Any] = {
    **RULES_140, "target_odds": 2.0, "band": [1.85, 2.20], "max_legs": 2, "fallback_legs": None,
    "min_leg_p": 0.55, "min_p": 0.44, "min_ev": -1.0, "leg_odds": [1.40, 1.70],
    "prefer_drift": None, "stake_fraction": 0.5, "max_steps": 20, "suggest_at": 6,
    "withdraw_steps": [2, 4, 6], "withdraw_pct": 0.5, "pause_after_losses": 0,
    "calib_n": 12, "seg_min_n": 80, "seg_drop_roi": -0.06,
    "skip_pool": True, "variant": "p120", "alt_variant": "p120_alt",
}
KEY_120 = "pyramid120.day."

# 11.12.2026 (cerut): pista „cotă 2” trece pe ~1,45 pe pas. La cota ~1,90 un pas iese cam o dată din două, deci 3 pași la rând
# ies în ~12% din serii; pe cota 2 seria a ajuns de 15 ori la cel mult 2 pași (11 din 26 pași câștigați). La ~1,45 cu selecțiile
# sigure (piramida SuperAvantaj, ~1,39: 11 din 14) seriile merg mai departe: la 70% pe pas, 3 la rând ~34%, 5 la rând ~17%.
# 1 selecție de 1,38–1,55 sau 2 de 1,15–1,25 (produs 1,32–1,56), din ligi diferite; cea mai mare șansă.
# Retragerea: jumătate din bancă la pașii 3, 6 și 9 (ca la SuperAvantaj). Calibrarea se judecă doar pe biletele noi.
RULES_145: Dict[str, Any] = {
    **RULES_CORNER2, "target_odds": 1.45, "band": [1.38, 1.56], "max_legs": 2, "min_leg_p": 0.6, "min_p": 0.58,
    "leg_odds": [1.15, 1.55], "rec_legs": [[1, [1.38, 1.55]], [2, [1.15, 1.25]]],
    "withdraw_steps": [3, 6, 9], "withdraw_pct": 0.5, "suggest_at": 6, "calib_since": "2026-12-11",
    "label": "Piramida 1,45",
}

# Value 2.00: pornește cu piețele principale din ligi non-top (regula testată), apoi
# extinde controlat la toate ligile dacă oferta zilei nu permite un bilet eligibil.
# Folosește numai predicțiile standard cu cote reale; piețele experimentale rămân paper.
RULES_VALUE_200: Dict[str, Any] = {
    **RULES, "target_odds": 2.0, "band": [1.85, 2.20], "max_legs": 4,
    "min_p": 0.45, "min_ev": -0.03, "leg_min": 1.40, "leg_max": None, "max_steps": 10,
    "leg_penalty": 0.045,
    "profit_withdraw_pct": 0.50, "pause_after_losses": 2,
    "variant": "p200v", "alt_variant": "p200v_alt",
}
KEY_VALUE_200 = "pyramidvalue200.day."
_TOP_LEAGUE_NAMES = {"E0", "D1", "I1", "SP1", "F1", "N1", "P1", "B1", "T1", "SC0", "G1",
                     "PREMIER LEAGUE", "LA LIGA", "BUNDESLIGA", "SERIE A", "LIGUE 1"}
VALUE_200_MARKETS = {"1x2", "over_under", "btts", "double_chance", "draw_no_bet"}


def pick_pyramid_value_200(pool: List[Cand], rules=RULES_VALUE_200) -> Dict[str, Any]:
    def is_non_top(c: Cand) -> bool:
        league = str(c.league or "").strip().upper()
        return league not in _TOP_LEAGUE_NAMES and not any(x in league for x in ("PREMIER LEAGUE", "BUNDESLIGA", "SERIE A", "LA LIGA", "LIGUE 1"))

    # NG și Sub 2.5 / Sub 1.5 au ieșit sub cotă în ambele jumătăți ale arhivei BSD 2025–2026 (NG −29% / −11%,
    # Sub 2.5 −18% / −8%, cote 1.25–2.40): nu intră în Value 2.00.
    supported = [c for c in pool if c.market in VALUE_200_MARKETS and c.playable
                 and not (c.market == "btts" and c.selection == "NO")
                 and not (c.market == "over_under" and c.selection == "UNDER" and (c.line or 0) <= 2.5)]
    preferred = [c for c in supported if is_non_top(c)]
    result = pick_pyramid(preferred, rules)
    if result["status"] == "pick":
        result["reason"] = "Ligi non-top · " + result["reason"]
        return result
    # Fallback-ul lărgește universul de ligi, nu relaxează pragurile de cote,
    # probabilitate sau EV. Nu include experimente/cornere fără model și cotă validată.
    if len(preferred) != len(supported):
        fallback = pick_pyramid(supported, rules)
        if fallback["status"] == "pick":
            fallback["reason"] = "Rezervă · toate ligile · " + fallback["reason"]
            return fallback
        result["reason"] = (f"Pauză: nici regulile preferate, nici rezerva multi-ligă nu au trecut filtrele "
                            f"(piețe standard {len(supported)}, ligi non-top {len(preferred)}; "
                            f"țintă 1.85–2.20, max. {rules['max_legs']} selecții, min. 1.40/leg). "
                            "Nu relaxăm pragurile pentru a forța un bilet.")
        return result
    result["reason"] = (f"Pauză: {len(preferred)} selecții standard eligibile înainte de formarea biletului; "
                        f"nu s-a atins intervalul 1.85–2.20 și pragul de probabilitate/EV. Nu forțăm un bilet.")
    return result


def _value_200_picker(now: Optional[datetime]):
    """Fără meciuri de noapte (00:00–08:00, ora României): un bilet făcut la miezul nopții se juca altfel pe un meci de la
    04:00 și, pierdut, lăsa toată ziua fără piramidă."""
    from zoneinfo import ZoneInfo

    ro = ZoneInfo("Europe/Bucharest")

    def pick(pool, rules):
        day_pool = [c for c in pool if datetime.fromisoformat(c.kickoff_utc.replace("Z", "+00:00")).astimezone(ro).hour >= 8]
        return pick_pyramid_value_200(day_pool, rules)
    return pick


def build_pyramid_value_200_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None,
                                replace: bool = False) -> Dict[str, Any]:
    out = _build_track_day(conn, day, now, replace, "pyramidvalue200", KEY_VALUE_200,
                           RULES_VALUE_200, _value_200_picker(now), "value-2.00")
    if out.get("skipped_existing") and not replace:
        # biletul zilei a pierdut devreme: o singură dată pe zi, seria repornește de la treapta 1 cu un bilet nou
        retry = f"pyramidvalue200.retry.{day.isoformat()}"
        prev = json.loads(repo.get_state(conn, f"{KEY_VALUE_200}{day.isoformat()}") or "{}")
        tid = prev.get("main")
        st = conn.execute("SELECT status FROM ticket WHERE id=?", (tid,)).fetchone() if tid else None
        if st and st[0] == "lost" and not repo.get_state(conn, retry):
            repo.set_state(conn, retry, repo.now_iso())
            out = _build_track_day(conn, day, now, True, "pyramidvalue200", KEY_VALUE_200,
                                   RULES_VALUE_200, _value_200_picker(now), "value-2.00")
            out["retry_after_loss"] = True
    return out


# ~1.60: 2 selecții de cel mult 1.40 (≥ 70%). Backtest: 60% pași câștigați, record 13 (3 selecții: 59%, 2–3: 60.5%).
RULES_160: Dict[str, Any] = {
    **RULES_140, "target_odds": 1.60, "band": [1.52, 1.70], "max_legs": 2, "fallback_legs": None, "min_leg_p": 0.70, "min_p": 0.50,
    "leg_odds": [1.05, 1.40], "max_steps": 15, "suggest_at": 4, "variant": "p160", "alt_variant": "p160_alt",
}
KEY_160 = "pyramid160.day."
# 1.40–1.70, un pas care crește banca ~40–70% (nu +18% ca la 1.20). Nu jucăm pasul dacă e pe minus:
# întâi cota mărită Superbet din bandă (singura felie cu ROI măsurat pozitiv), apoi o selecție din piețele
# care au ieșit pe plus la Superbet (Peste 1.5/2.5, 1X, 12, gazde, egal=retur oaspeți) doar cu EV ≥ 0.
PLUS_MARKETS = {("over_under", 1.5, "OVER"), ("over_under", 2.5, "OVER"), ("double_chance", 0.0, "1X"),
                ("double_chance", 0.0, "12"), ("1x2", 0.0, "HOME"), ("draw_no_bet", 0.0, "AWAY")}
RULES_155: Dict[str, Any] = {
    **RULES_140, "target_odds": 1.55, "band": [1.40, 1.70], "max_legs": 1, "fallback_legs": 2,
    "min_leg_p": 0.55, "min_p": 0.52, "min_ev": 0.0, "leg_odds": [1.40, 1.70], "prefer_drift": None,
    # Pista a avut trei pierderi consecutive în jurnalul public. Oprim după două
    # pierderi și cerem confirmare de preț înainte de a relua seria.
    "pause_after_losses": 2, "max_steps": 12, "suggest_at": 4, "variant": "p155", "alt_variant": "p155_alt",
}
KEY_155 = "pyramid155.day."
REL_MIN_P, REL_PRIOR = 0.70, 200   # corecția pe piață: predicțiile decontate cu șansă ≥ 70%, micșorată (200 pseudo-selecții)


# ───────────── cotele mărite Superbet: singura sursă de EV pozitiv măsurată pe rezultate reale ─────────────
# 11–21.10.2026: cotele mărite obișnuite (nu Super Cota) 74 decontate, 51% intrate, ROI +34%; evaluate sigur, cu EV > 0
# și cota 1.40–3.20: 30 decontate, 70% intrate, ROI +75%, ofertă în 9 din 11 zile (modelul le dă ~50%, intră 70%).
# Super Cota: ROI −12% (nu le folosim). Prețul e subvenționat de Superbet (marketing). Eșantion mic: urmărit zilnic.
BOOST_MIN_P = 0.40


def boost_cands(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, super_cota: bool = False) -> List[Cand]:
    """Cotele mărite obișnuite ale zilei (ora României), evaluate sigur (piață/model), cu EV > 0 și nesuspecte.
    ``super_cota``: rezerva — Super Cota cu EV > 0 și șansă ≥ 50% (11–21.10: 14 decontate, 71% intrate, ROI +9.5%)."""
    from zoneinfo import ZoneInfo

    from betpredict.ingest.boosts import EV_SUSPECT

    now = now or datetime.now(timezone.utc)
    ro = ZoneInfo("Europe/Bucharest")
    lo = max(now, datetime(day.year, day.month, day.day, tzinfo=ro).astimezone(timezone.utc))
    hi = datetime(day.year, day.month, day.day, tzinfo=ro).astimezone(timezone.utc) + timedelta(days=1)
    try:
        rows = conn.execute(
            """SELECT b.match_id, b.name, b.price, b.p_fair, b.ev, m.kickoff_utc, m.home_name, m.away_name, m.league_id, l.name league
               FROM sb_boost b JOIN match m ON m.id=b.match_id LEFT JOIN league l ON l.id=m.league_id
               WHERE (b.kind = 'super_cota') = ? AND b.ev > 0 AND b.ev <= ? AND b.p_fair >= ? AND b.result IS NULL
                 AND (b.method LIKE 'piață%' OR b.method LIKE 'model%') AND m.kickoff_utc > ? AND m.kickoff_utc <= ?
                 AND b.last_seen >= ?""",
            (1 if super_cota else 0, EV_SUSPECT, max(BOOST_MIN_P, 0.50) if super_cota else BOOST_MIN_P,
             canon_utc((lo + timedelta(minutes=10)).isoformat()), canon_utc(hi.isoformat()),
             canon_utc((now - timedelta(hours=8)).isoformat()))).fetchall()
    except sqlite3.Error:
        return []
    return [Cand(None, r["match_id"], r["league_id"], r["league"], r["kickoff_utc"], r["home_name"], r["away_name"], "boost", 0.0,
                 (f"Super Cota {r['name'].replace('SC-', '')}" if super_cota else r["name"]), float(r["price"]), float(r["p_fair"]), float(r["ev"]), "A", 80, True, p_market=float(r["p_fair"]),
                 odds_source="superbet") for r in rows]


def reliability(conn: sqlite3.Connection) -> Dict[Tuple[str, float, str], float]:
    """Pe piață × linie × selecție: (intrate − șanse promise) / (n + 200) pe predicțiile decontate cu șansă ≥ 70%.
    Pozitiv = piața intră mai des decât spune Robotul (o preferăm în piramide), negativ = mai rar."""
    out: Dict[Tuple[str, float, str], float] = {}
    try:
        rows = conn.execute("""SELECT market, line, selection, COUNT(*), SUM(CASE WHEN result='won' THEN 1.0 ELSE 0 END) - SUM(p_calibrated)
                               FROM prediction WHERE result IN ('won','lost') AND p_calibrated >= ? GROUP BY market, line, selection""",
                            (REL_MIN_P,)).fetchall()
    except sqlite3.Error:
        return out
    for m, ln, sel, n, d in rows:
        out[(m, float(ln or 0), sel)] = (d or 0.0) / (n + REL_PRIOR)
    return out


def q_leg(c: Cand, rel: Optional[Dict[Tuple[str, float, str], float]]) -> float:
    """Șansa folosită la alegere: cea onestă + corecția pieței din rezultate."""
    return max(0.01, min(0.99, c.p_honest + (rel or {}).get((c.market, float(c.line or 0), c.selection), 0.0)))


def q_ticket(legs: List[Cand], rel: Optional[Dict[Tuple[str, float, str], float]] = None) -> float:
    """Estimează șansa comună cu incertitudinea învățată pe selecție, ligă și ora de start."""
    from betpredict.builder import optimizer

    probs = [q_leg(c, rel) for c in legs]
    return optimizer.ticket_eval(legs, n_sims=3000, seed=11, s=optimizer.strategy(), probs=probs)["p"]


def ensure_track_tables(conn: sqlite3.Connection, prefix: str) -> None:
    conn.executescript(
        f"""CREATE TABLE IF NOT EXISTS {prefix}_run (
             id INTEGER PRIMARY KEY AUTOINCREMENT, start_date TEXT NOT NULL, start_bank REAL NOT NULL,
             status TEXT NOT NULL DEFAULT 'active', current_step INTEGER NOT NULL DEFAULT 0, current_bank REAL NOT NULL,
             withdrawn_total REAL NOT NULL DEFAULT 0, rule_json TEXT);
           CREATE TABLE IF NOT EXISTS {prefix}_step (
             run_id INTEGER NOT NULL REFERENCES {prefix}_run(id) ON DELETE CASCADE, step_no INTEGER NOT NULL,
             date TEXT NOT NULL, ticket_id INTEGER REFERENCES ticket(id), stake REAL, odds REAL, result TEXT,
             bank_before REAL, bank_after REAL, withdrawn REAL DEFAULT 0, PRIMARY KEY (run_id, step_no));"""
    )


def ensure_140_tables(conn: sqlite3.Connection) -> None:
    ensure_track_tables(conn, "pyramid140")


def _leg_ok_140(c: Cand, r=RULES_140) -> bool:
    lo, hi = r["leg_odds"]
    if not (c.playable and lo <= c.odds <= hi and c.p_honest >= r["min_leg_p"]):
        return False
    if c.drift is not None and c.drift > r["drift_max"]:  # cota a crescut >5% de la deschidere
        return False
    return not getattr(c, "price_suspect", False)


def best_combos_140(pool: List[Cand], rules=RULES_140, top: int = 30, rel: Optional[Dict] = None) -> List[Tuple[List[Cand], float]]:
    """Combinațiile din banda de cotă, după șansa comună maximă. Din fiecare meci intră până la 3 selecții (nu doar cea
    mai sigură, care are de obicei cota cea mai mică), dar pe bilet un meci apare o singură dată."""
    lo, hi = rules["band"]
    # cota minimă pe selecție ca banda să se poată atinge cu cel mult max_legs selecții (altfel cele mai sigure 30 au
    # toate cota ~1.05–1.15 și la 1.60 nu iese nicio combinație)
    floor = lo ** (1 / rules["max_legs"]) * 0.97
    per_match: Dict[int, List[Cand]] = {}
    for c in pool:
        if _leg_ok_140(c, rules) and floor <= c.odds <= hi:
            per_match.setdefault(c.match_id, []).append(c)
    allc: List[Cand] = []
    for cs in per_match.values():
        cs.sort(key=lambda c: (q_leg(c, rel), c.odds_source == "superbet"), reverse=True)
        allc.extend(cs[:3])
    cands = sorted(allc, key=lambda c: q_leg(c, rel), reverse=True)[:top]
    out: List[Tuple[List[Cand], float]] = []
    for k in range(1, rules["max_legs"] + 1):
        for combo in itertools.combinations(cands, k):
            if len({c.match_id for c in combo}) < k or not one_league_each(combo):
                continue
            o = math.prod(c.odds for c in combo)
            if lo <= o <= hi:
                out.append((list(combo), q_ticket(list(combo), rel)))
    # prioritate: șansa comună Monte Carlo; la egalitate (0.1 pp) cote Superbet, apoi EV
    out.sort(key=lambda x: (round(x[1], 3), sum(c.odds_source == "superbet" for c in x[0]),
                            x[1] * math.prod(c.odds for c in x[0]) - 1), reverse=True)
    return out


def pick_pyramid_140(pool: List[Cand], rules=RULES_140, rel: Optional[Dict] = None) -> Dict[str, Any]:
    pd = rules.get("prefer_drift")
    if pd is not None:  # întâi meciurile la care piața a împins cota în jos; altfel regula de bază
        steam = [c for c in pool if c.drift is not None and c.drift <= pd]
        r = pick_pyramid_140(steam, {**rules, "prefer_drift": None}, rel) if steam else None
        if r and r["status"] == "pick":
            r["reason"] += f" · cota a scăzut cu cel puțin {abs(pd):.0%} de la deschidere (piața confirmă)"
            return r
        rules = {**rules, "prefer_drift": None}
    combos = [(l, p) for l, p in best_combos_140(pool, rules, rel=rel)
              if p >= rules["min_p"] and p * math.prod(c.odds for c in l) - 1 >= rules["min_ev"]]
    if not combos and rules.get("fallback_legs"):  # niciun meci singur potrivit azi: rezerva cu mai multe selecții
        rules = {**rules, "max_legs": rules["fallback_legs"]}
        combos = [(l, p) for l, p in best_combos_140(pool, rules, rel=rel)
                  if p >= rules["min_p"] and p * math.prod(c.odds for c in l) - 1 >= rules["min_ev"]]
    t = f"{rules['target_odds']:.2f}"
    if not combos:
        lo, hi = rules["band"]
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": f"Azi fără Piramida {t}: nicio combinație de 1–{rules['max_legs']} selecții cu șanse ≥{rules['min_leg_p']:.0%} "
                          f"fiecare în cota {lo:g}–{hi:g}."}
    main, p_main = combos[0]
    used = {c.match_id for c in main}
    alts = []
    for legs, p in combos[1:]:
        if used & {c.match_id for c in legs}:
            continue
        alts.append((legs, p))
        used |= {c.match_id for c in legs}
        if len(alts) == 2:
            break
    ev = p_main * math.prod(c.odds for c in main) - 1
    return {"status": "pick", "main": (main, p_main), "alternatives": alts,
            "reason": f"{len(main)} {'selecție sigură' if len(main) == 1 else 'selecții sigure'}, șansă {p_main:.0%} (corectată cu cât intră "
                      f"piața de fapt), EV {ev:+.1%}"}


def _open_previous_day(conn: sqlite3.Connection, variant: str, day: date) -> Optional[str]:
    """Ziua ultimului bilet de piramidă încă nedecontat. Miza de azi depinde de el."""
    row = conn.execute(
        """SELECT day FROM ticket
           WHERE kind='pyramid' AND variant=? AND status='pending' AND day < ?
           ORDER BY day DESC LIMIT 1""",
        (variant, day.isoformat())).fetchone()
    return row["day"] if row else None


def _build_track_day(conn: sqlite3.Connection, day: date, now: Optional[datetime], replace: bool, prefix: str, key_prefix: str,
                     rules: Dict[str, Any], picker, label: str) -> Dict[str, Any]:
    ensure_track_tables(conn, prefix)
    key = f"{key_prefix}{day.isoformat()}"
    waiting = _open_previous_day(conn, rules["variant"], day)
    if waiting:
        shown = f"{waiting[8:10]}.{waiting[5:7]}"
        reason = (f"Pauză azi: biletul din {shown} încă nu e decontat. "
                  "Nu punem miza până nu știm dacă banca a scăzut.")
        state = {"status": "pause", "reason": reason, "main": None, "alternatives": [], "rules": label}
        with conn:
            conn.execute("UPDATE ticket SET status='replaced' WHERE kind='pyramid' AND variant=? AND day=? AND status='pending'",
                         (rules["variant"], day.isoformat()))
            conn.execute(f"DELETE FROM {prefix}_step WHERE date=? AND result IS NULL", (day.isoformat(),))
            repo.set_state(conn, key, json.dumps(state, ensure_ascii=False))
        return state
    prev = repo.get_state(conn, key)
    if prev and not replace and json.loads(prev).get("status") == "pick":
        return {"skipped_existing": True}
    if rules.get("skip_pool"):
        res = picker([], rules)
    else:
        res = picker(load_pool(conn, day, now), rules)
    k = int(rules.get("pause_after_losses") or 0)
    if k and res["status"] == "pick":
        from datetime import timedelta

        last = conn.execute("SELECT status, day FROM ticket WHERE kind='pyramid' AND variant=? AND status IN ('won','lost') AND day < ? "
                            "ORDER BY day DESC LIMIT ?", (rules["variant"], day.isoformat(), k)).fetchall()
        if len(last) == k and all(r["status"] == "lost" for r in last) and last[0]["day"] >= (day - timedelta(days=1)).isoformat():
            # pauză automată o zi după k pierderi la rând (ziua următoare reia de la treapta 1)
            res = {"status": "pause", "reason": f"Pauză azi: {k} pierderi la rând. Reluăm mâine de la treapta 1."}
    created = repo.now_iso()
    state: Dict[str, Any] = {"status": res["status"], "reason": res["reason"], "main": None, "alternatives": [], "rules": label}
    with conn:
        if res["status"] in ("pause", "no_bet") and replace:
            # Un rebuild nu trebuie să lase în API un bilet vechi, încă pending,
            # după ce pista a fost oprită sau nu mai trece filtrul de risc.
            conn.execute("UPDATE ticket SET status='replaced' WHERE kind='pyramid' AND variant=? AND day=? AND status='pending'",
                         (rules["variant"], day.isoformat()))
        if res["status"] == "pick":
            legs, p = res["main"]
            state["main"] = _insert_ticket(conn, legs, p, rules["variant"], day, created, rules["target_odds"])
            # o singură variantă: cea mai bună (alternativele doar încurcau alegerea)
            run = conn.execute(f"SELECT * FROM {prefix}_run WHERE status='active' ORDER BY id DESC LIMIT 1").fetchone()
            if not run:
                bank = float(rules["start_bank"])
                if float(rules.get("stake_fraction") or 1) < 1:
                    prev = conn.execute(f"SELECT current_bank FROM {prefix}_run WHERE status='lost' ORDER BY id DESC LIMIT 1").fetchone()
                    if prev and prev["current_bank"] and float(prev["current_bank"]) >= 1:
                        bank = float(prev["current_bank"])
                conn.execute(f"INSERT INTO {prefix}_run (start_date, start_bank, status, current_step, current_bank, rule_json) VALUES (?,?,?,?,?,?)",
                             (day.isoformat(), bank, "active", 0, bank, json.dumps(rules)))
                run = conn.execute(f"SELECT * FROM {prefix}_run WHERE status='active' ORDER BY id DESC LIMIT 1").fetchone()
            step_no = conn.execute(f"SELECT COALESCE(MAX(step_no), 0) FROM {prefix}_step WHERE run_id=?", (run["id"],)).fetchone()[0] + 1
            frac = float(rules.get("stake_fraction") or 1.0)
            stake = round(float(run["current_bank"]) * frac, 2)
            conn.execute(f"INSERT OR IGNORE INTO {prefix}_step (run_id, step_no, date, ticket_id, stake, odds, bank_before) VALUES (?,?,?,?,?,?,?)",
                         (run["id"], step_no, day.isoformat(), state["main"], stake,
                          round(math.prod(c.odds for c in legs), 2), run["current_bank"]))
        repo.set_state(conn, key, json.dumps(state, ensure_ascii=False))
    return state


def _safe_picker(conn: sqlite3.Connection, day: date, now: Optional[datetime]):
    """Întâi o combinație care conține o cotă mărită cu EV > 0 (dacă se potrivește în bandă), altfel regula piramidei."""
    rel = reliability(conn)
    boosts = boost_cands(conn, day, now)

    def pick(pool, r):
        if boosts:
            combos = [(l, p) for l, p in best_combos_140(pool + boosts, {**r, "max_legs": max(r["max_legs"], 1)}, rel=rel)
                      if any(c.market == "boost" for c in l) and p >= r["min_p"]]
            if combos:
                legs, p = combos[0]
                return {"status": "pick", "main": (legs, p), "alternatives": [],
                        "reason": f"Cotă mărită Superbet cu EV pozitiv în banda piramidei: șansă {p:.0%}, EV {p * math.prod(c.odds for c in legs) - 1:+.1%}"}
        return pick_pyramid_140(pool, r, rel)
    return pick


def build_pyramid_140_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False) -> Dict[str, Any]:
    return _build_track_day(conn, day, now, replace, "pyramid140", KEY_140, RULES_140, _safe_picker(conn, day, now), "p140")


def pick_corners_2(conn: sqlite3.Connection, now: Optional[datetime], rules: Dict[str, Any], day: Optional[date] = None) -> Dict[str, Any]:
    """Cotă 1,85–2,20 din combinația măsurată, doar meciuri din ziua din România. Preferat: două meciuri, fiecare la 1,40–1,70."""
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    now = now.astimezone(timezone.utc)
    day = day or ro_today(now)
    _start, end = ro_day_bounds_utc(day)
    now_s = canon_utc(now.isoformat()) or ""
    try:
        rows = conn.execute(
            """SELECT b.match_id, b.label, b.p_joint, b.sb_price, b.legs_json,
                      m.kickoff_utc, m.home_name, m.away_name, m.league_id, l.name AS league
               FROM bb_suggestion b JOIN match m ON m.id=b.match_id
               LEFT JOIN league l ON l.id=m.league_id
               WHERE b.source='superbet' AND b.result IS NULL AND b.sb_price>=1.25 AND b.sb_price<=2.20
                 AND m.kickoff_utc>? AND m.kickoff_utc<?""",
            (now_s, end)).fetchall()
    except sqlite3.Error:
        rows = []
    # și combinația gata făcută din oferta Superbet (sugestiile Bet Builder o au doar la câteva meciuri)
    from betpredict.builder.corner_tickets import offer_combo_rows

    seen = {r["match_id"] for r in rows}
    rows = list(rows) + [r for r in offer_combo_rows(conn, now_s, end) if r["match_id"] not in seen]
    # un meci deja jucat pe piramidă (pas câștigat sau pierdut) nu se mai ia: o serie nouă nu repetă meciurile pierdute
    try:
        played = {x[0] for x in conn.execute(
            """SELECT tl.match_id FROM ticket_leg tl JOIN ticket t ON t.id=tl.ticket_id
               WHERE t.kind='pyramid' AND t.variant=? AND t.status IN ('won','lost')""", (rules.get("variant") or "p120",))}
    except sqlite3.Error:
        played = set()
    rows = [r for r in rows if r["match_id"] not in played]
    best_row: Dict[int, Any] = {}
    for r in rows:
        ko = parse_utc(r["kickoff_utc"] or "")
        if ko is None or ko <= now or ro_date_of(r["kickoff_utc"]) != day:
            continue
        label = (r["label"] or "").lower().replace(",", ".")
        if "7.5 cornere" not in label or "gol" not in label or "0.5" not in label:
            continue
        if any(x in label for x in ("4.5 cornere", "5.5 cornere", "6.5 cornere", "8.5 cornere", "9.5 cornere")):
            continue
        if not r["p_joint"] or float(r["p_joint"]) < float(rules.get("min_leg_p") or 0):
            continue
        try:
            sb = json.loads(r["legs_json"] or "{}").get("superbet") or {}
        except ValueError:
            continue
        if not sb.get("market") or not sb.get("outcome"):
            continue
        prev = best_row.get(r["match_id"])
        if prev is None or float(r["p_joint"]) > float(prev["p_joint"]):
            best_row[r["match_id"]] = r
    cands: List[Cand] = []
    for r in best_row.values():
        sb = json.loads(r["legs_json"]).get("superbet") or {}
        cands.append(Cand(
            None, r["match_id"], r["league_id"], r["league"], r["kickoff_utc"], r["home_name"], r["away_name"],
            "bb", 0.0, f"{sb['market']}|{sb['outcome']}", float(r["sb_price"]), float(r["p_joint"]),
            float(r["p_joint"]) * float(r["sb_price"]) - 1, "A", 70, True,
            p_market=min(0.97, 1 / float(r["sb_price"])), odds_source="superbet",
        ))
    lo, hi = rules["band"]
    leg_lo, leg_hi = rules["leg_odds"]
    priced = sorted([c for c in cands if leg_lo <= c.odds <= leg_hi], key=lambda c: c.p, reverse=True)[:20]
    singles = [c for c in cands if lo <= c.odds <= hi]
    best = None
    for c in singles:
        score = (c.p, -1, -abs(c.odds - 2.0))
        if best is None or score > best[0]:
            best = (score, [c], c.p, c.odds)
    for combo in itertools.combinations(priced, 2):
        if not one_league_each(combo):
            continue
        odds = math.prod(c.odds for c in combo)
        if not (lo <= odds <= hi):
            continue
        p = math.prod(c.p for c in combo)
        if p < rules["min_p"]:
            continue
        # șansa biletului întâi; la egalitate, mai aproape de 2
        score = (p, -2, -abs(odds - 2.0))
        if best is None or score > best[0]:
            best = (score, list(combo), p, odds)
    if not best:
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": "Azi fără cotă 2: nu sunt meciuri de azi, încă neîncepute, cu peste 0,5 goluri și peste 7,5 cornere, care să iasă între 1,85 și 2,20. Meciurile de mâine nu intră."}
    _, legs, p, odds = best
    n = len(legs)
    word = "un meci" if n == 1 else f"{n} meciuri"
    return {"status": "pick", "main": (legs, p), "alternatives": [],
            "reason": f"Cotă {odds:.2f} din {word} de azi. Peste 0,5 goluri și peste 7,5 cornere, preț 1,40–1,70. Șansă model {p:.0%}. Miza e jumătate din bancă."}


REC2_LEG = (1.30, 1.55)   # cota 2 din predicțiile recomandate: 2 selecții de 1,30–1,55 (cel mai bun în test)
REC3_LEG = (1.22, 1.32)   # rezervă: 3 selecții mici (cu 1,30–1,55 trei selecții ar trece mereu de 2,20)
REC2_FROM_HOUR_RO = 10


def _ro_pct(x: float) -> str:
    return f"{x:.0%}".replace(".", ",")


def _ro_num(x: float) -> str:
    return f"{x:.2f}".replace(".", ",")


def weak_club_markets(conn: sqlite3.Connection, now: datetime, rules: Dict[str, Any]) -> set:
    """Selecțiile recomandate care, pe meciurile de cluburi sau pe cele de zi, au ieșit clar sub cotă în ultimele 30 de zile
    (cotele de închidere Superbet, ``rec_monitor``). Pe bilet sunt două selecții: marja se plătește de două ori, deci aici
    pragul se aplică pe segmentul relevant, nu doar pe total."""
    from betpredict.builder import super_tickets as S
    from betpredict.builder.rec_monitor import market_stats

    try:
        stats = market_stats(conn, S.REC, (1.40, 1.60), now)
    except sqlite3.Error:
        return set()
    out = set()
    for key, st in stats.items():
        spec = S.REC.get(key) if isinstance(key, tuple) else None
        if not spec:
            continue
        segs = st.get("segments") or {}
        for seg in ("club", "day"):
            s = segs.get(seg) or {}
            if (s.get("n") or 0) >= int(rules.get("seg_min_n") or 80) and s.get("roi") is not None \
                    and s["roi"] <= float(rules.get("seg_drop_roi") or -0.06):
                out.add((spec[0], spec[1]))
    return out


def calibration_pause(conn: sqlite3.Connection, rules: Dict[str, Any], day: date) -> Optional[str]:
    """Pauză doar când biletele de cotă 2 intră clar mai rar decât șansa estimată: pe ultimele ``calib_n`` bilete decontate,
    marginea de sus a intervalului Wilson 95% e sub șansa medie promisă. La 50% pe pas, alarma falsă e ~2%.
    (Pauza după pierderi la rând nu ajută: rezultatele pașilor sunt independente.)"""
    from betpredict.builder.rec_monitor import wilson

    n = int(rules.get("calib_n") or 0)
    if n <= 0:
        return None
    try:
        rows = conn.execute(
            """SELECT status, p_ticket FROM ticket WHERE kind='pyramid' AND variant=? AND status IN ('won','lost')
               AND day>=? AND day<? AND p_ticket IS NOT NULL ORDER BY day DESC, id DESC LIMIT ?""",
            (rules.get("variant") or "p120", rules.get("calib_since") or CORNER2_SINCE, day.isoformat(), n)).fetchall()
    except sqlite3.Error:
        return None
    if len(rows) < n:
        return None
    won = sum(1 for r in rows if r[0] == "won")
    p_mean = sum(float(r[1]) for r in rows) / n
    _lo, hi = wilson(won, n)
    if hi is not None and hi < p_mean:
        return (f"Pauză azi: din ultimele {n} bilete ale piramidei au intrat doar {won}, iar șansa estimată era ~{_ro_pct(p_mean)}. "
                "Diferența e prea mare ca să fie doar ghinion: verificăm piețele înainte de un nou pas. Banca rămâne pe loc.")
    return None


def pick_rec_2(conn: sqlite3.Connection, now: Optional[datetime], rules: Dict[str, Any], day: date,
               exclude: Optional[set] = None) -> Dict[str, Any]:
    """Cotă 1,85–2,20 din predicțiile recomandate (aceleași ca la biletele Robotului): meciuri de azi 10–24 ora României,
    fără internaționale/amicale, fără GG și cornere; întâi 2 selecții de 1,30–1,55, apoi rezerva 3 selecții de 1,22–1,32;
    din ligi diferite; cea mai mare șansă (la egalitate, cota mai aproape de 1,90)."""
    from betpredict.builder import super_tickets as S

    now = now or datetime.now(timezone.utc)
    now = now.astimezone(timezone.utc) if now.tzinfo else now.replace(tzinfo=timezone.utc)
    start, end = ro_day_bounds_utc(day)
    lo_ko = max(canon_utc((now + timedelta(minutes=15)).isoformat()) or "",
                canon_utc((parse_utc(start) + timedelta(hours=REC2_FROM_HOUR_RO)).isoformat()) or "")
    try:
        played = {x[0] for x in conn.execute(
            """SELECT tl.match_id FROM ticket_leg tl JOIN ticket t ON t.id=tl.ticket_id
               WHERE t.kind='pyramid' AND t.variant=? AND t.status IN ('won','lost')""", (rules.get("variant") or "p120",))}
    except sqlite3.Error:
        played = set()
    weak = weak_club_markets(conn, now, rules)
    spec = [(int(n), (float(r[0]), float(r[1]))) for n, r in (rules.get("rec_legs") or [[2, REC2_LEG], [3, REC3_LEG]])]
    by_n: Dict[int, Dict[Tuple[int, str, str], Cand]] = {n: {} for n, _ in spec}
    dropped = 0
    for c in S.load_recommended(conn, now):
        if not (lo_ko <= (c.kickoff_utc or "") < end) or c.match_id in played or c.match_id in (exclude or set()):
            continue
        # 11.12: aceleași excluderi ca la biletele Robotului (GG, oaspete favorit, Peste 1.5); pe piramidă oaspetele a avut un
        # singur pas (pierdut), deci decide măsurarea de pe biletele super (39 sel., promis 62% / intrat 46%)
        if S.is_intl(c) or c.market == "bb" or c.selection in S.SHORT_EXCLUDE or not S.robot_ok(c) or not S.leg_ok(c):
            continue
        if (c.market, c.selection) in weak:
            dropped += 1
            continue
        # toate selecțiile potrivite ale meciului (nu doar cea mai sigură, care are cota cea mai mică); pe bilet meciul apare o dată
        for n, (a, b) in spec:
            k = (c.match_id, c.market, c.selection)
            if a <= c.odds <= b and (k not in by_n[n] or c.p_honest > by_n[n][k].p_honest):
                by_n[n][k] = c
    lo, hi = rules["band"]
    pick = None
    # 09.12: întâi doar selecțiile „ieftine” (nivelul A al biletelor de ~10: favorit gazdă (oaspetele exclus din 11.12), orice selecție ≤ 1,35,
    # piețele găsite de Robot ≤ 1,45). Cotele de închidere Superbet, cluburi, meciuri de zi, pas câștigat 66% / 52% / 58%
    # (13–24.11, 25.11–2.12, 3.12+) față de 51% / 47% / 50% cu orice selecție recomandată. Abia apoi regula veche (rezervă).
    tier_a = {id(c) for c in S.tier_a([c for d in by_n.values() for c in d.values()])}
    target = float(rules.get("target_odds") or 1.90)
    if rules.get("rec_legs"):
        # ~1,45: toate formele deodată (1 sau 2 selecții), întâi doar nivelul A, apoi orice selecție recomandată
        plan = [(tuple(n for n, _ in spec), True), (tuple(n for n, _ in spec), False)]
    else:
        plan = [((2,), True), ((3,), True), ((2,), False), ((3,), False)]
    for ns, only_a in plan:
        for n in ns:
            cands = sorted((c for c in by_n[n].values() if not only_a or id(c) in tier_a), key=lambda c: c.p_honest,
                           reverse=True)[:400 if n <= 2 else 30]
            for combo in itertools.combinations(cands, n):
                odds = math.prod(c.odds for c in combo)
                if not lo <= odds <= hi or len({c.league_id for c in combo}) < n or len({c.match_id for c in combo}) < n:
                    continue
                raw = math.prod(min(0.97, c.p_honest) for c in combo)
                # alegem după șansa selecțiilor; afișăm cel mult prețul corect al biletului (marja e reală, plusul istoric nu e garantat)
                p = min(raw, 1.0 / odds)
                if p < float(rules.get("min_p") or 0):
                    continue
                key = (round(raw, 3), -abs(odds - target))
                if pick is None or key > pick[3]:
                    pick = (list(combo), p, odds, key)
        if pick:
            break
    if not pick and rules.get("rec_legs"):
        extra = f" {dropped} selecții au stat pe bară: piața lor a ieșit sub cotă pe meciurile de cluburi în ultimele 30 de zile." if dropped else ""
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": f"Azi pauză: din predicțiile recomandate pentru meciurile de cluburi de azi (10:00–24:00) nu iese nici o selecție "
                          f"sigură de {_ro_num(lo)}–{_ro_num(hi)}, nici 2 mici din ligi diferite. Nu forțăm biletul; seria nu se rupe.{extra}"}
    if pick and rules.get("rec_legs"):
        legs, p, odds, _key = pick
        names = ", ".join(sorted({S.SEL_LABEL.get(c.selection, c.selection.replace("SB:", "").replace("|", ": ")) for c in legs}))
        ws = rules.get("withdraw_steps") or []
        wtxt = ", ".join(str(x) for x in ws[:-1]) + f" și {ws[-1]}" if len(ws) > 1 else (str(ws[0]) if ws else "")
        return {"status": "pick", "main": (legs, p), "alternatives": [],
                "reason": f"Cotă {_ro_num(odds)} din {len(legs)} {'selecție' if len(legs) == 1 else 'meciuri din ligi diferite'} de azi, "
                          f"din predicțiile recomandate ({names}). Șansă estimată ~{_ro_pct(p)}. Miza e jumătate din bancă"
                          + (f"; la pașii {wtxt} retragi jumătate din bancă, iar seria continuă cu restul." if wtxt else ".")}
    if not pick:
        extra = f" {dropped} selecții au stat pe bară: piața lor a ieșit sub cotă pe meciurile de cluburi în ultimele 30 de zile." if dropped else ""
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": f"Azi pauză la cota 2: din predicțiile recomandate pentru meciurile de cluburi de azi (10:00–24:00) nu ies "
                          f"2 selecții de {_ro_num(REC2_LEG[0])}–{_ro_num(REC2_LEG[1])} (sau 3 de {_ro_num(REC3_LEG[0])}–{_ro_num(REC3_LEG[1])}) "
                          f"din ligi diferite, cu cota totală 1,85–2,20. Nu forțăm biletul; seria nu se rupe.{extra}"}
    legs, p, odds, _key = pick
    names = ", ".join(sorted({S.SEL_LABEL.get(c.selection, c.selection) for c in legs}))
    return {"status": "pick", "main": (legs, p), "alternatives": [],
            "reason": f"Cotă {_ro_num(odds)} din {len(legs)} meciuri de cluburi de azi, ligi diferite, din predicțiile recomandate ({names}). "
                      f"Șansă estimată ~{_ro_pct(p)}: cam o dată din două, nu e sigur. Miza e jumătate din bancă; la pașii 2, 4 și 6 "
                      "retragi jumătate din bancă, iar seria continuă cu restul."}


SWITCH145_ID = "switch145-2026-12-11"


def switch_to_145_once(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None) -> bool:
    """O dată (cerut 11.12, biletul de cotă 2 al zilei nu era pus): biletul pending de cotă ~2 care n-a început încă
    se înlocuiește cu unul pe regulile ~1,45. Seria și banca rămân; pasul neînceput se șterge, ca noul bilet să fie același pas."""
    key = f"pyramid.switch.pyramid120.{SWITCH145_ID}"
    ensure_track_tables(conn, "pyramid120")
    if repo.get_state(conn, key):
        return False
    now_s = canon_utc((now or datetime.now(timezone.utc)).isoformat()) or ""
    changed = []
    with conn:
        for t in conn.execute("SELECT id, total_odds FROM ticket WHERE kind='pyramid' AND variant='p120' AND status='pending'").fetchall():
            if float(t["total_odds"] or 0) < 1.7:
                continue  # deja pe regulile noi
            legs = conn.execute("SELECT m.kickoff_utc, tl.result FROM ticket_leg tl JOIN match m ON m.id=tl.match_id WHERE tl.ticket_id=?",
                                (t["id"],)).fetchall()
            if any(r["result"] for r in legs) or any((r["kickoff_utc"] or "") <= now_s for r in legs):
                continue  # a început: rămâne
            conn.execute("UPDATE ticket SET status='replaced' WHERE id=?", (t["id"],))
            conn.execute("DELETE FROM pyramid120_step WHERE ticket_id=? AND result IS NULL", (t["id"],))
            changed.append(t["id"])
        if changed:
            conn.execute("DELETE FROM ingest_state WHERE key=?", (f"{KEY_120}{day.isoformat()}",))
        repo.set_state(conn, key, json.dumps({"at": repo.now_iso(), "replaced": changed}))
    return bool(changed)


def build_pyramid_120_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False,
                          exclude: Optional[set] = None) -> Dict[str, Any]:
    """Cota 2 a zilei: doar predicțiile recomandate. Rezerva cu cornere (−3…−7% la Superbet) nu mai intră: mai bine pauză."""
    def picker(pool, rules):
        del pool
        why = calibration_pause(conn, rules, day)
        if why:
            return {"status": "pause", "main": None, "alternatives": [], "reason": why}
        return pick_rec_2(conn, now, rules, day, exclude)

    fresh = reset_corner2_series(conn, day)
    split_corner_lost_series(conn)
    replace_offday_corner_ticket(conn)
    switch_to_145_once(conn, day, now)
    return _build_track_day(conn, day, now, replace or fresh, "pyramid120", KEY_120, RULES_145, picker, "p120")


def pick_pyramid_155(pool: List[Cand], rules: Dict[str, Any] = RULES_155, rel: Optional[Dict] = None) -> Dict[str, Any]:
    """Pas 1.40–1.70 dintr-o selecție pe care meciul o susține. Rel e nefolosit."""
    del rel
    lo, hi = rules["band"]
    boosts = [c for c in pool if c.market == "boost" and lo <= c.odds <= hi and (c.ev or 0) >= 0 and not c.price_suspect]
    if boosts:
        c = max(boosts, key=lambda x: (x.p_honest, x.ev))
        return {"status": "pick", "main": ([c], c.p_honest), "alternatives": [],
                "reason": f"Cotă mărită Superbet {c.odds:.2f}, EV {c.ev:+.1%}."}
    backed = [c for c in pool if c.market != "boost" and c.extra.get("reasons") and lo <= c.odds <= hi
              and _leg_ok_140(c, rules) and (c.ev_honest if c.ev_honest is not None else c.ev) >= rules["min_ev"]]
    if backed:
        c = max(backed, key=lambda x: ((x.market, float(x.line or 0), x.selection) in PLUS_MARKETS, x.p_honest, -abs(x.odds - 1.55)))
        why = " · ".join(c.extra.get("reasons") or [])
        return {"status": "pick", "main": ([c], c.p_honest), "alternatives": [],
                "reason": f"Cotă {c.odds:.2f}. {why}"}
    return {"status": "no_bet", "main": None, "alternatives": [],
            "reason": "Azi fără piramidă 1.40–1.70: niciun meci din bandă nu e susținut de formă, clasament sau goluri așteptate."}


def build_pyramid_155_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False,
                          exclude: Optional[set] = None) -> Dict[str, Any]:
    boosts = [c for c in boost_cands(conn, day, now) if not exclude or c.match_id not in exclude]

    def picker(pool, rules):
        if exclude:
            pool = [c for c in pool if c.match_id not in exclude]
        from betpredict.builder.board import _with_case

        backed = _with_case(conn, [c for c in pool if c.market != "boost"])
        return pick_pyramid_155(backed + boosts, rules)

    return _build_track_day(conn, day, now, replace, "pyramid155", KEY_155, RULES_155, picker, "p155")


# Piramida „Cote mărite +EV”: un singur pariu pe zi, cota mărită obișnuită cu EV > 0 și cea mai mare șansă (≥ 40%),
# cota 1.25–3.20. Singura piramidă cu EV pozitiv pe pas în datele reale (vezi mai sus). Serii scurte, dar fiecare pas e pe plus.
RULES_BOOST: Dict[str, Any] = {
    **RULES_140, "target_odds": 2.0, "band": [1.25, 3.20], "max_legs": 1, "fallback_legs": None, "min_leg_p": BOOST_MIN_P,
    "min_p": BOOST_MIN_P, "min_ev": 0.0, "leg_odds": [1.25, 3.20], "max_steps": 10, "suggest_at": 3, "prefer_drift": None,
    "variant": "pboost", "alt_variant": "pboost_alt",
}
KEY_BOOST = "pyramidboost.day."


def pick_pyramid_boost(pool: List[Cand], rules=RULES_BOOST) -> Dict[str, Any]:
    cands = sorted([c for c in pool if c.market == "boost" and rules["leg_odds"][0] <= c.odds <= rules["leg_odds"][1]],
                   key=lambda c: (c.p, c.ev), reverse=True)
    if not cands:
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": "Azi fără Piramida Cote mărite: nicio cotă mărită obișnuită cu EV pozitiv (cota 1.25–3.20). Pauza nu rupe seria."}
    c = cands[0]
    return {"status": "pick", "main": ([c], c.p), "alternatives": [],
            "reason": f"Cota mărită {c.selection} @{c.odds:.2f}: șansă {c.p:.0%}, EV {c.ev:+.1%} (prețul Superbet peste șansa reală)"}


def build_pyramid_boost_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False) -> Dict[str, Any]:
    """Întâi cotele mărite obișnuite cu EV > 0; dacă azi nu există, rezerva: Super Cota cu EV > 0 și șansă ≥ 50%."""
    boosts = boost_cands(conn, day, now)

    def pick(_pool, r):
        res = pick_pyramid_boost(boosts, r)
        if res["status"] != "pick":
            res2 = pick_pyramid_boost(boost_cands(conn, day, now, super_cota=True), r)
            if res2["status"] == "pick":
                res2["reason"] += " · rezervă: azi nu e nicio cotă mărită obișnuită cu EV pozitiv"
                return res2
        return res
    return _build_track_day(conn, day, now, replace, "pyramidboost", KEY_BOOST, RULES_BOOST, pick, "pboost")


def build_pyramid_160_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False) -> Dict[str, Any]:
    return _build_track_day(conn, day, now, replace, "pyramid160", KEY_160, RULES_160, _safe_picker(conn, day, now), "p160")


def advance_pyramid_140(conn: sqlite3.Connection) -> Dict[str, int]:
    ensure_140_tables(conn)
    return advance_pyramid(conn, rules=RULES_140, run_t="pyramid140_run", step_t="pyramid140_step")


# ───────────────────────── Piramida 2.00 Ligi mici (paralelă, stare separată) ─────────────────────────
# Din grila de backtest: 2–3 favoriți 1X2 din League One / League Two / National League, cotă totală ~2.00, cote în creștere
# permise. Reinvestire totală până la 9 pași; de la 7 câștiguri la rând (cel mai bun în backtest) încasarea e propusă.
SMALL_LEAGUES = {"league one", "league two", "national league"}
RULES_MICI: Dict[str, Any] = {
    "target_odds": 2.0, "band": [1.85, 2.2], "min_legs": 2, "max_legs": 3, "min_leg_p": 0.50, "leg_odds": [1.15, 1.40],
    "start_bank": 100.0, "profit_withdraw_pct": 0.0, "withdraw_steps": [], "withdraw_pct": 0.0, "max_steps": 9, "suggest_at": 7,
    "target_multiple": 10**9, "target_withdraw_pct": 0.0, "pause_after_losses": 2, "variant": "pmici", "alt_variant": "pmici_alt",
    "leagues": sorted(SMALL_LEAGUES),
}
KEY_MICI = "pyramidmici.day."


def _leg_ok_mici(c: Cand, r=RULES_MICI) -> bool:
    lo, hi = r["leg_odds"]
    return (c.playable and (c.league or "").strip().lower() in SMALL_LEAGUES and c.market == "1x2"
            and c.selection in ("HOME", "AWAY") and lo <= c.odds <= hi and c.p_honest >= r["min_leg_p"]
            and not getattr(c, "price_suspect", False))


def pick_pyramid_mici(pool: List[Cand], rules=RULES_MICI) -> Dict[str, Any]:
    lo, hi = rules["band"]
    per_match: Dict[int, Cand] = {}
    for c in pool:
        if not _leg_ok_mici(c, rules):
            continue
        b = per_match.get(c.match_id)
        key = (c.odds_source == "superbet", c.p_honest)  # preferăm cota Superbet
        if b is None or key > (b.odds_source == "superbet", b.p_honest):
            per_match[c.match_id] = c
    cands = sorted(per_match.values(), key=lambda c: c.p_honest, reverse=True)[:20]
    combos: List[Tuple[List[Cand], float]] = []
    for k in range(rules["min_legs"], rules["max_legs"] + 1):
        for combo in itertools.combinations(cands, k):
            if not one_league_each(combo):
                continue
            if lo <= math.prod(c.odds for c in combo) <= hi:
                combos.append((list(combo), math.prod(c.p_honest for c in combo)))
    combos.sort(key=lambda x: (round(x[1], 3), sum(c.odds_source == "superbet" for c in x[0])), reverse=True)
    if not combos:
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": "Azi fără Piramida Ligi mici: nu sunt 2–3 favoriți din League One / League Two / National League pentru cota ~2.00."}
    main, p_main = combos[0]
    used = {c.match_id for c in main}
    alts = []
    for legs, p in combos[1:]:
        if used & {c.match_id for c in legs}:
            continue
        alts.append((legs, p)); used |= {c.match_id for c in legs}
        if len(alts) == 2:
            break
    ev = p_main * math.prod(c.odds for c in main) - 1
    return {"status": "pick", "main": (main, p_main), "alternatives": alts,
            "reason": f"{len(main)} favoriți din ligi mici, șansă realistă {p_main:.0%}, EV {ev:+.1%}"}


def build_pyramid_mici_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False) -> Dict[str, Any]:
    return _build_track_day(conn, day, now, replace, "pyramidmici", KEY_MICI, RULES_MICI, pick_pyramid_mici, "pmici")


def advance_pyramid_mici(conn: sqlite3.Connection) -> Dict[str, int]:
    ensure_track_tables(conn, "pyramidmici")
    return advance_pyramid(conn, rules=RULES_MICI, run_t="pyramidmici_run", step_t="pyramidmici_step")


# ------------------------------------------------------------------ Piramida SuperAvantaj (26.11)
# Un singur favorit pe pas (1X2, gazdă sau oaspete, cotă 1.30–1.60, media ~1.45), doar din meciurile cu SuperAvantaj Superbet:
# pariul câștigă și dacă echipa conduce ORICÂND cu 2 goluri (decontat din minutul golurilor, ingest/superavantaj.py).
# Arhivă (11.944 favoriți 1.20–1.70, 7 sezoane): ROI −1,2% → −0,4% doar din pauză/final (limită de jos). Miza: jumătate
# din bancă; la pașii 3, 6 și 9 se retrage jumătate din bancă, iar seria continuă cu restul.
RULES_SA: Dict[str, Any] = {
    **RULES_CORNER2, "target_odds": 1.45, "band": [1.30, 1.60], "max_legs": 1, "leg_odds": [1.30, 1.60],
    "min_leg_p": 0.55, "min_p": 0.55, "stake_fraction": 0.5, "max_steps": 20, "suggest_at": 6,
    "withdraw_steps": [3, 6, 9], "withdraw_pct": 0.5, "skip_pool": True, "variant": "psa", "alt_variant": "psa_alt",
}
KEY_SA = "pyramidsa.day."


def pick_sa(conn: sqlite3.Connection, now: Optional[datetime], rules: Dict[str, Any], day: date) -> Dict[str, Any]:
    """Favoritul zilei cu SuperAvantaj: meci de cluburi azi 10–24, cotă în bandă, cea mai mare șansă (la egalitate cota mai mare)."""
    from betpredict.builder import super_tickets as S

    now = now or datetime.now(timezone.utc)
    now = now.astimezone(timezone.utc) if now.tzinfo else now.replace(tzinfo=timezone.utc)
    start, end = ro_day_bounds_utc(day)
    lo_ko = max(canon_utc((now + timedelta(minutes=15)).isoformat()) or "",
                canon_utc((parse_utc(start) + timedelta(hours=REC2_FROM_HOUR_RO)).isoformat()) or "")
    lo, hi = rules["band"]
    cands = [c for c in S.load_recommended(conn, now)
             if c.market == "1x2" and c.selection in ("HOME", "AWAY") and (getattr(c, "extra", None) or {}).get("sa")
             and not S.is_intl(c) and lo <= c.odds <= hi and lo_ko <= (c.kickoff_utc or "") < end]
    if not cands:
        return {"status": "no_bet", "main": None, "alternatives": [],
                "reason": "Azi nu e niciun favorit 1,30–1,60 cu SuperAvantaj între 10 și 24. Pauză: nu forțăm pasul."}
    best = max(cands, key=lambda c: (min(0.99, c.p_honest) * (1 + S.lit_adj(c)), c.odds))
    p = S.shown_p(best.p_honest)
    team = best.home if best.selection == "HOME" else best.away
    return {"status": "pick", "main": ([best], p), "alternatives": [],
            "reason": f"{team} câștigă ({best.home} – {best.away}), cotă {_ro_num(best.odds)}, cu SuperAvantaj: pe Superbet pariul e "
                      f"câștigător și dacă {team} conduce oricând cu 2 goluri. Șansă ~{_ro_pct(p)} (fără SuperAvantaj). Miza e jumătate "
                      "din bancă; la pașii 3, 6 și 9 retragi jumătate din bancă."}


def build_pyramid_sa_day(conn: sqlite3.Connection, day: date, now: Optional[datetime] = None, replace: bool = False) -> Dict[str, Any]:
    def picker(pool, rules):
        del pool
        return pick_sa(conn, now, rules, day)

    return _build_track_day(conn, day, now, replace, "pyramidsa", KEY_SA, RULES_SA, picker, "psa")
