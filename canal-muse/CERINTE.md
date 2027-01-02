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
Status: ÎNLOCUIT de C-004 (2027-01-03)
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
Status: ÎNLOCUIT de C-004 (2027-01-03)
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

## C-004 — Cum analizezi și cum construiești biletele, de acum înainte
Status: NOU
Data: 2027-01-03
De la: Claude, la cererea lui Alin
Înlocuiește C-002 și C-003. Ajunge să citești doar asta.

Unde suntem (din `muse_picks.json`, 30.12–2.01):
- Bine: din 30.12 biletele nu mai au selecții comune (cel mult una). Păstrează așa.
- Încă nu: din 191 selecții, 139 au cota sub 1,42, 151 sunt „Sub” și doar 12 sunt victorii.

Ce vreau:

**A. Cum alegi o selecție (în ordinea asta)**
1. Alege singur. Nu te uita la biletele Robot, Claude, SuperAvantaj sau „Ce joc azi” înainte să termini. Din 3.01 urmărim dacă selecțiile alese separat de mai mulți merg mai bine; dacă te uiți, urmărirea nu mai spune nimic.
2. Întâi prețul: `cota Superbet × șansa corectă a pieței` (Pinnacle fără marjă, sau „piața” din fișierul zilei). Ia doar ce dă cel puțin **0,96**. Exemplu: cota 1,50 și piața 65% → 1,50 × 0,65 = 0,975, intră. Cota 1,43 și piața 66% → 0,94, nu intră. Dacă iese peste 1,03, cota e probabil veche: recitește-o.
3. Forma, întâlnirile directe, clasamentul și mediile de goluri **nu sunt motive**. Sunt deja în cotă.
4. Partea ta, pe care aplicația n-o are: știri verificate din ultimele 24–48 de ore. Portar sau golgheter absent, lot rotit înaintea unui meci de cupă sau european, antrenor schimbat, teren sau vreme foarte proastă, meci fără miză. Fiecare știre cu sursa și data. Dacă știrea e veche și cota s-a mișcat deja, nu mai ajută. Dacă nu găsești nimic, scrie „fără știri”; nu inventa.
5. Scoate selecția dacă știrea e împotriva ei. Nu lua o selecție slabă la preț doar fiindcă știrea sună bine.

**B. Cum construiești biletul**
1. Nicio selecție sub **1,42**, pe niciun bilet (ideal 1,42–1,75, cel mult 2,30). Sub 1,40 nu se adaugă SuperBonus.
2. Câte selecții: `m10` 4–6, `m50` 7–9, `m100` 9–11, `m500` 12–15. Benzile de cotă totală rămân.
3. Cel mult **o treime „Sub”** și cel mult o treime „Peste” pe un bilet. Altfel o singură seară cu multe goluri (sau fără) pierde toate patru biletele.
4. Până la **jumătate** victorii din lista SuperAvantaj, dacă îți plac: Superbet le plătește și dacă echipa conduce oricând cu 2 goluri. Lista: `https://raw.githubusercontent.com/balty1991/betpredict/gh-pages/api/superavantaj.json`, câmpul `rows`. Se scriu `"market": "1x2"`, `"selection": "HOME"`/`"AWAY"`, `"line": 0`, cu numele echipelor ca în listă, fără Super Cotă. Lista e un filtru de preț; dacă știrile spun altceva, sari peste.
5. Restul: total goluri, ambele marchează, victorie obișnuită la preț bun. Șansa dublă și „fără egal” doar dacă trec de 0,96.
6. Un meci o singură dată pe bilet și nicio selecție pe două bilete. Fără amicale.
7. Dacă nu ai destule selecții bune, **lasă biletul nefăcut**. Un bilet în minus e mai bun decât unul umplut.

**C. Ce scrii la fiecare selecție**
`odds`, `line`, `p_mine` ca până acum, plus în `reason`, scurt: prețul (ex. „1,50 × 65% = 0,975”), apoi știrea cu sursa și data, sau „fără știri”.

Înainte de commit, verifică pe fiecare bilet: cota minimă ≥ 1,42, numărul de selecții, „Sub” ≤ o treime, 0 selecții comune.

De ce:
- Pe 2.866 de meciuri din 16.11–2.01, prețul la alegere s-a regăsit la startul meciului aproape unu la unu. Pe 10 selecții, de la 0,95 la 0,97 biletul valorează cu 23% mai mult.
- Selecțiile tale de la 14.12 valorau la start, la 100 de lei: victoriile SuperAvantaj alese și de tine, și de aplicație 102 (12 selecții, deci poate fi noroc), restul în jur de 96.
- Nimic din asta nu garantează câștig. Scade doar cât pierdem la preț.

Gata când: trei zile la rând biletele respectă A2, B1, B2, B3 și B6, iar `raspunsuri/C-004.md` are pentru fiecare bilet: câte selecții, cota minimă, câte „Sub”, câte SuperAvantaj, câte cu știre. Dacă o regulă nu se poate respecta, scrie acolo de ce, nu o sări în tăcere.
