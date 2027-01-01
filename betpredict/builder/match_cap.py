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
Biletele Claude scrise pentru azi și încă nepublicate își țin locul (altfel Robotul le-ar putea lua meciurile între timp)."""
from __future__ import annotations

import sqlite3
from collections import Counter
from datetime import date
from typing import Iterable, List, Optional, Sequence

MATCH_CAP = 3
KINDS = ("acca_super", "acca_corners", "claude", "acca_week")
SMALL = ("s10", "10", "e10", "c10")  # biletele de ~10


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
        from betpredict.builder.claude_tickets import _load_picks

        have = {r[0] for r in conn.execute("SELECT variant FROM ticket WHERE kind='claude' AND day=?", (today.isoformat(),))}
        for t in ((_load_picks().get("days") or {}).get(today.isoformat()) or {}).get("tickets") or []:
            if t.get("variant") not in have and (not small or t.get("variant") in SMALL):
                uses.update({x["match_id"] for x in t.get("legs") or []})
    return MatchCap(uses)


def sa_uses(conn: sqlite3.Connection) -> Counter:
    """Pe câte bilete în joc (fără Muse) stă victoria „1”/„2” a fiecărui meci. La meciurile SuperAvantaj, rubricile SuperAvantaj, Robot 2 și
    „Pe zile” folosesc aceleași câteva zeci de victorii: cel mult ``MATCH_CAP`` bilete pe fiecare, ca să nu cadă toate deodată."""
    return Counter({r[0]: r[1] for r in conn.execute(
        """SELECT l.match_id, COUNT(DISTINCT t.id) FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
           WHERE t.status='pending' AND t.kind NOT IN ('muse','pyramid') AND COALESCE(t.variant,'') NOT IN ('w5','sa400')
             AND (l.market LIKE '1x2%' AND l.selection IN ('HOME','AWAY') OR l.selection IN ('SB:Final|1','SB:Final|2'))
             AND NOT EXISTS (SELECT 1 FROM ticket_leg x WHERE x.ticket_id=t.id AND x.result='lost') GROUP BY l.match_id""")})
