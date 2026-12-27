"""Trece alegerile (scrise de Claude într-un JSON scurt) în ``betpredict/claude_picks.json``, cu cota și șansa corectă din bază.

Intrare: {"day": "AAAA-LL-ZZ", "note": "...", "reasons": {"<match_id>|<piață>|<linie>|<selecție>": "motiv"},
          "tickets": [{"variant": "c10", "why": "...", "legs": ["<cheie>", ...]}]}
Refuză selecțiile fără preț corect, din afara regulilor de structură sau folosite de mai mult de 2 ori.
"""
from __future__ import annotations

import collections
import json
import math
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from betpredict.builder.claude_tickets import PICKS_PATH, TARGETS, _load_picks, fair_board  # noqa: E402


def main(db: str, src: str) -> None:
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    spec = json.loads(Path(src).read_text(encoding="utf-8"))
    now, uses, out = datetime.now(timezone.utc), collections.Counter(), []
    for t in spec["tickets"]:
        legs = []
        for key in t["legs"]:
            mid, mk, ln, sel = key.split("|")
            m = conn.execute("SELECT home_name, away_name, kickoff_utc FROM match WHERE id=?", (int(mid),)).fetchone()
            b = next((b for b in fair_board(conn, int(mid), now) if (b["market"], b["line"], b["selection"]) == (mk, float(ln), sel)), None)
            assert m and b, f"{key}: fără meci sau preț corect"
            assert 1.60 <= b["odds"] <= 2.45 and 0.92 <= b["q"] < 0.985, f"{key}: în afara regulilor {b}"
            uses[mid] += 1
            assert uses[mid] <= 2, f"{key}: meciul e pe mai mult de 2 bilete"
            legs.append({"match_id": int(mid), "home": m[0], "away": m[1], "date": m[2][:10], "market": mk, "line": float(ln),
                         "selection": sel, "odds": b["odds"], "p": b["p"], "reason": spec["reasons"][key]})
        assert len({x["match_id"] for x in legs}) == len(legs), "două selecții din același meci"
        legs.sort(key=lambda x: x["date"])
        total, p = math.prod(x["odds"] for x in legs), math.prod(x["p"] for x in legs)
        assert t["variant"] in dict(TARGETS)
        print(f"{t['variant']}: {len(legs)} selecții, cotă {total:.2f}, 1 la {1 / p:.0f}")
        out.append({"variant": t["variant"], "why": t["why"], "legs": legs})
    doc = _load_picks() or {"schema": "betpredict.claude_picks.v1", "days": {}}
    doc["days"][spec["day"]] = {"note": spec["note"], "tickets": out}
    PICKS_PATH.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:3])
