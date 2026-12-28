"""api/notify.json — anunțurile pentru telefon, gata scrise (28.12.2026).

Până acum aplicația Android descărca tot istoricul de bilete și hotăra singură ce anunță, după feluri de bilete scoase între timp: de la cele
de acum nu mai anunța nimic. Acum serverul scrie anunțurile, iar aplicația doar arată ce n-a mai arătat: ``ch`` = comutatorul din Setări,
``from``/``until`` = cât timp are rost. Un fel nou de anunț nu mai cere o versiune nouă a aplicației."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from betpredict.publish.day_plan import KINDS, first_kick, value
from betpredict.timeutil import canon_utc

FRESH_H = 24            # un bilet terminat se anunță cel mult o zi mai târziu
NEW_H = 6
NEW_VALUE = 0.90        # bilet apărut după planul de dimineață: se anunță doar unul bun
ONE_LEFT_ODDS = 10.0
PYRAMIDS = ("p120", "psa")
MAX_ITEMS = 40


def _odds(x: float) -> str:
    return f"{x:,.0f}".replace(",", ".") if x >= 100 else f"{x:.2f}".replace(".", ",")


def _lei(x: float) -> str:
    return "1 leu" if x == 1 else f"{x:g}".replace(".", ",") + " lei"


def _n(n: int, one: str, many: str) -> str:
    return f"1 {one}" if n == 1 else f"{n} {many}"


def name(t: Dict[str, Any]) -> str:
    """Numele scurt al biletului, ca în aplicație."""
    k, target = t.get("kind"), int(t.get("target_odds") or 0)
    around = f"~{target:,}".replace(",", ".")
    if k == "acca_week":
        return {"w1": "Bilet pe 3 zile", "w3": "Bilet big win"}.get(t.get("variant"), "Bilet pe 7 zile")
    if k == "claude":
        return "Claude pe 7 zile" if t.get("variant") == "week" else f"Claude {around}"
    if k == "pyramid":
        return t.get("variant_label") or "Piramida"
    base = {"acca_super": "Robot", "acca_r2": "Robot 2", "acca_sa": "SuperAvantaj", "acca_corners": "Cornere", "muse": "Muse"}.get(k, "Bilet")
    return f"{base} {around}"


def _legs(t: Dict[str, Any]) -> List[str]:
    return [f"{l['home']} – {l['away']}: {l['label']} @{_odds(l['odds'] or 0)}" for l in t["legs"]]


def doc(conn: sqlite3.Connection, plan: Dict[str, Any], now: Optional[datetime] = None) -> Dict[str, Any]:
    from betpredict.publish.outputs import ticket_json

    now = now or datetime.now(timezone.utc)
    iso = lambda d: canon_utc(d.isoformat())  # noqa: E731
    t0, items = iso(now), []

    def add(id_: str, ch: str, title: str, text: str, url: str, until: str, lines: Optional[List[str]] = None) -> None:
        if until > t0:
            items.append({"id": id_, "ch": ch, "title": title, "text": text, "url": url, "until": until, **({"lines": lines} if lines else {})})

    today, planned = plan.get("today"), {x["id"] for d in plan.get("days") or [] for x in d["tickets"]}
    if today is not None:
        if today:
            add(f"plan-{plan['day']}", "daily", f"Ce joc azi: {_n(len(today), 'bilet', 'bilete')}, {_lei(sum(x['lei'] for x in today))}",
                "Alese după valoarea la 1 leu, fără meciuri comune.", "#/bilete?fila=top", min(x["first_kick"] for x in today),
                [f"{name(x)} · cota {_odds(x['odds'])} · {_lei(x['lei'])}" for x in today])
        else:
            noon = datetime.fromisoformat(f"{plan['day']}T14:00:00+00:00")
            add(f"plan-{plan['day']}", "daily", "Azi mai bine sari peste", "Niciun bilet nu trece de pragul de valoare. Banii rămân pentru altă zi.",
                "#/bilete?fila=top", iso(noon))

    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    q = ",".join("?" * len(KINDS))
    fresh = iso(now - timedelta(hours=FRESH_H))
    stop = lambda at: iso(datetime.fromisoformat(canon_utc(at).replace("Z", "+00:00")) + timedelta(hours=FRESH_H))  # noqa: E731
    done = cur.execute(f"""SELECT * FROM ticket WHERE status IN ('won','lost','partial') AND settled_at IS NOT NULL AND settled_at>=?
                           AND (kind IN ({q}) OR kind='pyramid' AND variant IN ({','.join('?' * len(PYRAMIDS))})) ORDER BY settled_at DESC""",
                       (fresh, *KINDS, *PYRAMIDS)).fetchall()
    for r in done:
        if r["variant"] == "r43" or r["status"] != "won" and r["id"] not in planned:
            continue  # pierdute: doar cele din „Ce joc azi”, altfel ar fi peste zece pe zi
        t = ticket_json(conn, r, with_reasons=False)
        o = t.get("settled_odds") or t["total_odds"] or 0
        url = "#/piramida" if r["kind"] == "pyramid" else "#/bilete?fila=istoric"
        if r["status"] == "won":
            add(f"won-{r['id']}", "tickets_won", f"Bilet câștigat: {name(t)}", f"Cota {_odds(o)}, {_n(t['legs_count'], 'meci', 'meciuri')}.", url, stop(r["settled_at"]))
        else:
            miss = next((l for l in t["legs"] if l["result"] == "lost"), None)
            add(f"lost-{r['id']}", "tickets_lost", f"Bilet pierdut: {name(t)}",
                f"Cota {_odds(o)}." + (f" A căzut {miss['home']} – {miss['away']} ({miss['label']})." if miss else ""), url, stop(r["settled_at"]))

    for r in cur.execute(f"""SELECT * FROM ticket WHERE status='pending' AND COALESCE(variant,'')!='r43' AND (kind IN ({q}) OR kind='pyramid' AND variant IN ({','.join('?' * len(PYRAMIDS))}))
                             AND created_by IN ('robot','claude','muse') ORDER BY id DESC""", (*KINDS, *PYRAMIDS)).fetchall():
        t = ticket_json(conn, r, with_reasons=False)
        legs, open_ = t["legs"], [l for l in t["legs"] if not l["result"]]
        if not legs or any(l["result"] == "lost" for l in legs) or any(not l["kickoff_utc"] for l in open_):
            continue
        if r["kind"] == "pyramid":
            if len(open_) == len(legs):
                add(f"pyr-{r['id']}", "pyramid", f"{name(t)}: cota {_odds(t['total_odds'])}", "\n".join(_legs(t)), "#/piramida", first_kick(t), None)
        elif len(legs) >= 3 and len(open_) == 1 and (t["total_odds"] or 0) >= ONE_LEFT_ODDS:
            l = open_[0]
            end = iso(datetime.fromisoformat(canon_utc(l["kickoff_utc"]).replace("Z", "+00:00")) + timedelta(minutes=100))
            add(f"one-{r['id']}", "tickets_won", f"Mai lipsește un meci: {name(t)}, cota {_odds(t['total_odds'])}",
                f"Rămâne {l['home']} – {l['away']}: {l['label']}. Vezi pe Superbet dacă ai cash-out.", "#/bilete", end)
        elif today is not None and r["id"] not in planned and len(open_) == len(legs) and canon_utc(r["created_at"]) >= iso(now - timedelta(hours=NEW_H)):
            v = value(t)
            if v is not None and v >= NEW_VALUE and canon_utc(r["created_at"]) > canon_utc(plan["saved_at"]):
                add(f"new-{r['id']}", "tickets_new", f"Bilet nou: {name(t)}, cota {_odds(t['total_odds'])}",
                    f"{_n(len(legs), 'meci', 'meciuri')}. 1 leu valorează {_odds(v)}.", "#/bilete", first_kick(t))
    return {"schema": "betpredict.notify.v1", "generated_at": t0, "items": items[:MAX_ITEMS]}
