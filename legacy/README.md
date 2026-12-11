# Cod vechi (nu rulează)

Aici e sistemul de dinainte de v3: scripturile din `src/`, modelele antrenate din `models/` și testele lor.
Nimic din `betpredict/` și niciun workflow nu le mai folosește; CI nu rulează testele de aici.

Ce rulează live:
- robotul: pachetul `betpredict/` (workflow „BetPredict v3”), cu DB-ul din release-ul `betpredict-db`;
- aplicația: `frontend/`, publicată pe gh-pages.

Rămase în afara arhivei, pentru că încă sunt folosite:
- `src/fetch_history_batch.py` (workflow-ul de istoric complet);
- `analytics_core.py` (ELO pentru robotul v1 și backtest);
- `data/*.json` (unele pagini vechi din aplicație încă le citesc). `data/signals*.json` nu mai sunt scrise de nimic.

Auditurile despre acuratețea sau biletele robotului trebuie făcute pe `betpredict/`, nu pe codul de aici.
