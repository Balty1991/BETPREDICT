"""Trece alegerile (scrise de Claude într-un JSON scurt) în ``betpredict/claude_picks.json``, cu cota și șansa corectă din bază.

Intrare: {"day": "AAAA-LL-ZZ", "note": "...", "reasons": {"<match_id>|SB:<piață>|<ieșire>": "motiv"},
          "tickets": [{"variant": "c10", "why": "...", "legs": ["<cheie>", ...]}]}
Cheile „SB:” sunt cele din dosar (rândurile „*”, orice piață de goluri); merge și forma veche „<match_id>|<piață>|<linie>|<selecție>”.
Biletele zilei deja scrise la alte variante rămân. Refuză selecțiile fără preț corect, din afara regulilor de structură sau folosite de mai mult de 2 ori.
Refuză și meciurile cu oferta Superbet citită acum mai mult de ``OFFER_MAX_H`` ore. Un meci apare pe cel mult 2 bilete ale zilei, socotind și variantele scrise mai devreme, iar meciurile de pe biletul ~10 nu se repetă:
pe 27.12.2026 un singur egal (Arezzo - Vicenza) era pe 4 din 8 bilete.
"""
from __future__ import annotations

import collections
import json
import math
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from betpredict.builder import match_cap  # noqa: E402
from betpredict.builder.claude_markets import price_pick  # noqa: E402
from betpredict.builder.claude_tickets import OFFER_MAX_H, PICKS_PATH, TARGETS, _load_picks, fair_board, offer_age_h  # noqa: E402
from betpredict.timeutil import canon_utc  # noqa: E402


def check_overlap(tickets: list) -> None:
    """``tickets`` = (variantă, meciuri). Ridică eroare dacă un meci strică prea multe bilete ale zilei."""
    uses = collections.Counter(m for _, ids in tickets for m in ids)
    small = {m for v, ids in tickets if v.lstrip("ec") == "10" for m in ids}
    for m, n in uses.items():
        assert n <= 2, f"{m}: meciul e pe {n} bilete ale zilei (maximum 2)"
        assert n == 1 or m not in small, f"{m}: e pe biletul ~10, nu se repetă pe altul"


def main(db: str, src: str) -> None:
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    spec = json.loads(Path(src).read_text(encoding="utf-8"))
    doc = _load_picks() or {"schema": "betpredict.claude_picks.v1", "days": {}}
    new = {t["variant"] for t in spec["tickets"]}
    kept = [t for t in (doc["days"].get(spec["day"]) or {}).get("tickets") or [] if t["variant"] not in new]
    check_overlap([(t["variant"], [int(k.split("|", 1)[0]) for k in t["legs"]]) for t in spec["tickets"]]
                  + [(t["variant"], [x["match_id"] for x in t["legs"]]) for t in kept])
    now, out, cap = datetime.now(timezone.utc), [], match_cap.load(conn)
    for t in spec["tickets"]:
        ids = {int(k.split("|", 1)[0]) for k in t["legs"]}
        assert all(cap.free(m) for m in ids), f"{t['variant']}: deja pe {match_cap.MATCH_CAP} bilete în joc: {[m for m in ids if not cap.free(m)]}"
        cap.add(ids)
    for t in spec["tickets"]:
        legs = []
        for key in t["legs"]:
            mid, rest = key.split("|", 1)
            m = conn.execute("SELECT home_name, away_name, kickoff_utc FROM match WHERE id=?", (int(mid),)).fetchone()
            age = offer_age_h(conn, int(mid), now)
            assert age is not None and age <= OFFER_MAX_H, f"{key}: oferta Superbet nu e citită în ultimele {OFFER_MAX_H} ore"
            if rest.startswith("SB:"):
                mk, ln, sel = "sb", 0, rest
                b = price_pick(conn, int(mid), rest, canon_utc((now - timedelta(hours=8)).isoformat()), canon_utc(now.isoformat()))
                lim = (1.50, 2.60, 0.94, 1.03 if b and b.get("sa") else 1.01)
            else:
                mk, ln, sel = rest.split("|")
                b = next((b for b in fair_board(conn, int(mid), now) if (b["market"], b["line"], b["selection"]) == (mk, float(ln), sel)), None)
                lim = (1.60, 2.45, 0.92, 0.985)
            assert m and b, f"{key}: fără meci, ofertă sau preț corect"
            assert lim[0] <= b["odds"] <= lim[1] and lim[2] <= b["q"] < lim[3], f"{key}: în afara regulilor {b}"
            legs.append({"match_id": int(mid), "home": m[0], "away": m[1], "date": m[2][:10], "market": mk, "line": float(ln),
                         "selection": sel, "odds": b["odds"], "p": b["p"], **({"refund": b["refund"]} if b.get("refund", 0) > 0.0005 else {}), **({"sa": b["sa"]} if b.get("sa") else {}), "reason": spec["reasons"][key]})
        assert len({x["match_id"] for x in legs}) == len(legs), "două selecții din același meci"
        legs.sort(key=lambda x: x["date"])
        total, p = math.prod(x["odds"] for x in legs), math.prod(x["p"] + x.get("refund", 0) for x in legs)
        assert t["variant"] in dict(TARGETS)
        print(f"{t['variant']}: {len(legs)} selecții, cotă {total:.2f}, 1 la {1 / p:.0f}")
        out.append({"variant": t["variant"], "why": t["why"], "legs": legs})
    doc["days"][spec["day"]] = {"note": spec["note"], "tickets": out + kept}
    PICKS_PATH.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(*sys.argv[1:3])
