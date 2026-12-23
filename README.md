# BetPredict

Asistent personal pentru bilete **Superbet** (fotbal, pre-meci, fără live): predicții calibrate, bilete generate automat,
piramide cu reguli fixe și o statistică onestă a rezultatelor. Rulează integral în **GitHub Actions**, publică pe
**GitHub Pages** și are o aplicație **Android** (aceeași interfață + notificări).

> **Joc responsabil.** Măsurat pe date reale (13.11–10.12.2026): modelul ghicește bine probabilitățile, dar **nu bate piața**.
> Pe selecții simple, cu cotele Superbet, rezultatul e marja casei (≈ −6%). Singurele locuri cu plus măsurat sunt cele unde
> Superbet însuși dă bonus (SuperAvantaj, cote mărite). Biletele mari (cotă ≥ 80) sunt marcate **„distracție”**.

> **Pentru Muse și alți agenți:** cerințele de lucru sunt în [`canal-muse/CERINTE.md`](canal-muse/CERINTE.md) — citește întâi [`canal-muse/README.md`](canal-muse/README.md).

---

## Ce face

| Produs | Ce este | Stare măsurată |
|---|---|---|
| **Predicții** | probabilitate calibrată pe piață (1X2, Peste/Sub, GG, șansă dublă…) | realizat/promis **0,994** (24.11–10.12, n = 14.181) |
| **Robot ~10 / ~50** | bilete din selecții Superbet cu șansă mare (cote mici) | ~10: 7 câștigate față de ~4–5 așteptate (n mic, interval larg) |
| **Robot / Cornere mari** | 100 · 500 · 1.000 · 5.000 · 10.000, cornere lungi | 0 din ~480 — **distracție**, în afara totalului |
| **Piramida 1,45** | o selecție (sau două mici) pe pas, jumătate din bancă | din 12.12 (înainte: cotă 2, sub așteptări) |
| **Piramida SuperAvantaj** | favoriți cu SuperAvantaj | cel mai sănătos produs (n mic) |
| **Piramida Value 2.00** | experiment | 3 rulări pierdute, una activă |

„Așteptat” = suma șanselor promise; un produs e bun doar dacă intră cel puțin cât promite.

### Reguli care contează (pe scurt)
- Șansa afișată a unei selecții de bilet = șansa calibrată × 0,95 (corecție din auditul 25.11).
- **EV-ul** se calculează cu probabilitatea trasă spre piață (25% model, 75% piață fără marjă): „valoarea” apare doar când
  modelul bate piața de departe. Pick-ul zilei se alege doar după șansă.
- Pe biletele Robotului **nu intră** GG, oaspete favorit și Peste 1.5 (au promis constant mai mult decât au intrat).
- Corecția automată pe piață: de la 40 de selecții decontate, doar în jos, cel mult −15%.
- Raportul de sănătate (`api/health.json`, pagina Statistici) arată calibrarea, ROI pe grupe cu interval de încredere și alerte.

---

## Structură

```
betpredict/          pipeline Python (v3)
  ingest/            BSD API, Superbet (ofertă publică), OddsPapi, scoruri
  robot/ model/      Robot v2: model + calibrare + EV
  builder/           bilete (super_tickets, corner_tickets), piramide, raport de sănătate
  publish/           api/*.json pentru site
  pipeline/run.py    orchestrare: daily | refresh | closing | boost | learn | offline
frontend/            React + TypeScript + Vite (HashRouter, Tailwind)
mobile/              aplicația Android (Capacitor + Java: notificări, widget, backup în Descărcări)
tests/               teste pytest (rulate în CI)
legacy/              codul v5/v6 arhivat (nu mai rulează; vezi legacy/README.md)
data/                fișiere statice citite de site (fără secrete — verificat în CI)
scripts/             utilitare (scanare secrete, sonde)
```

## Cum rulează

| Workflow | Când | Ce face |
|---|---|---|
| `betpredict_v3.yml` | daily 06:00 RO, closing din oră în oră, boost de 2×/oră, refresh noaptea, learn luni | pipeline + publicare pe gh-pages |
| `ci.yml` | la push | pytest, lint/build frontend, scanare chei |
| `android-apk.yml` | la push în `mobile/**` | construiește APK-ul (release `android`) |

Rulare manuală: **Actions → 🤖 BetPredict v3 → Run workflow**, mod `refresh`.

### Date
- Baza SQLite stă în release-ul **`betpredict-db`**: `data.db.gz` (curentă), `data-backup.db.gz` (zilnic 03 UTC)
  și **`data-AAAA-LL-ZZ.db.gz`** (câte una pe zi, ultimele 7).
- Site-ul citește doar JSON-uri publice generate în Actions.

### Secrete
Doar în **GitHub Secrets**: `BSD_API_KEY`, `ODDSPAPI_KEY`. Nu ajung niciodată în browser sau în `data/`:
`python -m betpredict scan-secrets` (cheia BSD în cod/site) și `scripts/secret_scan.py` (orice tip de token) rulează în CI
și înainte de fiecare publicare.

### Date parțiale
Orice pas opțional care eșuează intră în `api/meta.json → warnings`, iar aplicația arată „date parțiale”.

---

## Datele tale din aplicație
Biletele tale, „Îl joc”, piramidele tale și setările stau pe dispozitiv. **Setări → Copie de rezervă**:
export / import fișier (importul îmbină, nu șterge) și **salvare automată** (o copie pe zi, ultimele 7; în aplicația Android
și ca fișier în Descărcări › BetPredict). Opțional: sincronizare între dispozitive prin Gist secret (Setări).

## Dezvoltare locală
```bash
pip install -r requirements.txt -r requirements-v3.txt
python -m pytest -q tests
python -m betpredict run offline      # fără apeluri externe
cd frontend && npm ci && npm run dev
```
