"""Dosarul meciurilor pentru biletele Claude: tot ce știm despre fiecare meci, pe câteva rânduri, ca analiza să se facă citind.

Nu alege nimic. Rândul „→” arată 1X2 și totalurile; rândurile „*” arată cele mai bine plătite selecții din toată oferta de goluri
Superbet, cel mult una pe familie de piață (``claude_markets``); „+” arată cotele mărite peste prețul corect.

Ce s-a verificat (27.12.2026), ca să nu se aleagă după impresii:
  * forma NU e un motiv: pe 40.017 echipe la cote 1,50–2,60 (22 de ligi, 2020–2026) cele în formă peste așteptări au întors 0,981 din
    prețul corect, cele sub așteptări 1,021; la fel în 6 din 7 sezoane. Întâlnirile directe și odihna: niciun efect.
  * „Sub” a mers mai bine decât „Peste” din 13.11, dar pe 49.663 de meciuri diferența e zero: noroc, nu regulă;
  * cota Superbet crescută cu peste 1,5% în 24 h e capcană („⚠”): valoarea la închidere 0,947 față de 0,959;
  * „Final” 1/2 în oferta SuperAvantaj (rândurile „SA”) câștigă și la 2 goluri avans: 1.069 de meciuri, cote 1,30–2,40, 0,998 din 1 leu
    față de 0,959 la scorul final. Șansa asta e deja în p și q;
  * la aceeași cotă de bilet, mai puține selecții la 1,9–2,5 dau șansă cu ~10–20% mai mare decât multe la 1,6.

  * 3.01.2027, 2.866 de meciuri: valoarea de la alegere se regăsește la start aproape unu la unu, deci sub 0,96 nu se mai arată; la goluri mișcarea
    Pinnacle din ultimele 24 h nu schimbă nimic (sub 0,5%), la victorii contează cam 1%; cotele peste 1,90 sunt plătite cu ~1% mai slab.
  * „✗” la o victorie SA = n-ar trece de filtrul rubricii (preț vechi sau echipă umflată de clasament); nu intră pe bilete.

    python scripts/claude_dossier.py --db data.db --hours 48
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from betpredict.builder import match_cap  # noqa: E402
from betpredict.builder.claude_markets import best_markets  # noqa: E402
from betpredict.builder.claude_tickets import OFFER_MAX_H, fair_board, offer_age_h  # noqa: E402
from betpredict.builder.week_tickets import PIN_MAX_H  # noqa: E402
from betpredict.timeutil import canon_utc  # noqa: E402
from claude_write_picks import MIN_Q, sa_problem  # noqa: E402


def side(ctx: dict, k: str) -> str:
    s, f = (ctx.get("standings") or {}).get(k) or {}, (ctx.get("form") or {}).get(k) or {}
    v = f.get("venue") or {}
    out = f"loc {s.get('position', '?')}/{s.get('teams', '?')} {s.get('points', '?')}p/{s.get('played', '?')}m gd{s.get('gd', '?')} {s.get('zone') or ''}"
    out += f" | ult.{f.get('played', 0)}: {f.get('w', 0)}-{f.get('d', 0)}-{f.get('l', 0)} g{f.get('gf', 0)}:{f.get('ga', 0)} {f.get('sequence', '')}(cel mai nou primul)"
    if v:
        out += f" | {'acasă' if k == 'home' else 'depl.'} {v.get('played')}m ppm{v.get('ppm')} g{v.get('gf')}:{v.get('ga')}"
    ab = (ctx.get("absences") or {}).get(k) or []
    if ab:
        out += " | absenți: " + ", ".join(str((a.get("name") or a.get("player")) if isinstance(a, dict) else a) for a in ab[:8])
    return out


def recent(conn: sqlite3.Connection, team: int, before: str, home: bool) -> str:
    """Ultimele 12 meciuri din bază, cel mai nou primul; la final doar cele acasă/în deplasare, ca în meciul analizat."""
    rows = conn.execute("""SELECT home_id, ft_home, ft_away FROM match WHERE (home_id=? OR away_id=?) AND status='finished' AND ft_home IS NOT NULL
                           AND kickoff_utc<? ORDER BY kickoff_utc DESC LIMIT 12""", (team, team, before)).fetchall()
    g = [(h == team, *((a, b) if h == team else (b, a))) for h, a, b in rows]
    seq = "".join("W" if x > y else "D" if x == y else "L" for _, x, y in g)
    return (f"12m {seq}(cel mai nou primul) g{sum(x for _, x, _ in g)}:{sum(y for *_, y in g)} O2.5 {sum(x + y > 2 for _, x, y in g)}/{len(g)} "
            f"O3.5 {sum(x + y > 3 for _, x, y in g)}/{len(g)} | {'acasă' if home else 'depl.'}: " + " ".join(f"{x}-{y}" for v, x, y in g if v == home))


def risen(conn: sqlite3.Connection, mid: int, now: datetime) -> str:
    """Selecțiile a căror cotă Superbet a crescut cu peste 1,5% în ultimele 24 h: piața merge împotriva lor."""
    last, old, day = {}, {}, canon_utc((now - timedelta(hours=24)).isoformat())
    for mk, ln, oc, x, at in conn.execute("""SELECT market, line, UPPER(outcome), decimal, observed_at FROM odds_snapshot WHERE match_id=? AND source='superbet'
                                             AND period='FT' ORDER BY observed_at""", (mid,)):
        k = (mk, float(ln or 0), oc)
        last[k] = x
        if at <= day:
            old[k] = x
    return ", ".join(f"{mk}{f' {ln:g}' if ln else ''} {oc} {old[k]:.2f}→{x:.2f}" for k, x in last.items() for mk, ln, oc in [k]
                     if k in old and x > old[k] * 1.015 and 1.5 <= x <= 2.6)


def moves(conn: sqlite3.Connection, mid: int) -> str:
    out = []
    for mk, ln, oc, lab in (("1x2", 0, "HOME", "1"), ("1x2", 0, "AWAY", "2"), ("over_under", 2.5, "OVER", "peste 2.5")):
        r = [x[0] for x in conn.execute("""SELECT decimal FROM odds_snapshot WHERE match_id=? AND source='bsd:pinnacle' AND period='FT' AND market=?
                                           AND line=? AND UPPER(outcome)=? ORDER BY observed_at""", (mid, mk, ln, oc))]
        if r:
            out.append(f"{lab} {r[0]}→{r[-1]}")
    return ", ".join(out)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--hours", type=int, default=48)
    ap.add_argument("--max-age", type=float, default=PIN_MAX_H)  # Pinnacle se scrie doar când se schimbă
    a = ap.parse_args()
    conn = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    now = datetime.now(timezone.utc)
    lo, hi = now + timedelta(minutes=45), now + timedelta(hours=a.hours)
    rows = conn.execute("""SELECT m.*, l.name AS league, x.context_json FROM match m LEFT JOIN league l ON l.id=m.league_id
                           LEFT JOIN match_context x ON x.match_id=m.id WHERE m.kickoff_utc>? AND m.kickoff_utc<? AND m.status='notstarted'
                           ORDER BY m.kickoff_utc""", (lo.strftime("%Y-%m-%dT%H:%M"), hi.strftime("%Y-%m-%dT%H:%M"))).fetchall()
    old, full, cap = [], [], match_cap.load(conn)
    for m in rows:
        if not cap.free(m["id"]):  # deja pe destule bilete în joc
            full.append(m["id"])
            continue
        age = offer_age_h(conn, m["id"], now)
        if age is None or age > OFFER_MAX_H:  # cote vechi: nu intră în analiză
            old.append(m["id"])
            continue
        board = fair_board(conn, m["id"], now, a.max_age)
        opts = [b for b in board if 1.60 <= b["odds"] <= 2.45 and 0.925 <= b["q"] < 0.98]
        best = best_markets(conn, m["id"], canon_utc((now - timedelta(hours=a.max_age)).isoformat()), canon_utc(now.isoformat()), 1.42, 2.6, 14)
        best = [b for b in best if b["q"] >= MIN_Q]
        if not opts and not best:
            continue
        ctx = json.loads(m["context_json"] or "{}")
        ko = datetime.fromisoformat(m["kickoff_utc"].replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Bucharest"))
        f = {(b["market"], b["line"], b["selection"]): b["p"] for b in board}
        print(f"\n#{m['id']} {ko:%a %d %H:%M} {m['league']} — {m['home_name']} v {m['away_name']}  "
              f"[1 {f.get(('1x2', 0, 'HOME'), 0):.0%} X {f.get(('1x2', 0, 'DRAW'), 0):.0%} 2 {f.get(('1x2', 0, 'AWAY'), 0):.0%}"
              f" | peste 2.5 {f.get(('over_under', 2.5, 'OVER'), 0):.0%}]")
        print(f"  ofertă Superbet citită acum {age:.1f} h; mai încape pe {match_cap.MATCH_CAP - cap.uses[m['id']]} bilete")
        print("  G", side(ctx, "home"))
        print("  O", side(ctx, "away"))
        print("  G", recent(conn, m["home_id"], m["kickoff_utc"], True))
        print("  O", recent(conn, m["away_id"], m["kickoff_utc"], False))
        print("  Pinnacle:", moves(conn, m["id"]))
        up = risen(conn, m["id"], now)
        if up:
            print("  ⚠ cotă Superbet în creștere:", up)
        h = ctx.get("h2h") or {}
        if h.get("total"):
            print(f"  H2H {h['total']}: {h.get('home_wins')}-{h.get('draws')}-{h.get('away_wins')} avg {h.get('avg_goals')} | "
                  + ", ".join(f"{r['home'][:10]} {r['score']} {r['away'][:10]}" for r in (h.get("recent") or [])[:4]))
        print("  →", " ; ".join(f"{b['market']}|{b['line']:g} {b['selection']} @{b['odds']:.2f} p{b['p']:.0%} q{b['q']:.3f}" for b in opts))
        for b in best:
            print(f"  * {b['key'][3:]} @{b['odds']:.2f} p{b['p']:.0%}" + (f" ramb{b['refund']:.0%} (nu intră pe bilete)" if b["refund"] > .005 else "") + f" q{b['q']:.3f}"
                  + (f"  SA (+{b['sa']:.1%} din 2 goluri avans, inclus în q)" + (f" ✗ {no}" if (no := sa_problem(conn, m['id'], b['key'][3:], b, now)) else "") if b.get("sa") else ""))
        for n, i, pr, ev in conn.execute("SELECT name, info, price, ev FROM sb_boost WHERE match_id=? AND last_seen>=? AND ev>0", (m["id"], canon_utc((now - timedelta(hours=3)).isoformat()))):
            print(f"  + cotă mărită: {n} {i or ''} @{pr:.2f} ev{ev:+.1%}")
    print(f"\nSărite, deja pe {match_cap.MATCH_CAP} bilete în joc: {len(full)}")
    print(f"Sărite, cu oferta Superbet necitită în ultimele {OFFER_MAX_H} ore: {len(old)}")


if __name__ == "__main__":
    main()
