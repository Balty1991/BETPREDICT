"""Orchestrare v3: ``python -m betpredict run {daily|refresh|learn|offline}``.

  daily   (03:07 UTC / 06:07 RO)  istoric/legacy (o dată), events ±zile, predicții BSD, cote, context,
                       Robot, bilete + piramidă pentru azi, decontare, publicare
  refresh (orar)       events (rezultate), cote delta, context (cache), Robot pe meciurile
                       nejucate, decontare, publicare — fără a regenera biletele
  learn   (luni)       autoînvățare + walk-forward, apoi publicare
  offline              fără API: doar Robot + bilete + publicare din DB (teste/local)
"""

from __future__ import annotations

from betpredict.softwarn import soft as _soft

import json
import sqlite3
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from betpredict.ingest.bsd_client import BSDClient
from betpredict.ingest.errors import BSDError, BudgetExceeded, QuotaExhausted
from betpredict.ingest.quota import PRIORITY_LOW
from betpredict.pipeline.daily import StopRun, ingest_events, ingest_odds_feed, ingest_predictions
from betpredict.publish.day import write_day
from betpredict.publish.journal import publish_journal
from betpredict.publish.robot import publish_robot
from betpredict.publish.outputs import publish_meta, publish_pyramid, publish_stats, publish_tickets
from betpredict.store import repo
from betpredict.timeutil import ro_today

ROOT_DATA = Path(__file__).resolve().parents[2] / "data"


def _step(report: Dict[str, Any], name: str, fn, *a, **k):
    try:
        res = fn(*a, **k)
        report["steps"][name] = res
        return res
    except (BudgetExceeded, QuotaExhausted) as exc:
        report["warnings"].append({"step": name, "error": type(exc).__name__, "detail": str(exc)})
        report["stopped_early"] = True
        raise StopRun(str(exc)) from None
    except BSDError as exc:
        report["warnings"].append({"step": name, "error": type(exc).__name__, "detail": str(exc), "status": exc.status})
        return None


def bootstrap(conn: sqlite3.Connection, data_dir: Path = ROOT_DATA) -> Dict[str, Any]:
    """O singură dată: istoricul din data/warehouse + jurnalul vechi."""
    from betpredict.ingest.history import import_warehouse
    from betpredict.store.legacy_import import import_legacy

    out: Dict[str, Any] = {}
    if (data_dir / "warehouse").is_dir():
        out["warehouse"] = import_warehouse(conn, data_dir / "warehouse")
    if not repo.get_state(conn, "legacy.imported"):
        out["legacy"] = import_legacy(conn, data_dir)
        with conn:
            repo.set_state(conn, "legacy.imported", repo.now_iso())
    return out


def backfill_current_season(conn: sqlite3.Connection, client: BSDClient, today: date, chunk_days: int = 60) -> Dict[str, Any]:
    """Completează rezultatele de după depozitul vechi (care se oprește în aug. 2026), pe bucăți."""
    last = repo.get_state(conn, "backfill.finished_until")
    if not last:
        # Ultimul meci terminat ÎNAINTE de fereastra ingerată zilnic (azi − 5 zile). Vechea condiție
        # (MAX peste tot, inclusiv meciurile de ieri) declara istoricul „la zi” și lăsa o gaură
        # (mijloc aug. → oct. 2026) în forma echipelor folosită de Robot.
        row = conn.execute("SELECT MAX(kickoff_utc) FROM match WHERE status='finished' AND kickoff_utc < ?",
                           ((today - timedelta(days=5)).isoformat(),)).fetchone()
        last = (row[0] or (today - timedelta(days=60)).isoformat())[:10]
    start = date.fromisoformat(last)
    if start >= today - timedelta(days=1):
        return {"up_to_date": last}
    end = min(today - timedelta(days=1), start + timedelta(days=chunk_days))
    n = 0
    now = repo.now_iso()
    from betpredict.ingest.normalize import event_league, event_to_match

    with conn:
        for ev in client.paginate("events/", {"date_from": start.isoformat(), "date_to": end.isoformat(), "status": "finished"},
                                  priority=PRIORITY_LOW, max_pages=150):
            m = event_to_match(ev, now)
            if m["id"] is None or not m["kickoff_utc"]:
                continue
            lg = event_league(ev)
            if lg:
                repo.upsert_league(conn, lg)
            repo.upsert_match(conn, m)
            n += 1
        repo.set_state(conn, "backfill.finished_until", end.isoformat())
    return {"from": start.isoformat(), "to": end.isoformat(), "events": n}


SUPERBET_AHEAD = {"daily": 6, "refresh": 6}
BOOST_ODDS_H, BOOST_ODDS_MAX = 5, 80  # rulările de peste zi: grila de cote pentru meciurile din următoarele 5 ore, cel mult 80
SUPERBET_CAP = {"daily": 150, "refresh": 100, "closing": 40, "boost": 40}  # refresh: și meciurile biletelor active fără id-uri Superbet


def superbet_step(conn: sqlite3.Connection, now: Optional[datetime], days_ahead: int = 2, max_requests: int = 60,
                  closing_only: bool = False) -> Dict[str, Any]:
    """Cote jucabile Superbet; orice eroare de rețea e raportată, nu oprește rularea."""
    try:
        from betpredict.ingest.superbet import ingest_superbet

        return ingest_superbet(conn, now=now, days_ahead=days_ahead, max_requests=max_requests, closing_only=closing_only)
    except Exception as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}


def late_value_step(conn: sqlite3.Connection, now: Optional[datetime], report: Dict[str, Any]) -> Dict[str, Any]:
    """„Valoare în ultimele 3 ore”: alertele noi (prima apariție), închiderea Pinnacle/CLV și decontarea lor."""
    try:
        from betpredict.publish.late_value import track as lv_track

        res = lv_track(conn, now)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "late_value", "error": f"{type(exc).__name__}: {exc}"})
        return {}
    report["steps"]["late_value"] = res
    return res


def publish_all(conn: sqlite3.Connection, out_root: Path, today: date, days_back: int, days_ahead: int,
                report: Dict[str, Any], step: str) -> None:
    days = [today + timedelta(days=o) for o in range(-days_back, days_ahead + 1)]
    try:  # cea mai bună predicție a fiecărui meci, din toate piețele; înaintea zilelor, care o afișează
        from betpredict.publish import best_pick

        report.setdefault("steps", {})["best_pick"] = best_pick.update(conn)
        best_pick.publish(conn, out_root)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "best_pick", "error": f"{type(exc).__name__}: {exc}"})
    try:  # modelul de cornere, pe probă: doar notat, nu intră pe bilete
        from betpredict.publish import corner_trial

        report["steps"]["corner_trial"] = corner_trial.update(conn)
        corner_trial.publish(conn, out_root)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "corner_trial", "error": f"{type(exc).__name__}: {exc}"})
    for d in days:
        write_day(conn, d, out_root)
    try:
        from betpredict.publish.day import write_recent_scores

        write_recent_scores(conn, out_root, today)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "scores", "error": f"{type(exc).__name__}: {exc}"})
    try:
        from betpredict.builder.corner_tickets import build as build_corners

        # rubrica Cornere (pornită din nou 21.11): 5 bilete în joc, până la 7, praguri 100–10.000
        report.setdefault("steps", {})["corners"] = build_corners(conn, today)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "corner_tickets", "error": f"{type(exc).__name__}: {exc}"})
    publish_tickets(conn, out_root, days, today)
    publish_pyramid(conn, out_root, today)
    publish_stats(conn, out_root)
    try:  # „Top azi”: biletele zilei clasate după șansa corectată pe tip (doar afișare)
        from betpredict.publish.top_today import publish as _top

        report.setdefault("steps", {})["top_today"] = _top(conn, out_root, today)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "top_today", "error": f"{type(exc).__name__}: {exc}"})
    try:  # logare prospectivă Turcia (doar măsurare, fără impact pe bilete)
        from betpredict.publish.outputs import publish_turcia_watch

        report.setdefault("steps", {})["turcia_watch"] = publish_turcia_watch(conn, out_root)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "turcia_watch", "error": f"{type(exc).__name__}: {exc}"})
    try:
        from betpredict.ingest.boosts import today_doc
        from betpredict.publish.day import write_json as _wj

        _wj(out_root / "api" / "boosts" / "today.json", today_doc(conn))
        from betpredict.ingest.boosts import history_doc

        _wj(out_root / "api" / "boosts" / "history.json", history_doc(conn))
        from betpredict.experimental.supersocial import today_doc as ss_today

        _wj(out_root / "api" / "supersocial" / "today.json", ss_today(conn))
        from betpredict.builder.pattern80 import pattern_doc

        _wj(out_root / "api" / "stats" / "pattern80.json", pattern_doc(conn))
        from betpredict.experimental.supersocial import generator_doc, measured_board

        _wj(out_root / "api" / "supersocial" / "generator.json", generator_doc(conn))
        _wj(out_root / "api" / "supersocial" / "measured.json", measured_board(conn))
        from betpredict.builder.v4tickets import positive_markets
        from betpredict.experimental.supersocial import positive_keys

        # piețele cu ROI pozitiv pe rezultatele reale (pentru generator: „doar piețe pe plus”)
        _wj(out_root / "api" / "stats" / "positive_markets.json", {
            "stil": positive_keys(conn), "main": [{"market": k, "band": b, **v} for (k, b), v in positive_markets(conn).items()]})
        from betpredict.lab.segments import doc as segments_doc

        # profilurile de meci în care fiecare piață iese pe plus + meciurile de azi care se potrivesc
        # 26.11: lista zilei stă sub „matches”, nu „today”: aplicația Android veche trimitea din „today” notificarea
        # „N meciuri potrivite noi” (funcție veche, selecțiile nu intră pe bilete); generatorul și pagina citesc „matches”
        seg = segments_doc(conn)
        seg["matches"] = seg.pop("today", [])
        _wj(out_root / "api" / "stats" / "segments.json", seg)
        from betpredict.experimental.supersocial import health_doc

        _wj(out_root / "api" / "stats" / "market_health.json", health_doc(conn))
        from betpredict.experimental.supersocial import clv_doc

        _wj(out_root / "api" / "stats" / "clv_strategy.json", clv_doc(conn))
        try:  # „Valoare în ultimele 3 ore” (alerte active + urmărirea pe hârtie: CLV, rezultat)
            from betpredict.publish.late_value import doc as lv_doc

            _wj(out_root / "api" / "alerts" / "late_value.json", lv_doc(conn))
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "late_value_publish", "error": f"{type(exc).__name__}: {exc}"})
        try:  # Superbet peste prețul corect Pinnacle (alerte + istoricul lor)
            from betpredict.publish.value_alerts import publish as va_publish

            _wj(out_root / "api" / "alerts" / "value.json", va_publish(conn))
        except sqlite3.OperationalError as exc:
            print(f"alerte valoare: {exc}")
        from betpredict.experimental.supersocial import history_doc as ss_history

        _wj(out_root / "api" / "supersocial" / "history.json", ss_history(conn))
        try:  # Calea 100+: biletul SuperBonus + rularea Pontului (bilanț prospectiv separat)
            from betpredict.builder.calea100 import doc as calea_doc

            _wj(out_root / "api" / "calea100.json", calea_doc(conn, today))
        except Exception as exc:  # noqa: BLE001
            _soft("calea100", exc)
        try:  # Biletele lui Ștefan (data/stefan_tickets.json), decontate din datele noastre
            from betpredict.experimental.stefan import report as stefan_report

            _wj(out_root / "api" / "stefan.json", stefan_report(conn))
        except Exception as exc:  # noqa: BLE001
            _soft("stefan", exc)
        try:  # Piramida manuală: oferta zilei + rezultatele selecțiilor oferite (decontare în aplicație)
            from betpredict.publish import manual_pyramid as MP

            MP.settle(conn)
            _wj(out_root / "api" / "pyramid" / "manual_pool.json", MP.pool_doc(conn, today))
            _wj(out_root / "api" / "pyramid" / "manual_results.json", MP.results_doc(conn))
        except Exception as exc:  # noqa: BLE001
            _soft("manual_pyramid", exc)
        from betpredict.experimental.supersocial import results_doc as ss_results

        _wj(out_root / "api" / "supersocial" / "results.json", ss_results(conn))
        from betpredict.publish.audit import audit_doc

        _wj(out_root / "api" / "stats" / "audit.json", audit_doc(conn))
        from betpredict.experimental.tipsters import report as tipsters_report

        _wj(out_root / "api" / "supersocial" / "tipsters.json", tipsters_report(conn))
        from betpredict.ingest.sb_catalog import doc as catalog_doc

        _wj(out_root / "api" / "supersocial" / "markets.json", catalog_doc(conn))
        from betpredict.lab.markets import load as markets_lab_doc

        ml = markets_lab_doc(conn)
        if ml:
            _wj(out_root / "api" / "lab" / "markets.json", ml)
    except Exception as exc:  # noqa: BLE001
        report["warnings"].append({"step": "boosts_publish", "error": f"{type(exc).__name__}: {exc}"})
    publish_journal(conn, out_root, today)
    publish_robot(conn, out_root, days_ahead=days_ahead)
    try:
        from betpredict.publish.weekly import publish_weekly

        publish_weekly(conn, out_root, today)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "weekly_publish", "error": str(exc)})
    try:  # Analiza zilei (brief de analist) → api/brief/today.json
        from betpredict.publish.briefing import publish_brief

        publish_brief(conn, out_root)
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "brief_publish", "error": str(exc)})
    if step in ("daily", "offline"):
      try:  # v4: Bet Builder informativ (doar la rularea zilnică — refresh-ul rămâne rapid) + piețe experimentale + SuperAvantaj (azi și următoarele 2 zile)
        from betpredict.builder.betbuilder import publish_builder

        publish_builder(conn, out_root, [today + timedelta(days=o) for o in range(0, min(2, days_ahead) + 1)])
      except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "builder_publish", "error": str(exc)})
    else:
        try:
            from betpredict.builder.betbuilder import republish_cached

            republish_cached(conn, out_root, [today + timedelta(days=o) for o in range(0, 3)])
        except Exception as exc:  # noqa: BLE001
            report.setdefault("warnings", []).append({"step": "builder_republish", "error": str(exc)})
    try:
        from betpredict.experimental import track as EXP

        if step == "learn":
            EXP.settle(conn)  # cornerele/cartonașele vin din football-data (săptămânal)
        EXP.publish(conn, out_root, [today + timedelta(days=o) for o in range(-2, 3)])
    except Exception as exc:  # noqa: BLE001
        report.setdefault("warnings", []).append({"step": "experimental_publish", "error": str(exc)})
    from betpredict.softwarn import drain as _drain_soft

    report.setdefault("warnings", []).extend(_drain_soft())  # pașii opționali căzuți (altfel doar în log)
    publish_meta(conn, out_root, today, report.get("quota"), report.get("warnings", []), step)


# Orizontul de program: BSD Free întoarce /events/ și cotele de consens pentru meciurile deja
# programate (de regulă ~1 săptămână înainte). Rularea zilnică citește tot orizontul;
# refresh-ul orar recitește doar zilele apropiate (cote/ore se schimbă), ca să economisim cota.
DEFAULT_DAYS_AHEAD = 6
REFRESH_FETCH_AHEAD = 2


def run_pipeline(conn: sqlite3.Connection, mode: str, out_root: Path, client: Optional[BSDClient] = None,
                 today: Optional[date] = None, days_back: int = 3, days_ahead: int = DEFAULT_DAYS_AHEAD,
                 rebuild_tickets: bool = False, now: Optional[datetime] = None) -> Dict[str, Any]:
    from betpredict.builder.tickets import build_horizon
    from betpredict.ingest.context import collect_context
    from betpredict.learn import learn
    from betpredict.robot.engine import Robot
    from betpredict.settle import settle_all
    from betpredict.softwarn import drain

    drain()  # avertismentele unei rulări nu trec în alta
    today = today or ro_today()
    report: Dict[str, Any] = {"mode": mode, "day": today.isoformat(), "started_at": repo.now_iso(), "steps": {},
                              "warnings": [], "stopped_early": False}
    report["steps"]["bootstrap"] = bootstrap(conn)  # idempotent (rulează efectiv o singură dată)
    try:  # o singură dată: zilele pierdute pe 27.10 (24–27.10), din ultima publicare bună a site-ului
        from betpredict.tools.recover_site import recover

        report["steps"]["recovery_2026_10_27"] = recover(conn)
    except Exception as exc:  # noqa: BLE001
        report["warnings"].append({"step": "recovery_2026_10_27", "error": f"{type(exc).__name__}: {exc}"})
    try:  # o singură dată: cotele repetate ale celei mai bune case (două treimi din istoricul de cote)
        from betpredict.store.slim import once as slim_once

        slim = slim_once(conn)
        if slim:
            report["steps"]["slim_bestbook"] = slim
    except Exception as exc:  # noqa: BLE001
        report["warnings"].append({"step": "slim_bestbook", "error": f"{type(exc).__name__}: {exc}"})
    import sys as _sys
    import time as _time
    _t0 = [_time.time()]
    report["timings"] = {}

    def tick(name: str) -> None:  # durata fiecărei etape (în raport + stderr, ca să se vadă în logul Actions)
        now_t = _time.time()
        report["timings"][name] = round(now_t - _t0[0], 1)
        print(f"[timing] {name}: {now_t - _t0[0]:.1f}s", file=_sys.stderr, flush=True)
        _t0[0] = now_t

    def sa_settle() -> None:
        """SuperAvantaj: avansul de 2 goluri din minutul golurilor, înainte de decontarea la scorul final (toate biletele)."""
        try:
            from betpredict.ingest.superavantaj import settle as settle_sa

            report["steps"]["superavantaj"] = settle_sa(conn, client)
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "superavantaj", "error": f"{type(exc).__name__}: {exc}"})

    def refill_tickets() -> None:
        """Bilete mari pierdute/terminate → altele pe aceeași țintă, la fiecare rulare (nu doar la cele de 6 ore)."""
        run_builders(("super_refill", "betpredict.builder.super_tickets"), ("corners_refill", "betpredict.builder.corner_tickets"))
        analyst_tickets()

    def analyst_tickets() -> None:
        """Biletele Muse și Claude (alese în afara Robotului): la fiecare tip de rulare, ca să apară la prima după publicarea lor."""
        run_builders(("muse_tickets", "betpredict.builder.muse_tickets"), ("claude_tickets", "betpredict.builder.claude_tickets"),
                     ("week_tickets", "betpredict.builder.week_tickets"), ("sa_tickets", "betpredict.builder.sa_tickets"),
                     ("r2_tickets", "betpredict.builder.r2_tickets"), ("promo_tickets", "betpredict.builder.promo_tickets"))

    def run_builders(*steps: tuple) -> None:
        for name, mod in steps:
            try:
                import importlib

                report["steps"][name] = importlib.import_module(mod).build(conn, today, now)
            except Exception as exc:  # noqa: BLE001
                report["warnings"].append({"step": name, "error": f"{type(exc).__name__}: {exc}"})

    def live_scores() -> None:
        """Scorurile meciurilor de ieri și azi (25.11: înainte veneau doar la rulările de 6 ore → biletele se vedeau târziu)."""
        if client is None:
            return
        try:
            _step(report, "live_scores", ingest_events, conn, client, today - timedelta(days=1), today + timedelta(days=1))
        except StopRun:
            pass
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "live_scores", "error": f"{type(exc).__name__}: {exc}"})

    def near_chances() -> None:
        """Șansele meciurilor din următoarele ore, refăcute cu prețurile tocmai citite (la 1 din 3 meciuri se mută cu peste
        2 puncte în ultimele 6 ore). O eroare aici nu oprește rularea: rămân cele de la ultima rulare completă."""
        try:
            from betpredict import selflearn

            selflearn.activate(conn)
            report["steps"]["robot_near"] = Robot(conn, now=now, train_if_missing=False).refresh_near()
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "robot_near", "error": f"{type(exc).__name__}: {exc}"})
        tick("robot_near")

    if mode == "boost":
        # Cotele mărite dispar în mai puțin de o oră. Superbet + scorurile zilei + decontare + republicare din DB.
        live_scores()
        if client is not None and getattr(getattr(client, "settings", None), "is_paid", False):
            try:  # prețul de comparație pentru meciurile din următoarele ore (Pinnacle vine doar cu schimbările)
                from betpredict.ingest.multibook import ingest_comparison

                _step(report, "odds", ingest_odds_feed, conn, client, bookmaker="pinnacle")
                _step(report, "multibook", ingest_comparison, conn, client, BOOST_ODDS_H, BOOST_ODDS_MAX)
            except StopRun:
                pass
            finally:
                client.save_quota()
                report["quota"] = client.quota.summary()
            tick("odds")
        report["steps"]["superbet"] = superbet_step(conn, now, days_ahead=1, max_requests=SUPERBET_CAP["boost"])
        near_chances()
        try:
            from betpredict.ingest import boosts as BO

            report["steps"]["boosts"] = {"evaluated": BO.evaluate(conn), "settled": BO.settle(conn),
                                         "ticket": BO.build_ticket(conn, today, now)}
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "boosts", "error": f"{type(exc).__name__}: {exc}"})
        sa_settle()
        report["steps"]["settle"] = settle_all(conn, now)
        report["steps"]["settle_final"] = report["steps"]["settle"]
        refill_tickets()
        report["publish"] = True
        publish_all(conn, out_root, today, days_back, min(days_ahead, 2), report, mode)
        tick("boost")
        report["finished_at"] = repo.now_iso()
        return report

    if client is not None and mode in ("daily", "refresh"):
        date_from = today - timedelta(days=days_back)
        fetch_ahead = days_ahead if mode == "daily" else min(days_ahead, REFRESH_FETCH_AHEAD)
        date_to = today + timedelta(days=fetch_ahead + 1)
        try:
            _step(report, "events", ingest_events, conn, client, date_from, date_to)
            _step(report, "predictions", ingest_predictions, conn, client, today - timedelta(days=1), date_to)
            if getattr(getattr(client, "settings", None), "is_paid", False):  # Unlimited: Pinnacle (cu deschidere) + grilă multi-casă → consens propriu
                from betpredict.ingest.multibook import collect_lineups, ingest_comparison

                _step(report, "odds", ingest_odds_feed, conn, client, bookmaker="pinnacle")
                _step(report, "multibook", ingest_comparison, conn, client, 72 if mode == "daily" else 36,
                      400 if mode == "daily" else 200)
                _step(report, "lineups", collect_lineups, conn, client, 2.0)
                from betpredict.ingest.corners import collect as collect_corners

                _step(report, "corners", collect_corners, conn, client, 3, 1500 if mode == "daily" else 200)
                from betpredict.ingest.cards import collect as collect_cards

                _step(report, "cards", collect_cards, conn, client, 3, 600 if mode == "daily" else 150)
                _step(report, "context", collect_context, conn, client, 48 if mode == "daily" else 24,
                      400 if mode == "daily" else 250, mode == "daily", report)
            else:
                _step(report, "odds", ingest_odds_feed, conn, client)
                _step(report, "context", collect_context, conn, client, 72 if mode == "daily" else 24,
                      280 if mode == "daily" else 150, mode == "daily", report)
            if mode == "daily":
                _step(report, "backfill", backfill_current_season, conn, client, today)
        except StopRun:
            pass
        finally:
            client.save_quota()
            report["quota"] = client.quota.summary()
            report["client_stats"] = dict(client.stats)
            tick("bsd")
    if mode in ("daily", "refresh"):
        from betpredict.ingest.apifootball import collect as collect_af

        try:  # cornere/cartonașe lipsă + absenți (doar cu APIFOOTBALL_KEY); o eroare aici nu oprește rularea
            _step(report, "apifootball", collect_af, conn)
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "apifootball", "error": type(exc).__name__, "detail": str(exc)})

    if mode in ("daily", "refresh"):
        # cotele Superbet pe tot orizontul meciurilor (09.12: era 3/2 zile, iar generatorul manual rămânea gol de la ziua 4; acum azi + 6 la ambele);
        # detaliile merg tot în ordinea orei de start, deci meciurile apropiate nu pierd nimic din plafonul de cereri
        report["steps"]["superbet"] = superbet_step(conn, now, days_ahead=SUPERBET_AHEAD[mode],
                                                    max_requests=SUPERBET_CAP[mode])
        tick("superbet")
        late_value_step(conn, now, report)
        try:  # biletele lui Ștefan din linkurile de share (o cerere pe bilet activ pe rulare)
            from betpredict.experimental.stefan_links import sync as stefan_sync

            import os as _os

            if not _os.environ.get("PYTEST_CURRENT_TEST"):  # fără rețea în teste
                report["steps"]["stefan_links"] = stefan_sync(conn, now=now)
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "stefan_links", "error": type(exc).__name__, "detail": str(exc)})

    if mode == "closing":
        # captura de dinaintea startului (:50): consens BSD (delta) + Superbet pe meciurile din următoarele ~2 h
        if client is not None:
            try:
                if getattr(getattr(client, "settings", None), "is_paid", False):
                    from betpredict.ingest.multibook import collect_lineups, ingest_comparison

                    _step(report, "odds", ingest_odds_feed, conn, client, bookmaker="pinnacle")
                    _step(report, "multibook", ingest_comparison, conn, client, 3, 80)
                    _step(report, "lineups", collect_lineups, conn, client, 1.5)
                else:
                    _step(report, "odds", ingest_odds_feed, conn, client)
            except StopRun:
                pass
            finally:
                client.save_quota()
                report["quota"] = client.quota.summary()
        live_scores()
        report["steps"]["superbet"] = superbet_step(conn, now, closing_only=True, max_requests=SUPERBET_CAP["closing"])
        near_chances()
        sa_settle()
        report["steps"]["settle"] = settle_all(conn, now)
        report["steps"]["settle_final"] = report["steps"]["settle"]
        late_value_step(conn, now, report)
        refill_tickets()
        # 25.11: publicăm la fiecare rulare (scoruri + bilete decontate în aplicație cât mai repede), nu doar la alertă nouă
        report["publish"] = True
        publish_all(conn, out_root, today, days_back, days_ahead, report, mode)
        tick("publish")
        report["finished_at"] = repo.now_iso()
        return report

    if mode in ("daily", "refresh", "offline"):
        from betpredict import selflearn

        if mode == "daily":  # autoînvățare zilnică (o dată pe zi, idempotent): recalibrare, segmente CLV/ROI, tuning bilete
            try:
                sa_settle()
                settle_all(conn, now)
                dl = selflearn.daily_learn(conn, today)
                report["steps"]["selflearn"] = {k: (v if k != "changes" else len(v)) for k, v in dl.items()}
                print(f"[selflearn] {report['steps']['selflearn']}", file=_sys.stderr, flush=True)
                from betpredict.builder.pyramid_auto import review as pyramid_review

                report["steps"]["pyramid_rules"] = pyramid_review(conn)  # campion/challenger regula de retragere
            except Exception as exc:  # noqa: BLE001 — învățarea nu oprește pipeline-ul
                report["warnings"].append({"step": "selflearn", "error": f"{type(exc).__name__}: {exc}"})
            tick("selflearn")
        selflearn.activate(conn)  # parametrii tunați pentru buildere (Biletul zilei, piramidă, Super bilete)
        robot = Robot(conn, now=now)
        report["steps"]["robot"] = robot.run(today - timedelta(days=0), today + timedelta(days=days_ahead))
        report["steps"]["robot"]["history_matches"] = robot.n_history
        if report["steps"]["robot"].get("matches") and robot.v2 is None and (robot.art is not None or robot.n_history >= 5000):
            # modelul principal (v2) n-a rulat: predicțiile vin din rezerva v1 → se vede ca „date parțiale” în aplicație
            report["warnings"].append({"step": "robot", "error": "FallbackV1",
                                       "detail": "modelul v2 n-a rulat; predicțiile vin din rezerva v1 (Poisson + ELO)"})
        tick("robot")
        sa_settle()
        report["steps"]["settle"] = settle_all(conn, now)
        tick("settle")
        # biletele se generează o dată pe zi (prima rulare cu date); refresh-ul nu le rescrie,
        # doar le generează dacă lipsesc. „AZI NU” se reevaluează cât timp mai sunt meciuri.
        report["steps"]["tickets"] = build_horizon(conn, today, days_ahead, now, rebuild_today=rebuild_tickets,
                                                   refresh_future=mode == "daily" or rebuild_tickets)
        analyst_tickets()
        tick("tickets")
        # 08.11.2026: piramidele, loteria, Calea 100+, mono, test, tiparul 80% și segmentele
        # nu se mai generează. Pe jurnal au pierdut, iar plafonul nou e 10–15 acumulatori scurți.
        report["steps"]["legacy_tickets"] = {"disabled": True, "reason": "acca_board only"}
        try:  # piețe experimentale (doar urmărite, nerecomandate, nu intră pe bilete)
            from betpredict.experimental import track as EXP

            report["steps"]["experimental"] = {**EXP.generate(conn, [today + timedelta(days=o) for o in range(0, 3)], now),
                                               **EXP.settle(conn)}
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "experimental", "error": f"{type(exc).__name__}: {exc}"})
    if mode in ("daily", "refresh"):
        try:  # câte cornere se așteaptă la meciurile următoare (modelul pe probă)
            from betpredict.publish import corner_trial

            report["steps"]["corner_expect"] = corner_trial.refresh(conn, now)
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "corner_expect", "error": f"{type(exc).__name__}: {exc}"})
        tick("corner_expect")
    if mode in ("learn", "daily", "refresh"):
        try:  # ce surse ajută peste prețul Pinnacle (Robot, BSD, Elo, xG, șuturi): o dată pe săptămână, publicat la fiecare rulare
            from betpredict.lab import signals

            if signals.due(conn, now):
                report["steps"]["signals"] = signals.run_db(conn, now)
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "signals", "error": f"{type(exc).__name__}: {exc}"})
    if mode == "learn":
        try:  # v4: cote istorice deschidere/închidere + cornere/pauză (football-data.co.uk), săptămânal
            from betpredict.ingest.footballdata import ingest_footballdata

            report["steps"]["footballdata"] = ingest_footballdata(conn, today)
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "footballdata", "error": str(exc)})
        try:  # laboratorul de piețe pe istoric (football-data), rezultat păstrat în DB și publicat la fiecare rulare
            from betpredict.lab.markets import run_db as markets_lab

            report["steps"]["markets_lab"] = markets_lab(conn, log=lambda *_: None)
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "markets_lab", "error": f"{type(exc).__name__}: {exc}"})
        sa_settle()
        report["steps"]["settle"] = settle_all(conn, now)
        report["steps"]["learn"] = {k: v for k, v in learn(conn).items() if k != "params"}
        try:
            from betpredict.publish.weekly import save_weekly

            w = save_weekly(conn, today)  # luni: raportul săptămânii încheiate (după reantrenare)
            report["steps"]["weekly"] = {"id": w["id"], "notify": w["notify"]}
        except Exception as exc:  # noqa: BLE001
            report["warnings"].append({"step": "weekly", "error": str(exc)})

    sa_settle()
    report["steps"]["settle_final"] = settle_all(conn, now)
    publish_all(conn, out_root, today, days_back, days_ahead, report, mode)
    tick("publish")
    report["finished_at"] = repo.now_iso()
    return report
