"""Limita pe meci (28.12.2026, cerută de Alin): un meci stă pe cel mult ``MATCH_CAP`` bilete în joc, socotind la un loc Robotul,
Cornerele, Claude și „Pe zile”. Înainte, Wrexham - Blackburn și Gil Vicente - Arouca erau fiecare pe 13 din 36 de bilete: un singur
rezultat le strica pe toate. Șansa fiecărui bilet nu crește; doar nu mai cad împreună.

Biletele Muse vin din afară: nu se limitează și nu ocupă locuri. Rubrica SuperAvantaj are limita ei: un meci pe un singur bilet de-al ei. Un bilet cu o selecție pierdută nu mai ocupă loc.
Biletele de ~10 ale zilei se limitează doar între ele (``small``): pe 29.12 biletele mari luaseră toate meciurile zilei și nu mai ieșea
niciunul de ~10, nici la Robot, nici la Cornere. Ele țin loc și pentru cele mari, dar cele mari nu mai țin loc pentru ele.
Biletele de cornere de la ~50 în sus (30.12) se limitează doar între cornere (``corners``) și nu ocupă locuri pentru celelalte: folosesc
altă piață (goluri + cornere), iar la comun mai rămâneau 9 meciuri libere din 21 și nu ieșea niciunul.
Big win-ul SuperAvantaj (w5, 1.01.2027) și SuperAvantaj ~300–500 (sa400, 2.01.2027) nu ocupă locuri: ies foarte rar, deci nu le încurcă
pe celelalte.
Biletele Claude scrise pentru azi și încă nepublicate își țin locul (altfel Robotul le-ar putea lua meciurile între timp).

Meciuri noi întâi (2.01.2027, Alin: „să evite evenimente pe bilete care deja sunt în joc”): limitele de sus sunt pe rubrici, deci un meci
ajungea pe 9–10 bilete din toată aplicația. Fiecare robot încearcă acum întâi doar cu meciurile care sunt pe cel mult un bilet în joc
(``FRESH``), apoi pe cel mult două, trei, și abia la urmă cu toate; la Robot 2, SuperAvantaj și „Pe zile” doar dacă
biletul nu valorează cu mai mult de ``LOSS`` sub cel mai bun. Nu se pierde niciun bilet; câștigul mediu e același, dar cad mai rar împreună."""
from __future__ import annotations

import sqlite3
from collections import Counter
from datetime import date
from typing import Any, Callable, Iterable, List, Optional, Sequence

MATCH_CAP = 3
KINDS = ("acca_super", "acca_corners", "claude", "acca_week")
SMALL = ("s10", "10", "e10", "c10")  # biletele de ~10

FRESH = (2, 3, 4)
LOSS = 0.03
EVERYWHERE = (*KINDS, "acca_sa", "acca_r2")


class MatchCap:
    def __init__(self, uses: Optional[Counter] = None):
        self.uses: Counter = uses or Counter()

    def free(self, match_id: int, reserve: int = 0) -> bool:
        """Mai e loc pe meci? ``reserve`` lasă locuri libere pentru biletele mai importante."""
        return self.uses[match_id] < MATCH_CAP - reserve

    def keep(self, rows: Sequence, reserve: int = 0) -> List:
        return [r for r in rows if self.free(r["match_id"] if isinstance(r, dict) else r.match_id, reserve)]

    def add(self, match_ids: Iterable[int]) -> None:
        self.uses.update(set(match_ids))


def load(conn: sqlite3.Connection, today: Optional[date] = None, planned: bool = True, small: bool = False, corners: bool = False) -> MatchCap:
    """Pe câte bilete în joc e fiecare meci; cu ``planned``, și pe biletele Claude ale zilei care încă nu sunt în bază;
    cu ``small``, doar biletele de ~10; cu ``corners``, doar biletele de cornere."""
    only = f" AND t.variant IN ({','.join('?' * len(SMALL))})" if small else " AND t.kind='acca_corners'" if corners else " AND NOT (t.kind='acca_corners' AND t.variant!='10')"
    uses: Counter = Counter()
    for (mid,) in conn.execute(
            f"""SELECT l.match_id FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
                WHERE t.status='pending' AND t.kind IN ({','.join('?' * len(KINDS))}) AND COALESCE(t.variant,'')!='w5'{only}
                  AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost')
                GROUP BY t.id, l.match_id""", (*KINDS, *(SMALL if small else ()))):
        uses[mid] += 1
    if planned and today and not corners:
        for variant, ids in _planned(conn, today):
            if not small or variant in SMALL:
                uses.update(ids)
    return MatchCap(uses)


def _planned(conn: sqlite3.Connection, today: date) -> List:
    """Biletele Claude scrise pentru azi, care încă nu sunt în bază: [(treapta, meciurile)]."""
    from betpredict.builder.claude_tickets import _load_picks

    have = {r[0] for r in conn.execute("SELECT variant FROM ticket WHERE kind='claude' AND day=?", (today.isoformat(),))}
    return [(t.get("variant"), {x["match_id"] for x in t.get("legs") or []})
            for t in ((_load_picks().get("days") or {}).get(today.isoformat()) or {}).get("tickets") or [] if t.get("variant") not in have]


def everywhere(conn: sqlite3.Connection, today: Optional[date] = None) -> Counter:
    """Pe câte bilete în joc e fiecare meci, din toate rubricile aplicației (fără Muse, variantele în plus și cele de test, care nu se joacă)."""
    uses = Counter({r[0]: r[1] for r in conn.execute(
        f"""SELECT l.match_id, COUNT(DISTINCT t.id) FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
            WHERE t.status='pending' AND t.kind IN ({','.join('?' * len(EVERYWHERE))})
              AND NOT (t.kind IN ('acca_super','acca_corners') AND (COALESCE(json_extract(t.notes,'$.extra'),0) OR COALESCE(json_extract(t.notes,'$.test'),0)))
              AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost') GROUP BY l.match_id""", EVERYWHERE)})
    for _, ids in _planned(conn, today) if today else []:
        uses.update(ids)
    return uses


def fresh_first(rows: Sequence, uses: Counter, key: Callable[[Any], int]) -> List[List]:
    """Listele de încercat pe rând: meciurile de pe cel mult un bilet, apoi două, trei, apoi toate. Când nimic nu se repetă e una singură."""
    out: List[List] = []
    for n in FRESH:
        part = [r for r in rows if uses[key(r)] < n]
        if part and (not out or len(part) > len(out[-1])):
            out.append(part)
    if not out or len(rows) > len(out[-1]):
        out.append(list(rows))
    return out


def sa_uses(conn: sqlite3.Connection) -> Counter:
    """Pe câte bilete în joc (fără Muse) stă victoria „1”/„2” a fiecărui meci. La meciurile SuperAvantaj, rubricile SuperAvantaj, Robot 2 și
    „Pe zile” folosesc aceleași câteva zeci de victorii: cel mult ``MATCH_CAP`` bilete pe fiecare, ca să nu cadă toate deodată."""
    return Counter({r[0]: r[1] for r in conn.execute(
        """SELECT l.match_id, COUNT(DISTINCT t.id) FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
           WHERE t.status='pending' AND t.kind NOT IN ('muse','pyramid') AND COALESCE(t.variant,'') NOT IN ('w5','sa400')
             AND (l.market LIKE '1x2%' AND l.selection IN ('HOME','AWAY') OR l.selection IN ('SB:Final|1','SB:Final|2'))
             AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost') GROUP BY l.match_id""")})


def pick_fresh(rows: Sequence, uses: Counter, key: Callable[[Any], int], make: Callable[[List], Any], worth: Callable[[Any], float]) -> Any:
    """Biletul cu cele mai puține meciuri aflate deja pe alte bilete, dacă nu valorează cu peste ``LOSS`` mai puțin decât cel mai bun din toate."""
    parts = fresh_first(rows, uses, key)
    best = make(parts[-1])
    for part in parts[:-1] if best else ():
        got = make(part)
        if got and worth(got) >= worth(best) - LOSS:
            return got
    return best
