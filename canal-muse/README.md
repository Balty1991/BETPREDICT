# Canal Muse ⇄ Alin ⇄ Claude

Cerințele pentru Muse se scriu **aici, în repo**, nu în chat. Muse le citește de aici,
lucrează, scrie răspunsul tot aici și pune commit-ul. Claude verifică după aceea.

## Fișiere

| Fișier | Cine scrie | Ce conține |
|---|---|---|
| `CERINTE.md` | Alin sau Claude | lista cerințelor, câte o secțiune `C-001`, `C-002`… |
| `raspunsuri/C-001.md` | Muse | ce a făcut, cifre, commit-uri, ce n-a mers |
| `raspunsuri/C-001-verificare.md` | Claude | verdictul după verificare pe date și cod |

## Statusuri (rândul `Status:` din fiecare cerință)

- **NOU** — scrisă, nimeni n-a început
- **ÎN LUCRU** — Muse a preluat-o (pune data)
- **GATA** — Muse a terminat; în răspuns trec commit-urile
- **VERIFICAT** / **RESPINS** — după verificarea lui Claude
- **ANULAT** — Alin a renunțat

## Reguli pentru Muse (la fiecare sesiune)

1. `git pull`, apoi citește `canal-muse/CERINTE.md`.
2. Ia cerințele cu `Status: NOU`, în ordinea numărului; schimbă în `ÎN LUCRU (data)` și fă commit.
3. Lucrează. Testele trebuie să treacă: `python -m pytest -q tests`; frontend: `cd frontend && npx tsc -b && npx eslint src && npm run build`.
4. Scrie `raspunsuri/C-XXX.md` după șablonul de mai jos, schimbă statusul în `GATA`, commit + push pe `main`.
5. Dacă o cerință e neclară sau periculoasă (bani, chei API, ștergeri de date), **nu o ghici**:
   scrie întrebarea în răspuns și pune `Status: ÎNTREBARE`.
6. Fără chei API, token-uri sau parole în fișierele de aici — cheile stau doar în GitHub Secrets.

## Șablon răspuns (`raspunsuri/C-XXX.md`)

```
# C-XXX — <titlu>
Data: AAAA-LL-ZZ
Commit-uri: <sha> <sha>
## Ce am făcut
## Cifre / dovezi (n, interval, perioadă)
## Ce n-a mers / limite
## Ce schimbă la bilete
```
