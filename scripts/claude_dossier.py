"""Dosarul meciurilor pentru biletele Claude: tot ce știm despre fiecare meci, pe câteva rânduri, ca analiza să se facă citind.

Nu alege nimic. Arată doar selecțiile care au voie pe bilet după regulile de structură (vezi ``claude_tickets``):
cotă 1,60–2,45 și raport cotă Superbet × șansă corectă Pinnacle între 0,925 și 0,98.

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
from betpredict.builder.claude_tickets import fair_board  # noqa: E402


def side(ctx: dict, k: str) -> str:
    s, f = (ctx.get("standings") or {}).get(k) or {}, (ctx.get("form") or {}).get(k) or {}
    v = f.get("venue") or {}
    out = f"loc {s.get('position', '?')}/{s.get('teams', '?')} {s.get('points', '?')}p/{s.get('played', '?')}m gd{s.get('gd', '?')} {s.get('zone') or ''}"
    out += f" | ult.{f.get('played', 0)}: {f.get('w', 0)}-{f.get('d', 0)}-{f.get('l', 0)} g{f.get('gf', 0)}:{f.get('ga', 0)} {f.get('sequence', '')}(←cel mai nou)"
    if v:
        out += f" | {'acasă' if k == 'home' else 'depl.'} {v.get('played')}m ppm{v.get('ppm')} g{v.get('gf')}:{v.get('ga')}"
    ab = (ctx.get("absences") or {}).get(k) or []
    if ab:
        out += " | absenți: " + ", ".join(str((a.get("name") or a.get("player")) if isinstance(a, dict) else a) for a in ab[:8])
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--hours", type=int, default=48)
    ap.add_argument("--max-age", type=float, default=8)
    a = ap.parse_args()
    conn = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    now = datetime.now(timezone.utc)
    lo, hi = now + timedelta(minutes=45), now + timedelta(hours=a.hours)
    rows = conn.execute("""SELECT m.*, l.name AS league, x.context_json FROM match m LEFT JOIN league l ON l.id=m.league_id
                           LEFT JOIN match_context x ON x.match_id=m.id WHERE m.kickoff_utc>? AND m.kickoff_utc<? AND m.status='notstarted'
                           ORDER BY m.kickoff_utc""", (lo.strftime("%Y-%m-%dT%H:%M"), hi.strftime("%Y-%m-%dT%H:%M"))).fetchall()
    for m in rows:
        board = fair_board(conn, m["id"], now, a.max_age)
        opts = [b for b in board if 1.60 <= b["odds"] <= 2.45 and 0.925 <= b["q"] < 0.98]
        if not opts:
            continue
        ctx = json.loads(m["context_json"] or "{}")
        ko = datetime.fromisoformat(m["kickoff_utc"].replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Bucharest"))
        f = {(b["market"], b["line"], b["selection"]): b["p"] for b in board}
        print(f"\n#{m['id']} {ko:%a %d %H:%M} {m['league']} — {m['home_name']} v {m['away_name']}  "
              f"[1 {f.get(('1x2', 0, 'HOME'), 0):.0%} X {f.get(('1x2', 0, 'DRAW'), 0):.0%} 2 {f.get(('1x2', 0, 'AWAY'), 0):.0%}"
              f" | peste 2.5 {f.get(('over_under', 2.5, 'OVER'), 0):.0%}]")
        print("  G", side(ctx, "home"))
        print("  O", side(ctx, "away"))
        h = ctx.get("h2h") or {}
        if h.get("total"):
            print(f"  H2H {h['total']}: {h.get('home_wins')}-{h.get('draws')}-{h.get('away_wins')} avg {h.get('avg_goals')} | "
                  + ", ".join(f"{r['home'][:10]} {r['score']} {r['away'][:10]}" for r in (h.get("recent") or [])[:4]))
        print("  →", " ; ".join(f"{b['market']}|{b['line']:g} {b['selection']} @{b['odds']:.2f} p{b['p']:.0%} q{b['q']:.3f}" for b in opts))


if __name__ == "__main__":
    main()
