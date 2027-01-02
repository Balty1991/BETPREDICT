"""Cât de bune au fost alegerile Claude: rezultat, șansa la alegere și prețul corect de la închidere.

Rezultatul unei zile e mai mult noroc; „valoarea la închidere” (cota luată × șansa corectă Pinnacle la început) arată mult mai repede
dacă selecțiile sunt bine alese. Peste valoarea de la alegere = piața ne-a dat dreptate; sub = am luat cote rămase în urmă.

    python scripts/claude_review.py data.db
"""
from __future__ import annotations

import collections
import math
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from betpredict.builder import market_settle as MS  # noqa: E402
from betpredict.builder.claude_markets import _sa_add, payoff, pinnacle_dist  # noqa: E402
from betpredict.builder.claude_tickets import _load_picks, fair_board  # noqa: E402
from betpredict.timeutil import canon_utc  # noqa: E402

WIN = {"won": 1.0, "half_won": 1.0, "lost": 0.0, "half_lost": 0.0}


def main(db: str) -> None:
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    seen, tot = set(), collections.defaultdict(list)
    for day, doc in sorted((_load_picks().get("days") or {}).items()):
        for t in doc["tickets"]:
            for x in t["legs"]:
                key = (day, x["match_id"], x["market"], float(x.get("line") or 0), x["selection"])
                r = conn.execute("""SELECT l.result, m.kickoff_utc FROM ticket_leg l JOIN ticket k ON k.id=l.ticket_id JOIN match m ON m.id=l.match_id
                                    WHERE k.kind='claude' AND k.day=? AND l.match_id=? AND l.selection=?""", (day, x["match_id"], x["selection"])).fetchone()
                if key in seen or not r or r[0] not in WIN:
                    continue
                seen.add(key)
                ko = datetime.fromisoformat(r[1].replace("Z", "+00:00")).astimezone(timezone.utc)
                q0, q1 = x["p"] * x["odds"] + x.get("refund", 0), None
                if x["market"] == "sb":
                    g = pinnacle_dist(conn, x["match_id"], canon_utc((ko - timedelta(hours=6)).isoformat()), canon_utc(ko.isoformat()))
                    v = payoff(*MS.split_key(x["selection"]))
                    q1 = (float(g @ v[0]) + _sa_add(conn, x["match_id"], g, *MS.split_key(x["selection"]))) * x["odds"] + float(g @ v[1]) if g is not None and v else None
                else:
                    b = next((b for b in fair_board(conn, x["match_id"], ko, 6) if (b["market"], b["line"], b["selection"]) == key[2:]), None)
                    q1 = b["p"] * x["odds"] if b else None
                print(f"{day} {t['variant'][0]} {x['home']} - {x['away']} | {x['selection']} @{x['odds']:.2f} p{x['p']:.0%} | {r[0]} | valoare {q0:.3f} → "
                      + (f"{q1:.3f}" if q1 else "?"))
                tot[t["variant"][0]].append((WIN[r[0]], x["p"], q0, q1))
    gone = []
    for day, doc in sorted((_load_picks().get("days") or {}).items()):
        for x in doc.get("dropped") or []:
            m = conn.execute("SELECT kickoff_utc FROM match WHERE id=?", (x["match_id"],)).fetchone()
            if not m or canon_utc(m[0]) > canon_utc(datetime.now(timezone.utc).isoformat()):
                continue
            ko = datetime.fromisoformat(m[0].replace("Z", "+00:00"))
            g, v = pinnacle_dist(conn, x["match_id"], canon_utc((ko - timedelta(hours=6)).isoformat()), canon_utc(ko.isoformat())), payoff(*MS.split_key(x["selection"]))
            if g is not None and v:
                q0 = x["p"] * x["odds"] + x.get("refund", 0)
                q1 = (float(g @ v[0]) + _sa_add(conn, x["match_id"], g, *MS.split_key(x["selection"]))) * x["odds"] + float(g @ v[1])
                gone.append((q0, q1))
                print(f"{day} scoasă {x['match_id']} {x['selection']} | valoare {q0:.3f} → {q1:.3f} | {x['why']}")
    if gone:
        print(f"\nscoase după știri: {len(gone)}, valoare la alegere {sum(a for a, _ in gone) / len(gone):.3f}, la închidere {sum(b for _, b in gone) / len(gone):.3f} (scăzută = bine că le-am scos)")
    for s, v in tot.items():
        c = [(a, b) for *_, a, b in v if b]
        exp, sd = sum(p for _, p, *_ in v), math.sqrt(sum(p * (1 - p) for _, p, *_ in v))
        print(f"\nseria {s}: {sum(w for w, *_ in v):.0f} intrate din {len(v)}, așteptat {exp:.1f} ± {sd:.1f}"
              + (f"; valoare la alegere {sum(a for a, _ in c) / len(c):.3f}, la închidere {sum(b for _, b in c) / len(c):.3f}" if c else ""))


if __name__ == "__main__":
    main(sys.argv[1])
