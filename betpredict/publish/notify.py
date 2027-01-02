"""api/notify.json — anunțurile pentru telefon, gata scrise (28.12.2026).

Până acum aplicația Android descărca tot istoricul de bilete și hotăra singură ce anunță, după feluri de bilete scoase între timp: de la cele
de acum nu mai anunța nimic. Acum serverul scrie anunțurile, iar aplicația doar arată ce n-a mai arătat: ``ch`` = comutatorul din Setări,
``until`` = cât timp are rost. Un fel nou de anunț nu mai cere o versiune nouă a aplicației.

30.12: anunțurile țin cont de „Câte bilete vrei” din Setări. Alegerea stă doar în telefon, deci serverul trimite treapta biletului (``tier``)
și biletele cu care își împarte locurile (``group``), iar telefonul hotărăște (``Choice.java``), cu aceeași regulă ca ``frontend/src/lib/counts.ts``.
„Ce joc azi” e de la 1.01.2027 o listă fixă: nu ține cont de trepte. Telefonul reface planul din ``pool`` când ai limitat ceva, deci ``pool``
e chiar lista, cu câte un loc (``slot``) pentru fiecare bilet și fără meciuri (``m``), altfel ar sări biletele cu un meci comun.

2.01.2027: Alin joacă lista, deci câștigurile și „mai lipsește un meci” ale biletelor din afara ei poartă ``other`` și ``tid``: telefonul
le arată doar dacă biletul e pus de el."""
from __future__ import annotations

import json
import re
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Mapping, Optional

from betpredict.publish.day_plan import KINDS, first_kick, morning, value
from betpredict.timeutil import RO_TZ, canon_utc

FRESH_H = 24            # un bilet terminat se anunță cel mult o zi mai târziu
NEW_H = 6
NEW_VALUE = 0.90        # bilet apărut după planul de dimineață: se anunță doar unul bun
ONE_LEFT_ODDS = 10.0
PYRAMIDS = ("p120", "psa")
MAX_ITEMS = 40
# treptele din Setări → „Câte bilete vrei”: True = se numără pe zi, False = câte stau în joc deodată (la fel ca în counts.ts)
TIERS = {"acca_super:s10": True, "acca_super:s50": True, "acca_super:s100": False, "acca_super:s500": False,
         "acca_corners:10": True, "acca_corners:50": True, "acca_corners:100": False, "acca_corners:500": False,
         "acca_sa:sa10": True, "acca_sa:sa50": False, "acca_sa:sa100": False, "acca_sa:sa400": False,
         "acca_week:w1": False, "acca_week:w2": False, "acca_week:w3": False, "acca_week:w4": False, "acca_week:w5": False,
         "claude:e10": True, "claude:e100": True, "claude:e500": True, "claude:e1000": True, "claude:week": False,
         "muse:m10": True, "muse:m50": True, "muse:m100": True, "muse:m500": True,
         "acca_r2:r2_10": True, "acca_r2:r2_50": False, "acca_r2:r2_100": False}


def _trial(t: Mapping[str, Any]) -> bool:
    return bool(json.loads(t["notes"] or "{}").get("test")) and t["kind"] not in ("acca_sa", "acca_r2")


def tier(t: Mapping[str, Any]) -> Optional[str]:
    """Treapta din Setări; None = fără limită (piramide, variante în plus)."""
    kind, v = t["kind"], str(t["variant"] or "")
    if json.loads(t["notes"] or "{}").get("extra"):
        return None
    if kind in ("acca_super", "acca_corners") and re.fullmatch(r"s?1000+", v):
        v = "s500" if kind == "acca_super" else "500"
    return key if (key := f"{kind}:{v}") in TIERS else None


class Groups:
    """Pentru fiecare bilet, biletele cu care își împarte locurile treptei: cele din aceeași zi sau cele în joc în același timp."""

    def __init__(self, conn: sqlite3.Connection, now: str) -> None:
        cur = conn.cursor()
        cur.row_factory = sqlite3.Row
        since = (datetime.fromisoformat(now.replace("Z", "+00:00")) - timedelta(days=21)).date().isoformat()
        rows = cur.execute(f"""SELECT id, kind, variant, notes, day, status, created_at, settled_at,
                                      EXISTS (SELECT 1 FROM ticket_leg l WHERE l.ticket_id=ticket.id AND l.result='lost') AS lost
                               FROM ticket WHERE day>=? AND status!='replaced' AND kind IN ({','.join('?' * len(KINDS))}) ORDER BY id""", (since, *KINDS)).fetchall()
        self.now, self.rows, self.by = now, rows, {}
        for r in rows:
            if (k := tier(r)) and not _trial(r):
                self.by.setdefault(k, []).append(r)

    def of(self, r: Mapping[str, Any]) -> Dict[str, Any]:
        k = tier(r)
        if not k:
            return {}
        if _trial(r):  # biletele de probă nu ocupă locuri, dar nu se anunță pe o cotă limitată
            return {"tid": r["id"], "tier": k, "test": True}
        if TIERS[k]:
            ids = [x["id"] for x in self.by.get(k, []) if x["day"] == r["day"]]
        else:
            at = canon_utc(r["settled_at"]) if r["settled_at"] and r["status"] != "pending" else self.now
            ids = [x["id"] for x in self.by.get(k, []) if canon_utc(x["created_at"]) <= at
                   and (not x["lost"] if x["status"] == "pending" else bool(x["settled_at"]) and canon_utc(x["settled_at"]) >= at)]
        return {"tid": r["id"], "tier": k, "group": ids}


def _odds(x: float) -> str:
    return f"{x:,.0f}".replace(",", ".") if x >= 100 else f"{x:.2f}".replace(".", ",")


def _lei(x: float) -> str:
    return "1 leu" if x == 1 else f"{x:g}".replace(".", ",") + " lei"


def _by(at: str, now: datetime, what: str = "De pus") -> str:
    """„De pus până la 22:00”, ora României (cu ziua, când nu e azi)."""
    k = datetime.fromisoformat(at.replace("Z", "+00:00")).astimezone(RO_TZ)
    days = (k.date() - now.astimezone(RO_TZ).date()).days
    return f"{what} până {'' if days == 0 else 'mâine ' if days == 1 else f'pe {k.day}.{k.month:02d} '}la {k:%H:%M}."


def _n(n: int, one: str, many: str) -> str:
    return f"1 {one}" if n == 1 else f"{n} {many}"


def name(t: Dict[str, Any]) -> str:
    """Numele scurt al biletului, ca în aplicație."""
    k, target = t.get("kind"), int(t.get("target_odds") or 0)
    around = f"~{target:,}".replace(",", ".")
    if k == "acca_week":
        return {"w1": "Bilet pe 3 zile", "w3": "Big win 4.000+", "w4": "Big win 1.000+", "w5": "Big win SuperAvantaj"}.get(t.get("variant"), "Bilet pe 7 zile")
    if k == "claude":
        return "Claude pe 7 zile" if t.get("variant") == "week" else f"Claude {around}"
    if k == "pyramid":
        return t.get("variant_label") or "Piramida"
    base = {"acca_super": "Robot", "acca_r2": "Robot 2", "acca_sa": "SuperAvantaj", "acca_corners": "Cornere", "muse": "Muse"}.get(k, "Bilet")
    return f"{base} {around}"


def _label(l: Dict[str, Any]) -> str:
    """Combinațiile vin ca „bb A; B|A; B”: pe telefon rămâne „A + B”."""
    return re.sub(r"^bb ", "", str(l["label"]).split("|")[0]).replace("; ", " + ")


def _plan_line(t: Dict[str, Any], odds: float, lei: float) -> str:
    return f"{name(t)} · cota {_odds(odds)} · {_lei(lei)}"


def _legs(t: Dict[str, Any]) -> List[str]:
    return [f"{l['home']} – {l['away']}: {_label(l)} @{_odds(l['odds'] or 0)}" for l in t["legs"]]


def doc(conn: sqlite3.Connection, plan: Dict[str, Any], now: Optional[datetime] = None, promo: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    from betpredict.publish.outputs import ticket_json

    now = now or datetime.now(timezone.utc)
    iso = lambda d: canon_utc(d.isoformat())  # noqa: E731
    t0, items = iso(now), []

    def add(id_: str, ch: str, title: str, text: str, url: str, until: str, lines: Optional[List[str]] = None,
            more: Optional[Dict[str, Any]] = None) -> None:
        if until > t0:
            items.append({"id": id_, "ch": ch, "title": title, "text": text, "url": url, "until": until, **({"lines": lines} if lines else {}), **(more or {})})

    today, planned = plan.get("today"), {x["id"] for d in plan.get("days") or [] for x in d["tickets"]}
    groups = Groups(conn, t0)
    who = lambda r: {**({} if r["id"] in planned else {"other": True}), "tid": r["id"], **groups.of(r)}  # noqa: E731
    if today is not None:
        # un anunț pentru lista de dimineață și câte unul pentru fiecare completare; biletele începute ies din el, restul rămân de pus
        batches: Dict[str, List[Dict[str, Any]]] = {}
        for x in today:
            batches.setdefault(canon_utc(x["added_at"]) if canon_utc(x["added_at"]) > canon_utc(plan["saved_at"]) else "", []).append(x)
        for at, xs in batches.items():
            left = [x for x in xs if x["first_kick"] > t0]
            if not left:
                continue
            lines, lei, until = [_plan_line(x, x["odds"], x["lei"]) for x in left], sum(x["lei"] for x in left), max(x["first_kick"] for x in left)
            id_ = f"add-{max(x['id'] for x in xs)}" if at else f"plan-{plan['day']}"
            if at and len(left) == 1:
                add(id_, "daily", f"Ce joc azi, încă un bilet: {name(left[0])}", f"Cota {_odds(left[0]['odds'])}, miză {_lei(lei)}. {_by(until, now)}", "#/bilete?fila=top", until)
                continue
            add(id_, "daily", f"Ce joc azi, încă {len(left)} bilete, {_lei(lei)}" if at else f"Ce joc azi: {_n(len(left), 'bilet', 'bilete')}, {_lei(lei)}",
                _by(min(x["first_kick"] for x in left), now, "Primul, de pus"), "#/bilete?fila=top", until, lines,
                None if at else {"left": lei, "slots": [1] * len(left), "pool": [{"line": s, "lei": x["lei"], "slot": i, "m": []} for i, (s, x) in enumerate(zip(lines, left))]})
        if not today and t0 >= morning(plan["day"]):  # noaptea e prea devreme: se mai pot face bilete până dimineață
            noon = datetime.fromisoformat(f"{plan['day']}T14:00:00+00:00")
            spent = plan.get("budget") and plan["budget"] - (plan.get("week_lei") or 0) < 2
            add(f"plan-{plan['day']}", "daily", "Azi nimic nou de jucat", f"Ai ajuns la cei {_lei(plan['budget'])} ai săptămânii. Lista pornește din nou luni." if spent
                else "Niciun bilet nou nu se potrivește în listă. Banii rămân pentru altă zi.",
                "#/bilete?fila=top", iso(noon))

    if promo and promo.get("now"):  # promoția SuperLiga: o dată când e gata biletul etapei și o dată când vine pariul gratuit
        x, t = promo["now"], promo["now"]["ticket"]
        if t["status"] == "pending":
            until = min(canon_utc(l["kickoff_utc"]) for l in t["legs"])
            head, text = ((f"Promoția SuperLiga, {x['round']}: alt bilet", "Cel vechi nu mai e bun pentru promoție. Dacă l-ai pus deja, nu mai pune altul: contează doar primul.") if x.get("replaces")
                          else (f"Promoția SuperLiga, {x['round']}: biletul e gata", "Întâi activezi promoția în contul Superbet."))
            add(f"promo-{t['id']}", "daily", head, f"{promo['stake']} lei la cota {_odds(t['total_odds'])}. {text} {_by(until, now)}", "#/bilete?fila=top", until)
    if promo and promo.get("free_bet"):
        f = promo["free_bet"]
        add(f"promo-free-{f['id']}", "daily", f"Ai primit {promo['free']} de lei Pariu Gratuit?",
            "Dacă ai pus biletul promoției, îl poți juca 7 zile. Vezi în aplicație pe ce.", "#/bilete?fila=top", f["until"])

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
            add(f"won-{r['id']}", "tickets_won", f"Bilet câștigat: {name(t)}", f"Cota {_odds(o)}, {_n(t['legs_count'], 'meci', 'meciuri')}.", url, stop(r["settled_at"]), more=who(r))
        else:
            miss = next((l for l in t["legs"] if l["result"] == "lost"), None)
            add(f"lost-{r['id']}", "tickets_lost", f"Bilet pierdut: {name(t)}",
                f"Cota {_odds(o)}." + (f" A căzut {miss['home']} – {miss['away']} ({_label(miss)})." if miss else ""), url, stop(r["settled_at"]),
                more=groups.of(r))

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
                f"Rămâne {l['home']} – {l['away']}: {_label(l)}. Vezi pe Superbet dacă ai cash-out.", "#/bilete", end, more=who(r))
        elif today is not None and r["id"] not in planned and len(open_) == len(legs) and canon_utc(r["created_at"]) >= iso(now - timedelta(hours=NEW_H)):
            v = value(t)
            if v is not None and v >= NEW_VALUE and canon_utc(r["created_at"]) > max(canon_utc(plan["saved_at"]), morning(plan["day"])):
                add(f"new-{r['id']}", "tickets_new", f"Bilet nou: {name(t)}, cota {_odds(t['total_odds'])}",
                    f"{_n(len(legs), 'meci', 'meciuri')}. {_by(first_kick(t), now)}", "#/bilete", first_kick(t), more=groups.of(r))
    return {"schema": "betpredict.notify.v1", "generated_at": t0, "items": items[:MAX_ITEMS]}
