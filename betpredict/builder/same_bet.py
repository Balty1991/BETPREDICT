"""Același pariu sub alt nume, la cota cea mai mare (28.12.2026).

Superbet vinde aceeași întâmplare sub mai multe nume, la cote diferite: „Șansă dublă X2” și „Handicap oaspeți (+0.5)”, „X2 & GG Nu” și
„Total goluri gazde Sub 0.5” (+13–15%). Grupurile de mai jos câștigă și pierd la exact aceleași scoruri (testul le verifică pe toate
scorurile, cu reprize). Cotele se compară doar din aceeași citire a ofertei, altfel diferența e a orei, nu a numelui.
„Final” 1/2 rămâne „Final” unde meciul are SuperAvantaj: acolo se plătește și conducerea la 2 goluri."""
from __future__ import annotations

import sqlite3
from typing import Dict, List, Optional, Tuple

from betpredict.builder import market_settle as MS

Sel = Tuple[str, str]
MAIN = {("1x2", "HOME"): ("Final", "1"), ("1x2", "AWAY"): ("Final", "2"),
        ("double_chance", "1X"): ("Șansă dublă", "1X"), ("double_chance", "X2"): ("Șansă dublă", "X2"), ("double_chance", "12"): ("Șansă dublă", "12")}


def _bb(*p): return ("; ".join(p),) * 2
def _groups():
    g = []
    for T, O, w, dc, ho, eu in (("{H}", "{A}", "1", "1X", "{H} câștigă sau egal", "1:0"), ("{A}", "{H}", "2", "X2", "Egal sau {A} câștigă", "0:1")):
        g.append([("Final", w), ("Handicap", f"{T} (-0.5)"), _bb("Peste 0.5 goluri", f"{T} câștigă")])
        g.append([("Șansă dublă", dc), ("Handicap", f"{T} (0.5)"), ("Handicap european", f"{T} ({eu})")])
        for r in ("Prima repriză - ", "A doua repriză - "):
            g.append([(r + "Șansă dublă", dc), (r + "Handicap", f"{T} (0.5)"), (r + "Handicap european", f"{T} ({eu})")])
            g.append([(r + "1X2", T), (r + "Handicap", f"{T} (-0.5)")])
        for n in (1, 2, 3):
            g.append([(f"Șansă dublă & Total goluri ({n}.5)", f"{dc} & Peste {n}.5"), _bb(f"Peste {n}.5 goluri", ho)])
            g.append([(f"1X2 & Total goluri ({n}.5)", f"{w} & Peste {n}.5"), _bb(f"Peste {n}.5 goluri", f"{T} câștigă")])
        for n in (3, 4, 5): g.append([(f"Șansă dublă & Total goluri ({n}.5)", f"{dc} & Sub {n}.5"), _bb(f"Sub {n}.5 goluri", ho)])
        g.append([("Șansă dublă & GG", f"{dc} & Da"), _bb(ho, "Ambele echipe marchează")])
        g.append([("Șansă dublă & GG", f"{dc} & Nu"), (f"Total goluri {O}", "Sub 0.5"), (f"GG sau Câștigă {O}", "Nu"),
                  (f"Total goluri prima repriză & Total goluri a doua repriză {O}", "Sub 0.5 & Sub 0.5")])
        g.append([(f"Total goluri {T}", "Peste 0.5"), _bb("Peste 0.5 goluri", f"{T} peste 0.5 goluri"), (f"GG sau Câștigă {T}", "Da")])
    for n in (1, 2, 3, 4):
        g.append([(f"Șansă dublă & Total goluri ({n}.5)", f"12 & Peste {n}.5"), ("Sub X goluri sau Egalitate în meci", f"{n}.5 - Nu")])
        g.append([(f"Șansă dublă & Total goluri ({n}.5)", f"12 & Sub {n}.5"), ("Peste X goluri sau Egalitate în meci", f"{n}.5 - Nu")])
        for a in ("Peste", "Sub"): g.append([(f"1X2 sau Total goluri ({n}.5)", f"X sau {a} {n}.5"), (f"{a} X goluri sau Egalitate în meci", f"{n}.5 - Da")])
    g += [[("Șansă dublă & GG", "12 & Nu"), ("GG sau Egalitate în meci", "Nu")], [("Șansă dublă", "12"), ("Sub X goluri sau Egalitate în meci", "0.5 - Nu")],
          [("Gol marcat în ambele reprize", "Da"), ("Total goluri prima repriză & Total goluri a doua repriză", "Peste 0.5 & Peste 0.5")]]
    for n in (2, 3):
        g += [[(f"GG sau Peste {n}.5 goluri", "Nu"), ("Total goluri & GG", f"Sub {n}.5 & Nu")], [(f"GG & Peste {n}.5 goluri", "Da"), ("Total goluri & GG", f"Peste {n}.5 & Da")]]
    return g


_PROBE = {"fh": 2, "fa": 1, "hh": 1, "ha": 0, "ch": 5, "ca": 4, "chh": 2, "cha": 2, "kh": None, "ka": None}
# numele pe care nu știm să le decontăm nu se pun pe bilet, oricât ar plăti
GROUPS: List[List[Sel]] = [g for g in ([s for s in ((MS.norm(a), MS.norm(b)) for a, b in raw) if MS.result(*s, _PROBE)] for raw in _groups()) if len(g) > 1]
_BY = {s: g for g in GROUPS for s in g}
_CODE = {(MS.norm(a), MS.norm(b)): k for k, (a, b) in MAIN.items()}


def best_name(offer: Dict[Sel, float], sel: Sel, sa: bool = False) -> Tuple[Sel, Optional[float]]:
    p, g = offer.get(sel), _BY.get(sel)
    if p is None or g is None:
        return sel, p
    if sa and g[0][0] == "Final" and g[0] in offer:
        return (g[0], offer[g[0]]) if offer[g[0]] >= p else (sel, p)
    b = max((s for s in g if s in offer), key=lambda s: (offer[s], s == sel))
    return b, offer[b]


def upgrade(conn: sqlite3.Connection, match_id: int, market: str, selection: str, odds: float) -> Tuple[str, str, float]:
    """(piața, selecția, cota) de pus pe bilet: neschimbate dacă numele de acum e deja cel mai bine plătit sau nu știm sigur."""
    from betpredict.builder.claude_markets import current_offer

    mk = (market or "").split("|")[0]
    sel = MS.split_key(selection) if mk == "sb" else MAIN.get((mk, selection))
    if not sel:
        return market, selection, odds
    sel = (MS.norm(sel[0]), MS.norm(sel[1]))
    row = conn.execute("SELECT sa FROM sb_flags WHERE match_id=?", (match_id,)).fetchone()
    new, price = best_name(current_offer(conn, match_id), sel, bool(row and row[0]))
    if new == sel or price is None or price <= odds:
        return market, selection, odds
    code = _CODE.get(new)
    return (code[0], code[1], price) if code else ("sb", MS.key_of(*new), price)
