"""Bilete din combinația Superbet „peste 0.5 goluri + peste 6.5/7.5 cornere”, publicate la Bilete (rubrica Cornere).

5 bilete în joc (până la 7 când oferta e bogată), praguri 100 / 500 / 1.000 / 5.000 / 10.000.
Un bilet în joc nu se mai schimbă; când se termină, la următoarea rulare vine altul.
Dacă bazinul nu ajunge, se publică mai puține bilete, nu copii.
"""

from __future__ import annotations

import json
import random
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from betpredict.builder.calea100 import bonus_on
from betpredict.store import repo

KIND = "acca_corners"
MAX_N = 15
SHARE = 5
SHORT_N, SHORT_TARGET, SHORT_LEGS = 3, 10.0, (5, 9)  # biletele zilei: cotă ~10, nu 3-4
_TARGET = {"500": 500.0, "1000": 1000.0, "10000": 10000.0}
# Cele mai grele întâi, ca să prindă cota din cât mai puține meciuri și să lase restul altora.
_RECIPES = (
    ("10000", "1000", "500", "500"),
    ("10000", "1000", "500"),
    ("10000", "500", "500"),
    ("10000", "1000"),
    ("10000", "500"),
    ("1000", "1000", "500", "500"),
    ("1000", "1000", "500"),
    ("1000", "500", "500"),
    ("1000", "1000"),
    ("1000", "500"),
    ("10000",),
    ("500", "500", "500"),
    ("500", "500"),
    ("500",),
)


def _corner(label: str, raw: str) -> bool:
    return "corner" in f"{label} {raw}".lower()


_COMBO = re.compile(r"peste 0\.5 goluri; peste (6\.5|7\.5) cornere")
# 2.01.2027 (aprobat de Alin): biletele de ~10 se fac întâi din „Sub 4.5/5.5 goluri; Peste 0.5 goluri; Peste 5.5/6.5 cornere”, la fiecare meci
# linia cu cota cea mai apropiată de 1,35. Pe 1.303 meciuri (13.11–1.01, ultimele 211 nevăzute la căutare) 1 leu a întors 0,989 ± 0,017,
# față de ~0,97 la „0.5 + 7.5”. Cota e sub pragul SuperBonusului, deci nu se folosește pe biletele mari. Bilete refăcute zi cu zi:
# întâi pariul ăsta, apoi cel vechi → ies 9,1%, față de 7,8% doar cu cel vechi; diferența nu e încă dovedită (erori de ±0,2 la 1 leu).
_BAND = re.compile(r"sub [45]\.5 goluri; peste 0\.5 goluri; peste [567]\.5 cornere")
BAND_ODDS, BAND_NEAR, BAND_LEGS, BAND_BACK = (1.30, 1.60), 1.35, (5, 9), 0.98


def _norm(label: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (label or "").lower().replace(",", ".").strip())


def offer_combo_rows(conn, lo: str, hi: str, price_lo: float = 1.25, price_hi: float = 2.20,
                     combo: "re.Pattern[str]" = _COMBO, back: float = 1 / 1.04) -> List[Dict[str, Any]]:
    """Combinația gata făcută din oferta Superbet: „Peste 0.5 goluri; Peste 7.5 (sau 6.5) cornere”.

    Sugestiile Bet Builder (bb_suggestion) o au doar la câteva meciuri (17.11: 5), oferta citită la mult mai multe (26).
    Aceleași câmpuri ca rândurile din bb_suggestion. Șansa e cea din preț (1 / cotă, cu ~4% marjă): fără avantaj inventat."""
    from betpredict.ingest.superbet import SB_LIVE

    try:
        rows = conn.execute(
            """SELECT o.match_id, o.market_name, o.outcome, MAX(o.price) AS price,
                      m.kickoff_utc, m.home_name, m.away_name, m.league_id, l.name AS league
               FROM sb_offer o """ + SB_LIVE + """ JOIN match m ON m.id = o.match_id LEFT JOIN league l ON l.id = m.league_id
               WHERE m.kickoff_utc>? AND m.kickoff_utc<? AND o.price>=? AND o.price<=?
                 AND lower(o.market_name) LIKE '%gol%' AND lower(o.market_name) LIKE '%cornere%'
               GROUP BY o.match_id, o.market_name, o.outcome""",
            (lo, hi, price_lo, price_hi)).fetchall()
    except Exception:  # noqa: BLE001 — fără ofertă citită
        return []
    out = []
    for r in rows:
        name, outcome = r["market_name"] or "", r["outcome"] or ""
        text = name if name.strip().lower() == outcome.strip().lower() else f"{name} {outcome}"
        t = re.sub(r"\s+", " ", text.lower().replace(",", ".").strip())
        if not combo.fullmatch(t):
            continue
        price = float(r["price"])
        out.append({"match_id": r["match_id"], "label": text, "p_joint": round(back / price, 4), "sb_price": price,
                    "legs_json": json.dumps({"superbet": {"market": name, "outcome": outcome}}, ensure_ascii=False),
                    "kickoff_utc": r["kickoff_utc"], "home_name": r["home_name"], "away_name": r["away_name"],
                    "league_id": r["league_id"], "league": r["league"], "from_offer": True})
    return out


def _pool(conn, now: str, hi: float, until: str) -> List[Dict[str, Any]]:
    rows = conn.execute(
        """SELECT b.match_id, b.label, b.p_joint, b.sb_price, b.legs_json, m.kickoff_utc
           FROM bb_suggestion b JOIN match m ON m.id = b.match_id
           WHERE b.source='superbet' AND b.sb_price>=1.30 AND b.sb_price<=?
             AND b.result IS NULL AND m.kickoff_utc>? AND m.kickoff_utc<?""",
        (hi, now, until)).fetchall()
    rows = [r for r in rows if _COMBO.fullmatch(_norm(r["label"]))]
    seen = {r["match_id"] for r in rows}  # un meci cu altă combinație în sugestii ia combinația bună din ofertă
    rows = list(rows) + [r for r in offer_combo_rows(conn, now, until, 1.30, hi) if r["match_id"] not in seen]
    from betpredict.ingest.corners import blind_leagues

    try:
        at = datetime.fromisoformat((now or "").replace("Z", "+00:00"))
        at = at if at.tzinfo else at.replace(tzinfo=timezone.utc)
    except ValueError:
        at = None
    no_corners = blind_leagues(conn, at)
    league_of: Dict[int, Any] = {}
    # liga fiecărui meci: ligile fără cornere în BSD ies (selecția n-ar mai putea fi decontată și ar ține biletul în
    # așteptare), ligile secunde au o preferință mică la ordine (vezi super_tickets.SECOND_DIV)
    ids = list({r["match_id"] for r in rows})
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        league_of.update(conn.execute(f"SELECT id, league_id FROM match WHERE id IN ({','.join('?' * len(chunk))})", chunk).fetchall())
    from betpredict.builder.super_tickets import RULES_OFF, SECOND_DIV
    best: Dict[int, Dict[str, Any]] = {}
    for r in rows:
        if league_of.get(r["match_id"]) in no_corners:
            continue
        raw = r["legs_json"] or ""
        if not _corner(r["label"] or "", raw):
            continue
        try:
            sb = (json.loads(raw).get("superbet") or {})
        except ValueError:
            continue
        if not sb.get("market") or not sb.get("outcome"):
            continue
        l = _norm(r["label"])
        # Doar „Peste 0.5 goluri; Peste 6.5/7.5 cornere”. Audit 25.11 (închideri Superbet 13–24.11, la 1.25–2.20):
        # „Peste 1.5 goluri; Peste 7.5 cornere” −16% (241 meciuri, 90%: −24%..−8%), negativ în ambele jumătăți (−17%, −15%);
        # „Peste 1.5 goluri; Peste 6.5 cornere” −18% (70). „0.5 goluri + 7.5 cornere” −1% (287). Combinațiile „Sub … cornere” nu țin
        # de biletul de cornere peste. Pe biletele de cornere de la 19.11 intraseră 24 de selecții cu 1.5 goluri și 5 cu „Sub”.
        if not _COMBO.fullmatch(l):
            continue
        tier = 0 if "7.5 cornere" in l else 1
        cur = best.get(r["match_id"])
        if cur is None or tier < cur["tier"] or (tier == cur["tier"] and abs(r["sb_price"] - 1.50) < abs(cur["odds"] - 1.50)):
            best[r["match_id"]] = {
                "match_id": r["match_id"], "label": r["label"], "p": r["p_joint"], "odds": r["sb_price"],
                "kickoff": r["kickoff_utc"], "market": sb["market"], "outcome": sb["outcome"], "tier": tier,
                "pref": league_of.get(r["match_id"]) in SECOND_DIV and "corner2nd" not in RULES_OFF,
            }
    return list(best.values())


def _band_pool(conn, now: str, until: str) -> List[Dict[str, Any]]:
    """„Sub X goluri; Peste 0.5 goluri; Peste Y cornere”, câte o linie pe meci (``_BAND``), doar din ligile unde se pot deconta cornerele."""
    from betpredict.ingest.corners import blind_leagues

    no_corners = blind_leagues(conn, datetime.fromisoformat(now[:19]).replace(tzinfo=timezone.utc))
    best: Dict[int, Dict[str, Any]] = {}
    for r in sorted(offer_combo_rows(conn, now, until, *BAND_ODDS, combo=_BAND, back=BAND_BACK), key=lambda r: (abs(r["sb_price"] - BAND_NEAR), r["label"])):
        if r["league_id"] in no_corners or r["match_id"] in best:
            continue
        sb = json.loads(r["legs_json"])["superbet"]
        best[r["match_id"]] = {"match_id": r["match_id"], "label": r["label"], "p": r["p_joint"], "odds": r["sb_price"], "kickoff": r["kickoff_utc"],
                               "market": sb["market"], "outcome": sb["outcome"], "tier": 0, "pref": False, "band": True}
    return list(best.values())


def _take(pool: List[Dict[str, Any]], uses: Dict[int, int], made: List[List[Dict[str, Any]]],
          n: int, use_cap: int, share: int, rng: random.Random) -> Optional[List[Dict[str, Any]]]:
    order = pool[:]
    rng.shuffle(order)
    # 10.12: „0.5 goluri + 6.5 cornere” doar după ce se termină meciurile cu 7.5: pe biletele de cornere −16% (368 selecții),
    # în arhiva Superbet −7.7% (227), față de 7.5: −4.7% (2.890) și −6.7% (314)
    order.sort(key=lambda c: (c.get("tier", 0), uses.get(c["match_id"], 0), c["kickoff"]))
    take: List[Dict[str, Any]] = []
    for c in order:
        if uses.get(c["match_id"], 0) >= use_cap:
            continue
        ids = {x["match_id"] for x in take}
        ids.add(c["match_id"])
        if any(sum(x["match_id"] in ids for x in prev) > share for prev in made):
            continue
        take.append(c)
        if len(take) >= n:
            break
    return take if len(take) >= n else None


def _take_to(pool: List[Dict[str, Any]], uses: Dict[int, int], made: List[List[Dict[str, Any]]], target: float,
             rng: random.Random) -> Optional[List[Dict[str, Any]]]:
    """Selecții pe meciuri nefolosite până se strânge cota țintă (cel mult SHORT_LEGS[1] meciuri)."""
    order = [c for c in pool if not uses.get(c["match_id"])]
    rng.shuffle(order)
    order.sort(key=lambda c: (c.get("tier", 0), c["kickoff"]))
    take: List[Dict[str, Any]] = []
    for c in order:
        if any(x["match_id"] == c["match_id"] for x in take) or _prod(take) * c["odds"] > target * 2:
            continue
        take.append(c)
        if _prod(take) >= target and len(take) >= SHORT_LEGS[0]:
            return take
        if len(take) >= SHORT_LEGS[1]:
            break
    return None


def _prod(legs: List[Dict[str, Any]]) -> float:
    p = 1.0
    for c in legs:
        p *= c["odds"]
    return p


def _ids(legs: List[Dict[str, Any]]) -> set:
    return {c["match_id"] for c in legs}


def _min_legs(free: List[Dict[str, Any]], anchors: List[Dict[str, Any]], target: float) -> Optional[List[Dict[str, Any]]]:
    """Cât mai puține meciuri noi, cotele mari întâi. Ancorele, cele sigure, se adaugă doar dacă nu ajunge cota."""
    ex = sorted(free, key=lambda c: (-c["odds"], c["kickoff"], c["match_id"]))
    for k in range(0, len(ex) + 1):
        chosen = ex[:k]
        prod = _prod(chosen) if chosen else 1.0
        if len(chosen) >= 8 and prod >= target:
            return chosen
        for a in anchors:
            chosen = chosen + [a]
            prod *= a["odds"]
            if len(chosen) >= 8 and prod >= target:
                return chosen
    return None


def _try_recipe(exclusive: List[Dict[str, Any]], anchors: List[Dict[str, Any]], recipe: Tuple[str, ...]) -> Optional[List[tuple]]:
    anchor_ids = _ids(anchors)
    free = list(exclusive)
    made: List[List[Dict[str, Any]]] = []
    plan: List[tuple] = []
    for shape in sorted(recipe, key=lambda s: -_TARGET[s]):
        legs = _min_legs(free, anchors, _TARGET[shape])
        if not legs or _prod(legs) < _TARGET[shape]:
            return None
        ids = _ids(legs)
        if any(len(ids & _ids(prev)) > SHARE for prev in made):
            return None
        free = [c for c in free if c["match_id"] not in (ids - anchor_ids)]
        made.append(legs)
        plan.append((shape, legs))
    return plan


def _big_plan(pool: List[Dict[str, Any]]) -> List[tuple]:
    """Alege rețeta care acoperă cele mai multe praguri, apoi cele mai multe bilete, fără mai mult de 5 meciuri comune."""
    if len(pool) < 8:
        return []
    anchors = sorted(pool, key=lambda c: (-(c["p"] or 0), -c["odds"], c["match_id"]))[:SHARE]
    anchor_ids = _ids(anchors)
    exclusive = [c for c in pool if c["match_id"] not in anchor_ids]
    best: List[tuple] = []
    best_key = (-1, -1, -1)
    for recipe in _RECIPES:
        plan = _try_recipe(exclusive, anchors, recipe)
        if not plan:
            continue
        bands = len({s for s, _ in plan})
        key = (bands, len(plan), sum(_TARGET[s] for s, _ in plan))
        if key > best_key:
            best, best_key = plan, key
    return best


def _best_plan(pool: List[Dict[str, Any]], short_until: Optional[str] = None) -> List[tuple]:
    # biletele de ~10: doar meciurile zilei (se încheie azi: piramidă cu reinvestire); cele mari au toată fereastra
    short_pool = [c for c in pool if not short_until or (c["kickoff"] or "") < short_until]
    best: List[tuple] = []
    for seed in range(24):
        rng = random.Random(seed)
        plan: List[tuple] = []
        made: List[List[Dict[str, Any]]] = []
        uses: Dict[int, int] = {}
        for _ in range(SHORT_N):  # 3 bilete de ~10, fără meciuri comune între ele
            legs = _take_to(short_pool, uses, made, SHORT_TARGET, rng)
            if not legs:
                break
            plan.append(("10", legs))
            made.append(legs)
            for c in legs:
                uses[c["match_id"]] = uses.get(c["match_id"], 0) + 1
        if (len(plan), -sum(abs(_prod(l) - SHORT_TARGET) for _, l in plan)) > (
                len(best), -sum(abs(_prod(l) - SHORT_TARGET) for _, l in best)):
            best = plan

    return (best + _big_plan(pool))[:MAX_N]


def _fp(shape: str, legs: List[Dict[str, Any]]) -> str:
    return shape + ":" + ",".join(str(c["match_id"]) for c in sorted(legs, key=lambda c: c["match_id"]))


def _copy(shape: str, n: int, total: float, band: bool = False) -> Tuple[str, str, str]:
    if shape in ("10", "50"):
        when = "meciurile de azi" if shape == "10" else "meciurile următoarelor 48 de ore"
        return (f"Cornere ~{shape} · cotă {total:.0f} · {n} meciuri",
                f"{n} selecții {'între 1 și 4–5 goluri, plus cornere,' if band else '0.5 goluri + cornere'} din {when}, cotă {total:.1f}. Unul din biletele de ~{shape} ale zilei.",
                f"Biletele de ~{shape} ale zilei au cel mult {DAY_SHARE} meciuri în comun între ele.")
    if shape == "4":
        return ("Cornere · 4 meciuri",
                "Patru cornere. Asta se joacă, 3 lei. Șansa e cam 30%, dacă fiecare selecție intră ca în istoric.",
                "Biletele de 4 nu au meciuri în comun. O ratare doboară unul singur.")
    if shape == "6":
        return ("Cornere · 6 meciuri",
                "Șase cornere. Tot de jucat, 3 lei. Intră cam o dată din șase.",
                "Are cel mult 2 meciuri la fel cu un bilet de 4.")
    return (f"Cornere {shape}+ · cotă {round(total)}",
            f"{n} selecții „peste 0.5 goluri + cornere”, cotă reală {round(total)}. 2 lei, rar. Cota vine din înmulțirea selecțiilor de 1,42–1,90, nu din meciuri slabe.",
            f"Un meci e pe cel mult {USE_CAP} bilete de cornere în joc; două bilete au cel mult {SHARE_MAX} meciuri în comun.")


# Biletele de cornere în joc (cerut 21.11): 5 în joc, până la 7 când oferta e bogată; un bilet nou doar când se termină unul.
# Praguri ca la biletele lungi: 100, 500, 1.000, 5.000, 10.000 — întâi cele care lipsesc din joc.
# 26.11 (cerut): componența fixă în joc: 2 × 100+, 1 × 500+, 1 × 1.000+, 1 × 10.000+; plus setul „variante în plus” (buton în aplicație)
# 28.12 (cerut): doar două bilete mari, 100+ și 500+, iar subcategoria „Test” de la cornere nu mai face bilete. În ultimele 30 de
# zile s-au terminat 232 de bilete mari, niciunul câștigat (de așteptat 0,5). Cele în joc rămân până se termină.
# 28.12 seara (aprobat de Alin): fără bilete noi de la ~50 în sus. 1 leu valora 0,54 la ~50 și 0,48 la 100+: cornerele n-au ofertă
# care să acopere marja, iar selecțiile multe o adună. Rămân cele de ~10; cele în joc se termină normal.
# 30.12 (cerut de Alin, știind cifrele de mai sus): înapoi, cu aceeași componență ca la Robot: ~10, ~50, 2 × 100+, 1 × 500+.
COMP: Dict[str, int] = {"100": 2, "500": 1}
EXTRA_COMP: Dict[str, int] = {}  # 10.12 (cerut): fără variante în plus noi; cele în joc rămân până se termină
TEST_COMP: Dict[str, int] = {}  # 13.12–28.12: subcategoria „Test” (100+, ~15 în joc, notes.test), oprită
# 10.12 (cerut): ca la Robot, biletele zilei: până la 2 de ~10 (doar meciurile de azi) și până la 3 de ~50 (următoarele
# 48 de ore). Se numără pe zi; unul pierdut nu se înlocuiește în aceeași zi. Între ele, cel mult DAY_SHARE meciuri comune.
DAILY_COMP = {"10": 4, "50": 3}  # 30.12 (cerut): ca la Robot, până la 4 de ~10 și până la 3 de ~50 pe zi
REGEN_KEY = "corners.regen.1012"
DAY_HOURS = {"50": 48}
DAY_SHARE = 2
DAY_USE_CAP = 2
ACTIVE = 5
ACTIVE_MAX = 7
PREVIEW_KEY = "corners.preview.2511"  # o singură dată: bilete de cornere cu regulile din 25.11, lângă cele vechi
RICH_POOL = 60          # câte meciuri cu combinația în ofertă fac o zi „bogată”
PER_EXTRA = 15          # un bilet în plus doar dacă rămân ~15 meciuri nefolosite pe celelalte bilete
CYCLE = ("100", "500", "1000", "5000", "10000")
TIER_LEGS = {"10": (5, 8), "50": (9, 12), "100": (10, 15), "500": (13, 19), "1000": (15, 21), "5000": (18, 25), "10000": (20, 27)}
TIER_TARGET = {"10": 10.0, "50": 50.0, "100": 100.0, "500": 500.0, "1000": 1000.0, "5000": 5000.0, "10000": 10000.0}
LEG_MIN = 1.42          # sub 1.40 selecția nu intră la SuperBonus (regulament, 28.12); puțină rezervă dacă scade cota
# Biletul de ~10: întâi doar selecții de la LEG_MIN (toate prind SuperBonusul: 1 leu valorează ~0,74, față de ~0,66 cu selecții de
# 1,35); dacă ziua nu are destule meciuri, și de la 1,35. Socotit pe 2.000 de meciuri la cotele de închidere, 28.12.
LEG_MIN_10 = 1.35
LEGS_10_BONUS = (4, 7)
# Cele de la ~50 în sus: la fel, întâi de la LEG_MIN; dacă nu ajung meciurile, și de la 1,40 fix (pragul SuperBonusului).
LEG_MIN_BIG = 1.40
LEG_MAX = 1.90
USE_CAP = 2             # un meci pe cel mult 2 bilete de cornere în joc
SHARE_MAX = 6           # două bilete au cel mult 6 meciuri în comun
SPAN_C = 2.0            # cota biletului: între țintă și de 2 ori ținta
HORIZON_D = 7
# Ligile secunde: „0.5 goluri + 7.5 cornere” +19% la închiderile Superbet 13–24.11 (42 de meciuri, pe plus în ambele
# jumătăți), restul −8% (92); arhiva: mai multe cornere decât spune cota de goluri în 6 din 7 sezoane. Doar la ordine
# (ca 2 puncte de șansă), șansa afișată rămâne cea din cotă.
PREF_2ND = 0.02


def _active(conn) -> List[Tuple[int, str, set, bool]]:
    out = []
    for r in conn.execute("SELECT id, variant, notes FROM ticket WHERE kind=? AND status='pending'", (KIND,)).fetchall():
        ms = {x[0] for x in conn.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (r[0],))}
        try:
            n = json.loads(r[2] or "{}")
        except ValueError:
            n = {}
        out.append((r[0], r[1], ms, "test" if n.get("test") else "extra" if n.get("extra") else ""))
    return out


def _build_to(pool: List[Dict[str, Any]], target: float, rng_legs: Tuple[int, int], uses: Dict[int, int],
              made: List[set], rng: random.Random, use_cap: int = USE_CAP, share: int = SHARE_MAX) -> Optional[List[Dict[str, Any]]]:
    """Selecții până la ținta biletului: întâi meciurile nefolosite, cele cu șansa cea mai mare (cu puțin noroc la ordine)."""
    order = pool[:]
    rng.shuffle(order)
    order.sort(key=lambda c: (uses.get(c["match_id"], 0), c.get("tier", 0), -round(((c["p"] or 0) + (PREF_2ND if c.get("pref") else 0.0)) * 20), not c.get("pref")))
    maxo = max((c["odds"] for c in pool), default=1.0)
    take: List[Dict[str, Any]] = []
    total = 1.0
    for c in order:
        if uses.get(c["match_id"], 0) >= use_cap:
            continue
        ids = _ids(take) | {c["match_id"]}
        if any(len(ids & m) > share for m in made):
            continue
        if total * c["odds"] > target * SPAN_C:
            continue
        if total * c["odds"] * maxo ** (rng_legs[1] - len(take) - 1) < target:
            continue
        take.append(c)
        total *= c["odds"]
        if total >= target and len(take) >= rng_legs[0]:
            return take
        if len(take) >= rng_legs[1]:
            return None
    return None


def _daily(conn, today: date) -> List[Tuple[int, str, set]]:
    """Biletele zilei (~10, ~50) făcute azi, oricum s-au terminat (nu se refac în aceeași zi)."""
    out = []
    for r in conn.execute("SELECT id, variant FROM ticket WHERE kind=? AND day=? AND status!='replaced' AND variant IN ({})".format(
            ",".join("?" * len(DAILY_COMP))), (KIND, today.isoformat(), *DAILY_COMP)).fetchall():
        out.append((r[0], r[1], {x[0] for x in conn.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (r[0],))}))
    return out


def build(conn, today: date, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Ține componența fixă a biletelor de cornere în joc (COMP) și setul „variante în plus” (EXTRA_COMP, notes.extra).
    Un bilet pierdut/terminat se înlocuiește la următoarea rulare cu unul pe aceeași țintă. Cele în joc nu se schimbă."""
    now = now or datetime.now(timezone.utc)
    if not repo.get_state(conn, REGEN_KEY):  # 10.12 (cerut, o singură dată): biletele mari neîncepute se refac
        from betpredict.builder.super_tickets import regen_big

        with conn:
            k = regen_big(conn, KIND, now.strftime("%Y-%m-%dT%H:%M:%SZ"), set(DAILY_COMP))
            repo.set_state(conn, REGEN_KEY, json.dumps({"at": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "replaced": k}))
    active = _active(conn)
    daily = _daily(conn, today)
    active = [a for a in active if a[1] not in DAILY_COMP]
    main = [a for a in active if not a[3]]
    extra = [a for a in active if a[3] == "extra"]
    testl = [a for a in active if a[3] == "test"]
    plan = [(v, "") for v, n in COMP.items() for _ in range(max(0, n - [a[1] for a in main].count(v)))]
    plan += [(v, "extra") for v, n in EXTRA_COMP.items() for _ in range(max(0, n - [a[1] for a in extra].count(v)))]
    plan += [(v, "test") for v, n in TEST_COMP.items() for _ in range(max(0, n - [a[1] for a in testl].count(v)))]
    plan_day = [v for v, n in DAILY_COMP.items() for _ in range(max(0, n - [d[1] for d in daily].count(v)))]
    if not plan and not plan_day:
        return {"skipped_existing": len(active) + len(daily)}
    lo = now.strftime("%Y-%m-%dT%H:%M:%S")
    until = (now + timedelta(days=HORIZON_D)).strftime("%Y-%m-%dT%H:%M:%S")
    pool10 = [c for c in _pool(conn, lo, LEG_MAX, until) if c["odds"] >= LEG_MIN_10]
    pool = [c for c in pool10 if c["odds"] >= LEG_MIN]
    pool_big = [c for c in pool10 if c["odds"] >= LEG_MIN_BIG]
    band = _band_pool(conn, lo, until) if "10" in plan_day else []
    uses_by: Dict[str, Dict[int, int]] = {"": {}, "extra": {}, "test": {}}
    made_by: Dict[str, List[set]] = {"": [], "extra": [], "test": []}
    for _, _, ms, bk in active:
        made_by[bk].append(ms)
        for m in ms:
            uses_by[bk][m] = uses_by[bk].get(m, 0) + 1
    free = len({c["match_id"] for c in pool} - set(uses_by[""]))
    # setul principal întâi, apoi variantele în plus; în fiecare, cele mai grele întâi
    plan.sort(key=lambda x: ({"": 0, "extra": 1, "test": 2}[x[1]], -TIER_TARGET[x[0]]))
    inserted = []
    created = repo.now_iso()
    from betpredict.builder import match_cap
    from betpredict.timeutil import ro_day_bounds_utc

    cap, cap10 = match_cap.load(conn, today, corners=True), match_cap.load(conn, today, small=True)  # cele de ~10 au limita lor
    seen = match_cap.everywhere(conn, today)
    fresh = lambda rows: match_cap.fresh_first(rows, seen, lambda c: c["match_id"])  # noqa: E731 – întâi meciurile care nu sunt pe alte bilete
    day_end = ro_day_bounds_utc(today)[1][:19]
    # biletele zilei: meciurile lor (pot fi și pe biletele lungi), cel mult DAY_SHARE comune între ele
    d_uses: Dict[int, int] = {}
    d_made: List[set] = []
    for _, v, ms in daily:
        if v in DAILY_COMP:
            d_made.append(ms)
            for m in ms:
                d_uses[m] = d_uses.get(m, 0) + 1
    from betpredict.builder import best_price as BP

    same = {v: {m for _, x, ms in daily if x == v for m in ms} for v in DAILY_COMP}  # biletele de aceeași mărime n-au meciuri comune
    try:  # 2.01.2027: întâi biletul din cele mai bine plătite pariuri cu cornere (best_price); regulile de mai jos doar dacă nu ajung meciurile
        priced = BP.pool(conn, now, HORIZON_D * 24, corners=True)
    except Exception as exc:  # noqa: BLE001
        print("cornere, cel mai bun preț:", exc)
        priced = []

    def by_price(rows, target: float, used) -> Optional[List[Dict[str, Any]]]:
        got = match_cap.pick_fresh([x for x in rows if x["match_id"] not in used], seen, lambda x: x["match_id"], lambda part: BP.choose(part, target), BP.value)
        return [{**x, "price": True} for x in got] if got else None

    with conn:
        for i, shape in enumerate(plan_day):
            until_d = (now + timedelta(hours=DAY_HOURS[shape])).strftime("%Y-%m-%dT%H:%M:%S") if shape in DAY_HOURS else day_end
            best_p = -1.0
            legs = by_price([x for x in (cap10 if shape == "10" else cap).keep(priced) if x["kickoff"][:19] <= until_d], TIER_TARGET[shape], same[shape])
            for src, rng_legs in [] if legs else ([(band, BAND_LEGS), (pool, LEGS_10_BONUS), (pool10, TIER_LEGS["10"])] if shape == "10" else [(pool, TIER_LEGS[shape]), (pool_big, TIER_LEGS[shape])]):
                day_rows = [c for c in (cap10 if shape == "10" else cap).keep(src) if c["kickoff"][:19] <= until_d]
                for dpool, seed in ((rows, k) for rows in fresh(day_rows) for k in range(12)):
                    if legs and not seed:
                        break
                    cand = _build_to(dpool, TIER_TARGET[shape], rng_legs, d_uses, d_made, random.Random(seed * 17 + i),
                                     DAY_USE_CAP, DAY_SHARE)
                    if not cand:
                        continue
                    p = 1.0
                    for c in cand:
                        p *= c["p"] or 0.0
                    if p > best_p:
                        legs, best_p = cand, p
                if legs:
                    break
            if not legs:
                continue
            for c in legs:
                d_uses[c["match_id"]] = d_uses.get(c["match_id"], 0) + 1
            d_made.append(_ids(legs))
            same[shape] |= _ids(legs)
            seen.update(_ids(legs))
            cap.add(_ids(legs))
            if shape == "10":
                cap10.add(_ids(legs))
            inserted.append({**_insert(conn, shape, legs, today, created), "extra": False})
        for i, (shape, bk) in enumerate(plan):
            uses, made = uses_by[bk], made_by[bk]
            legs = by_price(cap.keep(priced), TIER_TARGET[shape], uses)
            best_p = -1.0
            for src in () if legs else (pool, pool_big):
                for free_c, seed in ((rows, k) for rows in fresh(cap.keep(src)) for k in range(12)):
                    if legs and not seed:
                        break
                    cand = _build_to(free_c, TIER_TARGET[shape], TIER_LEGS[shape], uses, made, random.Random(seed * 31 + i))
                    if not cand:
                        continue
                    p = 1.0
                    for c in cand:
                        p *= c["p"] or 0.0
                    if p > best_p:
                        legs, best_p = cand, p
                if legs:
                    break
            if not legs:
                continue
            for c in legs:
                uses[c["match_id"]] = uses.get(c["match_id"], 0) + 1
            made.append(_ids(legs))
            if not bk:
                seen.update(_ids(legs))
            cap.add(_ids(legs))
            inserted.append({**_insert(conn, shape, legs, today, created, bk == "extra", bk == "test"), "extra": bk == "extra", "test": bk == "test"})
    return {"pool": len(pool), "free": free, "active_before": len(active), "inserted": len(inserted), "made": inserted}


def _mc(legs: List[Dict[str, Any]], bonus: float) -> Dict[str, Any]:
    """Șansa Monte Carlo, doar afișată."""
    from betpredict.builder.optimizer import mc_display
    try:
        return mc_display([c["p"] or 0.0 for c in legs], [c["odds"] for c in legs],
                          [c.get("league_id") for c in legs], [c.get("kickoff") for c in legs], bonus)
    except Exception:
        return {}


def _insert(conn, shape: str, legs: List[Dict[str, Any]], today: date, created: str, extra: bool = False, test: bool = False) -> Dict[str, Any]:
    total = _prod(legs)
    p = 1.0
    for c in legs:
        p *= c["p"] or 0.0
    bonus = bonus_on([c["odds"] for c in legs])
    back = total + bonus * (total - 1)
    band = all(c.get("band") for c in legs)
    label, why, overlap = _copy(shape, len(legs), total, band)
    priced = all(c.get("price") for c in legs)
    if priced:
        from betpredict.builder.best_price import why as leg_why

        why = f"La fiecare meci e luat pariul cu cornere cel mai bine plătit de Superbet față de prețul corect. {len(legs)} meciuri, cotă {total:.1f}."
        overlap = f"Din 100 de lei se întorc în medie cam {p * back * 100:.0f}, cu tot cu SuperBonus."
    sel = lambda c: c["key"] if c.get("price") else f"{c['market']}|{c['outcome']}"  # noqa: E731
    notes = {
        "paper": True, "experimental": True, "risk_acknowledged": True,
        "tier": shape, "label": label, "fp": _fp(shape, legs), "superbonus": round(bonus, 4),
        "payout_bonus": round(back, 2), **({"rule": "price"} if priced else {"rule": "band"} if band else {}), **({"extra": True} if extra else {}), **({"test": True} if test else {}), **_mc(legs, bonus),
        "leg_p": {f"{c['match_id']}|{sel(c)}": round(c["p"] or 0.0, 4) for c in legs},
        "reasons": [why, overlap,
                    f"{f'Superbonus {round(bonus * 100)}% din profit' if bonus else 'Cotele sunt sub pragul SuperBonusului'}. La 2 lei, plata e cam {round(2 * back)} lei.",
                    "Nu e marcat plasat. Îl pui tu, dacă vrei."],
        "leg_reasons": [{"m": c["match_id"], "s": sel(c),
                         "r": [leg_why(c) if priced else f"Șansă {round((c['p'] or 0) * 100)}% · cotă Superbet {c['odds']}"]} for c in legs],
    }
    cur = conn.execute(
        """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (KIND, shape, "robot", TIER_TARGET.get(shape), round(total, 2), round(p, 6), round(p * back - 1, 4), None, "pending",
         created, json.dumps(notes, ensure_ascii=False), today.isoformat()))
    for c in sorted(legs, key=lambda c: c["kickoff"]):
        conn.execute(
            "INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
            (cur.lastrowid, None, c["match_id"], "sb|0" if c.get("price") else "bb", sel(c), c["odds"], "superbet"))
    return {"variant": shape, "id": cur.lastrowid, "legs": len(legs), "odds": round(total, 2), "p": round(p, 6)}


def stats_doc(conn, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Urmărirea biletelor de cornere de la noul început (19.11): pe prag și total, selecții intrate, ultimele rezultate."""
    from betpredict.builder.super_tickets import TICKETS_RESET_AT

    now = now or datetime.now(timezone.utc)
    rows = conn.execute("SELECT id, variant, status, total_odds, p_ticket, notes, day FROM ticket WHERE kind=? AND status!='replaced' "
                        "AND created_at>=? ORDER BY created_at", (KIND, TICKETS_RESET_AT)).fetchall()

    def _ex(r) -> bool:
        try:
            return bool(json.loads(r[5] or "{}").get("extra"))
        except ValueError:
            return False

    def _test(r) -> bool:
        try:
            return bool(json.loads(r[5] or "{}").get("test"))
        except ValueError:
            return False

    test_rows = [r for r in rows if _test(r)]
    rows = [r for r in rows if not _test(r)]  # subcategoria Test are urmărirea ei, separată de cifrele principale
    extra_rows = [r for r in rows if _ex(r)]
    rows = [r for r in rows if not _ex(r)]  # variantele în plus au urmărirea lor („extra”)

    from betpredict.settle import won_multiplier

    def pay(r) -> float:
        return won_multiplier(conn, r[0], r[3], r[5])

    def agg(rs) -> Dict[str, Any]:
        done = [r for r in rs if r[2] in ("won", "lost")]
        won = [r for r in done if r[2] == "won"]
        return {"n": len(done), "won": len(won), "lost": len(done) - len(won), "pending": sum(1 for r in rs if r[2] == "pending"),
                "expected": round(sum(r[4] or 0 for r in done), 2),
                "roi": round(sum(pay(r) for r in won) / len(done) - 1, 4) if done else None,
                "best": max((pay(r) for r in won), default=None)}

    test_ids = [r[0] for r in test_rows]
    excl = f" AND t.id NOT IN ({','.join('?' * len(test_ids))})" if test_ids else ""
    legs = conn.execute(f"""SELECT SUM(l.result IN ('won','half_won')), SUM(l.result IN ('won','lost','half_won','half_lost')) FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id
                           WHERE t.kind=? AND t.status!='replaced' AND t.created_at>=?{excl}""", (KIND, TICKETS_RESET_AT, *test_ids)).fetchone()
    last = [{"variant": r[1], "status": r[2], "odds": round(r[3] or 0, 2), "day": r[6]} for r in rows if r[2] in ("won", "lost")][-12:]
    return {"generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "since": TICKETS_RESET_AT,
            "tiers": [{"variant": v, "target": TIER_TARGET[v], **agg([r for r in rows if r[1] == v])} for v in ("10", "50", *CYCLE)],
            "all": agg(rows), "extra": agg(extra_rows), "test": agg(test_rows), "comp": COMP, "active_target": sum(COMP.values()), "active_max": sum(COMP.values()),
            "leg_hit": round(legs[0] / legs[1], 4) if legs and legs[1] else None, "legs": (legs[1] or 0) if legs else 0, "last": last,
            "near": __import__("betpredict.builder.super_tickets", fromlist=["near_miss"]).near_miss(conn, KIND, TICKETS_RESET_AT),
            "test_near": __import__("betpredict.builder.super_tickets", fromlist=["near_miss"]).near_miss(conn, KIND, TICKETS_RESET_AT, test=True)}


def combo_result(selection: Optional[str], r, h: int, a: int) -> Optional[str]:
    """won / lost pentru o combinație goluri + cornere („piață|rezultat”), din scorul la 90' și cornerele din ``match``; None = nu se poate."""
    import numpy as np
    from betpredict.model import sim as SIM

    market, _, outcome = (selection or "").partition("|")
    outcome = outcome or market
    no_corners = "cornere" in outcome.lower() and (r["corners_home"] is None or r["corners_away"] is None)
    if "repriz" in outcome.lower() and ("cornere" in outcome.lower() or r["ht_home"] is None):
        return None  # cornerele pe reprize nu se citesc aici: mai bine nedecontat decât socotit cu 0
    legs = SIM.parse_combo(market, outcome, r["home_name"] or "", r["away_name"] or "")
    if not legs:
        return None
    h1, a1 = r["ht_home"] or 0, r["ht_away"] or 0
    S = {k: np.array([v]) for k, v in (("h", h), ("a", a), ("h1", h1), ("a1", a1), ("h2", h - h1), ("a2", a - a1),
                                       ("ch", r["corners_home"] or 0), ("ca", r["corners_away"] or 0), ("ch1", 0), ("ca1", 0))}
    if no_corners:  # partea de goluri poate pierde singură: la 0-0 „Peste 0,5 goluri” e picat oricâte cornere s-au dat
        k = np.arange(31)
        S["ch"], S["ca"] = np.repeat(k, 31), np.tile(k, 31)
        S = {x: v if len(v) > 1 else np.repeat(v, 961) for x, v in S.items()}
        return None if SIM.joint(S, legs) > 0 else "lost"
    return "won" if bool(SIM.joint(S, legs) > 0.5) else "lost"


def settle_legs(conn) -> int:
    try:  # corecțiile manuale de cornere se aplică la FIECARE decontare (și la rulările fără colectare de cornere,
        # ex. boost), înainte de anularea „fără date” de la 72 h — altfel un meci corectat manual ar fi anulat greșit
        from betpredict.ingest.corners import apply_manual

        apply_manual(conn)
    except Exception:  # noqa: BLE001 — o corecție picată nu oprește decontarea restului
        pass
    n = 0
    rows = conn.execute(
        """SELECT tl.ticket_id, tl.match_id, tl.market, tl.selection, b.result, b.legs_json
           FROM ticket_leg tl JOIN ticket t ON t.id=tl.ticket_id AND t.kind IN (?, 'pyramid', 'acca_super')
           JOIN bb_suggestion b ON b.match_id=tl.match_id
           WHERE tl.result IS NULL AND b.result IN ('won','lost')""",
        (KIND,)).fetchall()
    for r in rows:
        try:
            sb = json.loads(r["legs_json"] or "{}").get("superbet") or {}
        except ValueError:
            continue
        if f"{sb.get('market')}|{sb.get('outcome')}" != r["selection"]:
            continue
        conn.execute(
            "UPDATE ticket_leg SET result=? WHERE ticket_id=? AND match_id=? AND market=? AND selection=?",
            (r["result"], r["ticket_id"], r["match_id"], r["market"], r["selection"]))
        n += 1
    # Fără rând în bb_suggestion: decontăm din scor și cornere, dacă meciul e terminat.
    rows2 = conn.execute(
        """SELECT tl.ticket_id, tl.match_id, tl.market, tl.selection, m.home_name, m.away_name,
                  m.ft_home, m.ft_away, m.ht_home, m.ht_away, m.corners_home, m.corners_away
           FROM ticket_leg tl JOIN ticket t ON t.id=tl.ticket_id AND t.kind IN (?, 'pyramid', 'acca_super') AND t.status!='replaced'
           JOIN match m ON m.id=tl.match_id
           WHERE tl.result IS NULL AND tl.market='bb' AND m.status='finished' AND m.ft_home IS NOT NULL""",
        (KIND,)).fetchall()
    for r in rows2:
        res = combo_result(r["selection"], r, r["ft_home"], r["ft_away"])
        if res is None:
            continue
        conn.execute(
            "UPDATE ticket_leg SET result=? WHERE ticket_id=? AND match_id=? AND market=? AND selection=?",
            (res, r["ticket_id"], r["match_id"], r["market"], r["selection"]))
        n += 1
    return n

