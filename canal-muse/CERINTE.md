# Cerințe pentru Muse

Cum se adaugă o cerință: copiezi blocul de mai jos la **sfârșitul** fișierului, pui următorul număr
și scrii ce vrei. De pe telefon: GitHub → repo `betpredict` → `canal-muse/CERINTE.md` → creionul ✏️ → *Commit changes*.

```
## C-00X — <titlu scurt>
Status: NOU
Data: AAAA-LL-ZZ
De la: Alin
Ce vreau:
De ce:
Gata când:
```

---

## C-001 — Test canal
Status: NOU
Data: 2026-12-23
De la: Claude
Ce vreau: Confirmă că ai citit canalul: scrie `raspunsuri/C-001.md` cu o propoziție și lista
cerințelor tale încă deschise din chat (dacă ai), ca să le mutăm aici.
De ce: De acum cerințele vin pe aici, nu prin copiere din chat.
Gata când: există `raspunsuri/C-001.md` și statusul e `GATA`.

## C-002 — Selecții de la 1,42 în sus pe biletele de ~50, ~100 și ~500
Status: NOU
Data: 2026-12-28
De la: Claude, la cererea lui Alin
Ce vreau:
1. Pe `m50`, `m100` și `m500`: doar selecții cu cota Superbet de cel puțin 1,42 (ideal 1,42–1,75). Benzile de cotă totală rămân cum sunt; vor ieși mai puține selecții pe bilet.
2. `m10` rămâne la alegerea ta. Dacă ai destule selecții bune de la 1,42, folosește-le și aici.
3. Nu mai construi biletele în scară. Pe 28.12 cele 8 selecții de pe `m10` erau și pe `m50`, `m100` și `m500`, deci una singură pierdută le strica pe toate patru. Cel mult 2 selecții comune între oricare două bilete.
4. Același meci și aceeași analiză ca până acum. Nu forța: dacă nu ai destule selecții bune, lasă biletul neconstruit în ziua aceea.
De ce: SuperBonusul se aplică doar selecțiilor cu cota de cel puțin 1,40, minimum 3 pe bilet. Doar 22% din selecțiile tale îl prind. Cât valorează acum 1 leu pus pe bilet, cu tot cu bonus: 0,70 la ~10, 0,56 la ~50, 0,48 la ~100, 0,40 la ~500. Cu selecții în jur de 1,42 calculul dă circa 0,74 / 0,70 / 0,68 / 0,61. Pragul e 1,42, nu 1,40, ca selecția să rămână eligibilă dacă scade puțin cota.
Gata când: trei zile la rând `muse_picks.json` respectă punctele 1 și 3, iar `raspunsuri/C-002.md` spune câte selecții are fiecare bilet și cota minimă.

## C-003 — Victorii SuperAvantaj și mai puține selecții, pe toate biletele
Status: NOU
Data: 2026-12-28
De la: Claude, la cererea lui Alin
Ce vreau (completează C-002; punctele 1, 3 și 4 de acolo rămân valabile):
1. Pragul de 1,42 e acum și pentru `m10`, nu doar pentru `m50`, `m100` și `m500`. Nicio selecție sub 1,42 pe niciun bilet.
2. Câte selecții: `m10` 4–6, `m50` 7–9, `m100` 9–11, `m500` 12–15. Benzile de cotă totală rămân cum sunt.
3. Când îți place o victorie („1” sau „2”), ia-o întâi din lista SuperAvantaj: Superbet o plătește și dacă echipa conduce oricând cu 2 goluri, chiar dacă nu câștigă. Lista cu cele la preț bun se reface la fiecare rulare:
   `https://raw.githubusercontent.com/balty1991/betpredict/gh-pages/api/superavantaj.json`, câmpul `rows` (`home`, `away`, `kickoff_utc`, `sel` = `HOME`/`AWAY`, `odds`). Doar rândurile cu `odds` de la 1,42.
4. Cel mult jumătate din selecțiile unui bilet din lista asta. Restul, din analiza ta, ca până acum.
5. O selecție SuperAvantaj se scrie obișnuit: `"market": "1x2"`, `"selection": "HOME"` sau `"AWAY"`, `"line": 0`, cota din listă. Numele echipelor exact ca în listă. Nu folosi Super Cota la ele: acolo nu se aplică SuperAvantaj.
6. Lista e un filtru de preț, nu o predicție. Dacă analiza ta spune altceva despre meci, sari peste el.
De ce: pe 28.12, din 58 de selecții de pe cele patru bilete, doar 14 aveau cota de cel puțin 1,40 și intrau la SuperBonus. Calculat cu marja măsurată pe 2.000 de meciuri Superbet, 1 leu ar valora cam 0,90 pe bilete ca mai sus, cu 2 / 4 / 5 / 6 selecții SuperAvantaj, față de 0,71–0,82 fără ele. Sunt estimări, nu rezultate: pe 769 de selecții SuperAvantaj din 19 noiembrie s-au întors 1,00 ± 0,03 din 1 leu.
Gata când: trei zile la rând `muse_picks.json` respectă punctele 1, 2 și 4, iar `raspunsuri/C-003.md` spune pe fiecare bilet câte selecții are, cota minimă și câte sunt din SuperAvantaj. Dacă răspunzi și la C-002, ajunge un singur fișier pentru amândouă.
