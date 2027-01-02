"""Robotul de bilete mari: în fiecare zi multe bilete de ~1.000, ~5.000 și ~10.000, pe hârtie, ca să vedem câte prindem.

Matematica (arhiva BSD, 4.689 de meciuri cu cote, 2025–2026): marja casei se adună pe fiecare selecție, așa că un bilet de
1.000 din selecții obișnuite are șansa de ~1 la 2.500; nicio piață nu a ieșit constant peste cotă în ambele jumătăți ale
perioadei. Singura pârghie reală e marja: robotul ia selecțiile cu cea mai mare șansă pentru cota lor (−ln p / ln cotă cât mai
mic, cu p = probabilitatea onestă, 90% piață fără marjă) și le preferă pe cele unde Superbet dă peste prețul corect. NG și Sub
2.5 / Sub 1.5 nu intră (în arhivă au ieșit cu 10–20% sub cotă). Biletele sunt variate (alt punct de pornire), un meci apare de
o singură dată în toată ziua (o selecție foarte sigură, de cel mult ``MAX_REUSE`` ori; două bilete au cel mult
``MAX_SHARED`` meciuri comune), cel mult 3 meciuri din aceeași ligă pe bilet. Rezultatele: ``stats_doc``."""

from __future__ import annotations

from betpredict.softwarn import soft as _soft

import json
import re
import math
import sqlite3
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple

from betpredict.builder import match_cap
from betpredict.builder.calea100 import BONUS_LEG, BONUS_MIN
from betpredict.store import repo
from betpredict.timeutil import canon_utc

KIND = "acca_super"
# (variantă, țintă, câte bilete pe zi, selecții min/max)
# SuperBonus Superbet: +25% din profit la 10 selecții de la 1.40, +5% pentru fiecare în plus (max. +100%). Cu marja obișnuită
# (~3% pe selecție) EV-ul biletului e ≈ 0.97^n × (1 + bonus) − 1: −8% la 10 selecții, ≈ −5% de la 12 la 22 (fără bonus: −30…−45%).
# De aceea: fiecare selecție de la LONG_MIN_ODDS (intră la bonus) și cel puțin 12 selecții pe bilet.
# 17.11: câteva bilete scurte de ~10 (se prind mai des) și restul lungi, toate din piețele recomandate (REC)
# (varianta, cota țintă, câte bilete pe zi, (min, max) selecții). Selecțiile recomandate sunt mici (~1.30–1.55), deci
# biletele lungi au nevoie de multe meciuri; Superbet primește până la 30 de evenimente pe bilet.
TIERS = (("s10", 10.0, 2, (6, 10)), ("s50", 50.0, 3, (10, 13)), ("s100", 100.0, 1, (10, 14)), ("s500", 500.0, 1, (14, 18)), ("s1000", 1000.0, 3, (17, 25)), ("s5000", 5000.0, 2, (20, 25)), ("s10000", 10000.0, 2, (22, 25)))
# Biletele lungi: 20–30 selecții, toate de cel puțin LONG_MIN_ODDS → SuperBonus +75…+100% din profit. Backtest pe arhivă
# (48.800 meciuri): 25 de favoriți la 1.35–1.45 au ieșit +46% (2020–24) și +121% (2024–26) cu bonus; aceleași bilete
# cu selecții la întâmplare 1.35–1.55: −46%. Bonusul face plusul, selecțiile trebuie doar să fie aproape de prețul corect.
# 28.12: regulamentul numără la bonus doar cotele de la 1,40 (nu 1,35, cum credeam), deci biletele cu bonus se fac de la 1,42.
LONG_MIN_ODDS = BONUS_LEG
LONG_MAX_ODDS = 1.65   # marja Superbet: ~4.5% la 1.30–1.60, ~8% la 1.60–2.20 (50.568 selecții decontate) → pe 20+ selecții contează
LONG_SPAN = 4.0       # la biletele lungi contează numărul de selecții (bonusul): 1.000 → 1.000–4.000
# 25.11: șansa biletului ≈ Π(1 + ROI selecție) / cota totală → fiecare „×2” peste țintă înjumătățește șansa, iar bonusul
# câștigă puțin înapoi. Biletele de 1.000 ieșeau la ~3.700 (20 de selecții minim), cele de 10.000 la ~15.000. Întâi se caută
# un bilet până la 1,5 × ținta, apoi 2 ×, abia apoi până la LONG_SPAN; 1.000 are voie de la 17 selecții (bonus +60%):
# replay pe cotele de închidere 13–23.11: 1.000 la 1,1 × țintă în loc de 2,5 × (șansă ×2,2, același EV cu marja reală).
LONG_SPANS = (1.5, 2.0, LONG_SPAN)
# 25.11: pe biletele lungi în joc GG −20% (71 selecții) și Peste 1.5 −17% (32); pe Superbet 30 de zile −7.8% / −11%: ies ca la biletul de ~10
LONG_EXCLUDE = {"YES", "OVER", "H2G13"}  # „Peste 1.5” intră totuși de la OVER_HI_MIN (filtrată pe formă), vezi long_ok
# 06.12 (reverificarea pe 3 săptămâni): R2 1–3 goluri la cote ≥1.35 — singurele care pot intra pe biletele lungi — −10,3% /
# −10,8% / −25,6% în cele trei perioade (13–24.11, 25.11–2.12, 3–5.12; 201 selecții), față de −3,7% sub 1.35 (rămâne pe ~10)
INTL = re.compile(r"international|nations league|world cup|qualif|friendl|euro 20|copa am|gold cup|africa cup", re.I)
INTL_PENALTY = 0.15   # internaționale și amicale: pe Superbet −8% față de +6% la cluburi (633 selecții recomandate) → mai rar pe bilete
INTL_CAP = {"short": 2, "mid": 3, "long": 4}
# Cupele naționale (audit pe segmente 25.11, închideri Superbet 13–24.11): marja Superbet cea mai mare (1X2 9,8% față de
# 7,2–7,8% la campionate, 5,6% top-5), toate piețele decontabile −5,1% față de aceeași piață în rest (41 de meciuri,
# 95%: −9,5%..−0,3%), negativ în ambele jumătăți (−4,3% / −6,6%); piețele biletelor −9% (28). Mai rar pe bilete, nu scoase.
CUP = re.compile(r"\bcup\b|\bcopa\b|coppa|coupe|pokal|ta[cç]a|kupa|puchar|beker", re.I)
CUP_NOT = re.compile(r"libertadores|sudamericana|champions|europa|conference|asian cup", re.I)  # competițiile continentale nu sunt cupe naționale
CUP_PENALTY = 0.10
# regulile de clasare oprite de verificarea săptămânală pe date noi (betpredict/builder/rule_check.py); se încarcă în build()
RULES_OFF: set = set()
CUP_CAP = {"short": 1, "mid": 2, "long": 3}
# Ligile secunde (nivelul 2: Championship, Segunda, Serie B, Ligue 2, 2. Bundesliga, Eerste Divisie, Brasileirão B,
# 1. Lig, Liga Portugal 2, Challenger Pro League, Superettan): la Superbet cornerele au ieșit peste preț
# („Peste” la cornere +1..+8 pp peste șansa din cotă în ambele jumătăți, 7 din 8 ligi pe plus), „0.5 goluri + 7.5 cornere”
# +19% (42; +15% / +20% pe jumătăți), restul ligilor −8% (92). Arhiva (7 sezoane): în ligile secunde cornerele trec de
# ce ar spune cota de goluri în 6 din 7 sezoane (+1,2 pp). Doar o preferință mică la ordine; șansa afișată nu se schimbă.
SECOND_DIV = frozenset({12, 34, 38, 88, 89, 94, 97, 100, 106, 107, 108})
CORNER_2ND_BONUS = 0.05
SHORT_MAX_ODDS = 1.65  # biletul de ~10: 6–9 selecții mici (structurile scurte cu selecții de 1.6–2.1 au ieșit cel mai prost)
# 10.12: „Prima repriză sub 1.5” sub cota 1.50 pierde la Superbet (închideri 13.11–10.12: 1.30–1.49 −6.6%, 882 meciuri;
# 1.50+ −0.1%, 865); pe biletul de ~10 intră doar de la 1.50
H1U15_MIN_ODDS = 1.50
# 11.12 (măsurat pe toate biletele Robotului din 19.11): GG 47 sel. promis 63% / intrat 49% (−22,5%), oaspete favorit 39 sel.
# 62% / 46% (−30,5%), Peste 1.5 26 sel. 71% / 58% (−19,3%) — ies de pe TOATE biletele Robotului (nu doar de pe ~10)
# 14.12 (analiza completă, fereastra curată de la 24.11): șansa dublă „12” −10,6% (n=1.175; promis 0,748 vs real 0,701) și
# „X2” −7,3% (n=843) ies și ele de peste tot (inclusiv piramida 1,45, care folosește robot_ok). „12”/„X2” apar doar la
# double_chance, deci verificarea doar pe selecție nu lovește alte piețe (verificat pe bazinul de predicții).
ROBOT_EXCLUDE = {"YES", "AWAY", "OVER", "12", "X2"}


def robot_ok(c) -> bool:
    return c.selection not in ROBOT_EXCLUDE


SHORT_EXCLUDE = {"YES", "OVER"}  # GG: 36% intrate față de 54% așteptat pe biletele de ~10; Peste 1.5: −11% pe Superbet (30 de zile)
# Biletul de ~10 se face întâi din piețele „de nivel A”, apoi, dacă nu ajung, din restul (23.11):
# favoriții 1.10–1.60 sunt aproape de prețul corect în arhivă (7 sezoane din 7: bilete de ~10 din favoriți 9.6% câștigate
# față de 6.4% din piețele de goluri), R1 sub 1.5 +8.9% pe Superbet (258), „0.5 goluri + 7.5 cornere” la cluburi +7.7%.
# Pe cotele de închidere Superbet 13–22.11: 12.3% bilete de ~10 câștigate față de 9.2% cu regulile vechi.
SHORT_TIER_A = {"H1U15", "HOME", "AWAY"}
SEL_CAP = {"YES": 4, "OVER": 3}  # Peste 1.5: −11% pe Superbet în ultimele 30 de zile (112): cel mult 3 pe bilet până se lămurește
SHORT_SEL_CAP = {"H2G13": 5, "H1U15": 3}  # R1 sub 1.5: cel mult 3 pe biletul de ~10 (nu tot biletul pe o piață; la fel de bun în test: 12.8%)  # R2 1–3 la ~1.30 e ușor pe minus în arhivă: pe biletul de ~10 cel mult 5, restul din alte piețe  # GG: −5% pe Superbet în ultimele zile, doar câteva pe un bilet
MAX_PER_SEL = 10      # pe un bilet, cel mult 12 selecții de același tip (dacă o piață e prost cotată, nu cade tot)
SHORT = {"s10"}       # biletele de ~10 au meciurile lor; un meci poate fi o dată pe un bilet de 10 și o dată pe unul lung
# 10.12 (cerut): 2–3 bilete de ~50 pe zi, din meciurile următoarelor 48 de ore, cu selecții diferite (două bilete de ~50 au
# cel mult MAX_SHARED meciuri comune). 10+ selecții de la 1.35 → SuperBonus +25…+40%; șansa ~1,5% pe bilet (~1 câștig pe lună).
MID = {"s50"}
DAILY = SHORT | MID  # biletele „zilei”: se numără pe zi, nu se înlocuiesc când se pierd
MID_PER_DAY = 3
MID_HORIZON_H = 48
MID_SPANS = (1.5, 2.0)
SPAN = 2.5            # cota biletului: de la țintă până la 2,5 × țintă
LEG_ODDS = (1.25, 2.30)  # A doua repriză 1-3 e pe la 1.30; pe biletele lungi selecțiile de la 1.40 aduc SuperBonusul
MIN_EV = -0.05        # sub atât marja e prea mare pe selecție
MAX_REUSE = 2         # doar pentru selecțiile foarte sigure (SAFE_P); celelalte apar o singură dată în toată ziua
SAFE_P = 0.80
MAX_SHARED = 2        # două bilete au în comun cel mult 2 meciuri: un rezultat-surpriză nu pierde toate biletele deodată
LEAGUE_CAP = 3
# (cel mult din aceeași ligă, cel mult în același interval de 2 ore): se încearcă în ordine, primul care dă bilet
DIVERSITY_SHORT = ((2, 3), (3, 4), (5, 99))
DIVERSITY_LONG = ((LEAGUE_CAP, 6), (LEAGUE_CAP, 99))
SHORT_LEAGUE_CAP = 5  # biletele de ~10 au doar meciurile zilei: în zilele cu puține ligi se acceptă până la 5 dintr-o ligă
HORIZON_H = 36        # Stil/ofertă clasică; biletele de ~10 iau doar meciurile zilei (vezi build)
LONG_HORIZON_H = 168  # biletele lungi au nevoie de ~25 de meciuri: iau din următoarele 7 zile (cât are oferta Superbet)
STAKE_U = 0.02        # ~2 lei la o bancă de 100 de unități
RULES_V = "rec9"       # versiunea regulilor; biletele neîncepute mai vechi se refac. 25.11: NU s-a schimbat (cerut: biletele deja generate rămân), regulile noi intră la biletele noi
MIN_TICKET_EV = -0.10  # cu SuperBonus inclus; biletele mai slabe nu se publică (mai bine mai puține, dar bune)
MARKETS = {"1x2", "double_chance", "over_under", "btts", "draw_no_bet", "ss", "bb", "sb"}
# Piețele recomandate (analiza din 17.11 pe 5 surse: football-data 48.826 meciuri / 7 sezoane, cote de închidere Superbet,
# predicțiile robotului, Bet Builder-ele Superbet, auditul din octombrie): (piața Superbet, selecția) → (piață, selecție,
# cotă min, cotă max, ROI măsurat micșorat). Șansa folosită = (1 + ROI) / cotă: prețul, cu cât a ieșit de fapt, fără modelul,
# care unde vedea „valoare” a pierdut −10…−31%.
# 10.12 (cerut): „Peste 1.5” și la cote mari (1.45–1.65), doar în meciurile fără formă ofensivă. Arhiva (22.793 de meciuri,
# 7 sezoane): piața o prețuiește corect (69,0% intrate față de 69,2%); când echipele vin după meciuri cu multe goluri
# (2,8–3,2 pe meci) intră cu 1,5 pp mai rar decât spune cota, după meciuri cu puține goluri (sub 2,4) cu 0,7–1,2 pp mai des.
# Superbet, ligi cu medie mică: −1,4% (94). Doar pe biletele de ~50 și lungi (bonus de la 1.35), nu pe ~10. Peste 1.65
# marja Superbet urcă la ~8%, de aceea plafonul (LONG_MAX_ODDS).
OVER_HI_MIN = 1.45
OVER_HI_MAX = 1.65
OVER_COLD_FORM = 2.4   # goluri pe meci (ambele echipe, ultimele 6 meciuri, media celor două)
REC = {
    ("A doua repriză - Interval goluri", "1-3"): ("ss", "H2G13", 1.25, 1.45, 0.03),
    ("A doua repriză - Interval goluri", "1-2"): ("ss", "H2G12", 1.45, 1.65, 0.0),  # Superbet +6.6% (119), pe ambele jumătăți ale zilelor
    ("Ambele echipe marchează (GG)", "Da"): ("btts", "YES", 1.50, 2.10, 0.015),  # 1.85–2.10 arhivă/Superbet; 1.50–1.80 Robot +2.5% (125)
    ("Total goluri", "Peste 1.5"): ("over_under", "OVER", 1.30, OVER_HI_MAX, 0.03, 1.5),  # istoricul Robotului: +5% (127 selecții, 78% intrate)
    # H1U15 (Prima repriză Sub 1.5) SCOS la 14.12.2026: măsurătoarea neutră pe producție (toată oferta, prețuri de
    # închidere) confirmă pierderea: banda 1.45–1.70 −6.8% (n=655, Wilson 95% complet sub zero), toate cotele −7.5% (n=1.371).
    ("Final", "1"): ("1x2", "HOME", 1.20, 1.45, 0.0),   # gazdă 1.35–1.45: +0.1% / +0.5% pe cele două perioade
    ("Final", "2"): ("1x2", "AWAY", 1.30, 1.60, 0.01),  # oaspete favorit 1.35–1.60: arhivă +1.9% (2020–24) / +2.5% (2024–26)
}
REC_COMBO_ROI = 0.0  # Peste 0.5 goluri & Peste 7.5 cornere, 1.40–1.60: arhivă +6.7% (354), noiembrie 52–60%: la zero
REC_ONLY = True
# Tipare pe ligi din arhiva de 48.800 de meciuri (2020–2026), care au ținut pe aproape toate sezoanele.
# Intră doar pe biletele lungi (egalurile au cote ~3: pe un bilet de ~10 ar fi prea riscante).
# (id ligă, ieșire „Final”) → (piață, selecție, cotă min, cotă max, ROI istoric, de unde vine)
LEAGUE_REC = {
    (100, "X"): ("1x2", "DRAW", 2.60, 3.40, 0.08, "Serie B: egal +8% (1.847 meciuri, 6/7 sezoane pe plus)"),
    (4, "2"): ("1x2", "AWAY", 1.30, 1.90, 0.08, "Serie A: oaspete favorit +8% (393 meciuri, 7/7 sezoane)"),
    (11, "2"): ("1x2", "AWAY", 1.30, 1.90, 0.10, "Turcia: oaspete favorit +16% (224 meciuri, 6/7 sezoane)"),
    (3, "1"): ("1x2", "HOME", 1.30, 1.70, 0.05, "La Liga: gazdă favorită +6% (445 meciuri, 5/7 sezoane)"),
    (24, "X"): ("1x2", "DRAW", 2.60, 3.40, 0.04, "Grecia: egal +5% (809 meciuri, 5/7 sezoane)"),
    (2, "X"): ("1x2", "DRAW", 2.60, 3.40, 0.04, "Portugalia: egal +4% (935 meciuri, 5/7 sezoane)"),
    (3, "X"): ("1x2", "DRAW", 2.60, 3.40, 0.04, "La Liga: egal +4% (1.108 meciuri, 5/7 sezoane)"),
}
LEAGUE_GRADE = "L"  # marcaj pe selecțiile din tiparele pe ligi (doar biletele lungi, au prioritate pe meciul lor)
# Piețele Stil Supersocial care au ieșit pe plus la cotele reale Superbet (audit 23.10.2026, 400+ rezultate fiecare):
# A doua repriză 1-3 goluri +5%, Cartonașe Sub 4.5 +2.6%, Gol în ambele reprize +0.9%, Cartonașe Sub 5.5 +1%. Restul au pierdut
# constant (−2% … −20%). Șansa folosită: cât au ieșit de fapt la cota lor (ROI micșorat), niciodată peste șansa modelului.
STIL_ROI = {"H2G13": 0.02, "YCU45": 0.0, "R1R2": 0.005, "YCU55": 0.0}


def leg_ok(c) -> bool:
    if c.odds_source != "superbet" or c.price_suspect or c.market not in MARKETS:
        return False
    if c.drift is not None and c.drift > 0.05:
        return False
    if not LEG_ODDS[0] <= c.odds <= LEG_ODDS[1] and getattr(c, "grade", None) != LEAGUE_GRADE:
        return False
    if c.market == "ss" and c.selection not in STIL_ROI and c.selection not in {v[1] for v in REC.values() if v[0] == "ss"} \
            and c.selection not in DISC_KEYS:
        return False
    if c.market == "sb" and c.selection not in DISC_KEYS:
        return False  # piață generală: doar cele trecute de probă
    if c.market == "btts" and c.selection == "NO":
        return False
    if c.market == "over_under" and c.selection == "UNDER" and (c.line or 0) <= 2.5:
        return False
    return c.ev_honest >= MIN_EV


def cost(c) -> float:
    """Cât „costă” selecția din șansa biletului pentru cota pe care o aduce (mai mic = mai bine); EV-ul pozitiv ajută."""
    p = max(1e-6, min(0.99, c.p_honest))
    return -math.log(p) / math.log(c.odds) - 0.5 * max(0.0, c.ev_honest)


def day_hours_ok(c) -> bool:
    """Doar meciuri de la 10:00 la 24:00 ora României: selecțiile de noapte au intrat 43% față de 69% cât era de așteptat."""
    from zoneinfo import ZoneInfo

    try:
        return datetime.fromisoformat((c.kickoff_utc or "").replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Bucharest")).hour >= SHORT_FROM_HOUR_RO
    except ValueError:
        return False


def is_intl(c) -> bool:
    return bool(INTL.search(getattr(c, "league", None) or ""))


# Două tipare din literatura despre piețele de pariuri, verificate pe arhivă (football-data, cote de închidere, 22 de ligi,
# favoriți 1.25–1.70, comparat în aceeași ligă/sezon/bandă de cotă/teren) și pe cotele de închidere Superbet (13–24.11):
# - echipele mari, populare (Franck, Verbeek & Nüesch 2011; Forrest & Simmons 2008: cote mai bune pe cluburile cu mulți fani):
#   favorit club mare +1.6% (3.423, interval −0.5…+3.7%), pe plus în 5 din 6 sezoane (și în 2026/27); Superbet +2.5% față de −10.6% (26 / 167)
# - supra-reacție la victoria la scor (Wheatcroft 2020; Vergin 2001): favorit care a câștigat ultimul meci la 3+ goluri −3.4%
#   (1.488, −6.8…+0.0%), pe minus în 4 din 6 sezoane (și în 2026/27); Superbet −23% (22)
# Efecte mici, cu intervale care ating zero: intră doar la clasare, la jumătate, nu schimbă șansa afișată.
LIT_BIG = 0.008
LIT_BLOWOUT = -0.017
LIT_ODDS = (1.25, 1.70)
BIG_CLUBS = re.compile(
    r"^(arsenal|chelsea|liverpool|manchester city|manchester united|tottenham hotspur|real madrid|fc barcelona|barcelona|"
    r"atl[eé]tico madrid|club atl[eé]tico de madrid|fc bayern m[uü]nchen|bayern munich|borussia dortmund|bayer 04 leverkusen|"
    r"juventus|ac milan|milan|inter|ssc napoli|napoli|as roma|roma|ss lazio|lazio|paris saint-germain|olympique de marseille|"
    r"afc ajax|psv eindhoven|feyenoord|sl benfica|benfica|fc porto|sporting cp|celtic|rangers|galatasaray|fenerbah[cç]e|"
    r"be[sş]ikta[sş]( jk)?|olympiacos( fc| piraeus)?|panathinaikos|aek athens|club brugge( kv)?|rsc anderlecht)$", re.I)


# SuperAvantaj (promoție Superbet, 26.11): pariul 1/2 pre-meci câștigă și dacă echipa conduce oricând cu 2 goluri. Arhiva
# (11.944 favoriți 1.20–1.70, 7 sezoane): doar din scorul la pauză/final ~0,55% din pariuri salvate → ROI −1,2% → −0,4%
# (limită de jos; cu „2-0 în minutul 60, apoi 2-2” e mai mult). La clasare: ca și cum șansa ar fi × (1 + SA_ADJ).
SA_ADJ = 0.012


def lit_adj(c) -> float:
    """Ajustarea din tiparele de mai sus (fracție din șansă), doar pentru favoriții 1X2 la cluburi."""
    if c.market != "1x2" or c.selection not in ("HOME", "AWAY") or not LIT_ODDS[0] <= c.odds <= LIT_ODDS[1] or is_intl(c):
        return 0.0
    ex = getattr(c, "extra", None) or {}
    team = c.home if c.selection == "HOME" else c.away
    adj = LIT_BIG if "bigclub" not in RULES_OFF and BIG_CLUBS.match((team or "").strip()) else 0.0
    if "blowout" not in RULES_OFF and (ex.get("last_margin") or 0) >= 3:
        adj += LIT_BLOWOUT
    if ex.get("sa"):
        adj += SA_ADJ
    return adj


def is_cup(c) -> bool:
    """Cupă națională (nu competiție continentală, nu meci de națională)."""
    name = getattr(c, "league", None) or ""
    return bool(CUP.search(name)) and not CUP_NOT.search(name) and not INTL.search(name)


def is_corner_2nd(c) -> bool:
    """„0.5 goluri + 7.5 cornere” într-o ligă secundă (nivelul 2)."""
    return c.market == "bb" and getattr(c, "league_id", None) in SECOND_DIV


# „0.5 goluri + 7.5 cornere” în meciurile de marți–joi (ora României): arhivă 2020–26 cu ~0,2 cornere mai puțin decât media
# echipelor și 65,9% intrate față de 68,4% așteptat (4.316 meciuri în fereastra biletelor, 7/7 sezoane, 15/17 ligi);
# pe Superbet 13–24.11 aceeași direcție (−0,4 cornere față de linia casei, 46 de meciuri; nesigur). Penalizare mică (~jumătate
# din efect): combinația din mijlocul săptămânii coboară în clasament, nu e exclusă.
MIDWEEK_COMBO_PENALTY = 0.05
MIDWEEK_DAYS = (1, 2, 3)  # marți, miercuri, joi


def is_midweek(c) -> bool:
    from zoneinfo import ZoneInfo

    try:
        return datetime.fromisoformat((c.kickoff_utc or "").replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Bucharest")).weekday() in MIDWEEK_DAYS
    except ValueError:
        return False


def is_corner_combo(c) -> bool:
    return c.market == "bb" and "cornere" in (c.selection or "").lower()


def _rank(c) -> float:
    # pe același meci, tiparul pe ligă (dovadă pe 7 sezoane) trece înaintea unei selecții generale cu cost apropiat
    a = lit_adj(c)
    lit = -math.log1p(a) / math.log(c.odds) if a and c.odds > 1 else 0.0  # ca și cum șansa ar fi × (1 + a)
    return (cost(c) - (0.08 if getattr(c, "grade", None) == LEAGUE_GRADE else 0.0) + (INTL_PENALTY if is_intl(c) else 0.0)
            + (CUP_PENALTY if "cup" not in RULES_OFF and is_cup(c) else 0.0)
            - (CORNER_2ND_BONUS if "corner2nd" not in RULES_OFF and is_corner_2nd(c) else 0.0) + OVR_RANK_W * ovr_gap(c) + lit
            + (MIDWEEK_COMBO_PENALTY if "midweek" not in RULES_OFF and is_corner_combo(c) and is_midweek(c) else 0.0))


def ovr_gap(c) -> float:
    """Marja Superbet a selecției la acest meci față de marja obișnuită a pieței (negativ = mai ieftină decât de obicei)."""
    ex = getattr(c, "extra", None) or {}
    o, t = ex.get("ovr"), ex.get("ovr_typ")
    return (o - t) / t if o and t else 0.0


def slot(c) -> Optional[int]:
    """Intervalul de 2 ore (ora României) în care începe meciul: pe biletul de ~10 nu vrem toate meciurile la aceeași oră."""
    from zoneinfo import ZoneInfo

    try:
        return datetime.fromisoformat((c.kickoff_utc or "").replace("Z", "+00:00")).astimezone(ZoneInfo("Europe/Bucharest")).hour // 2
    except ValueError:
        return None


def candidates(pool: Sequence, now: datetime, hours: int = HORIZON_H, until_utc: Optional[str] = None, per_match: bool = True) -> List:
    soon = canon_utc((now + timedelta(minutes=10)).isoformat())
    until = until_utc or canon_utc((now + timedelta(hours=hours)).isoformat())
    best: Dict[int, Any] = {}
    for c in pool:
        if not (soon < (c.kickoff_utc or "") <= until) or not leg_ok(c):
            continue
        key = c.match_id if per_match else (c.match_id, c.market, c.selection, c.line)
        if key not in best or _rank(c) < _rank(best[key]):
            best[key] = c
    return sorted(best.values(), key=_rank)


def build_one(pool: Sequence, target: float, legs_rng, start: int, used: Dict[int, int], made: Sequence[set] = (), span: float = SPAN,
              league_cap: int = 0, intl_cap: int = 99, sel_cap: Optional[Dict[str, int]] = None, slot_cap: int = 99,
              cup_cap: int = 99) -> Optional[List]:
    sel_cap = {**SEL_CAP, **(sel_cap or {})}
    league_cap = league_cap or LEAGUE_CAP
    legs: List = []
    leagues: Dict[Any, int] = {}
    total = 1.0
    order = list(pool[start:]) + list(pool[:start])
    maxo = max((c.odds for c in pool), default=1.0)
    mino = min((c.odds for c in pool), default=1.0)
    for c in order:
        if any(x.match_id == c.match_id for x in legs):
            continue  # o singură selecție pe meci (în zilele slabe, pe un meci pot fi mai multe variante recomandate)
        n = used.get(c.match_id, 0)
        if n >= (MAX_REUSE if c.p_honest >= SAFE_P else 1):
            continue  # meciul e deja pe alt bilet: se repetă doar o selecție foarte sigură, de cel mult 2 ori
        if n and any(c.match_id in m and len(m & {x.match_id for x in legs}) >= MAX_SHARED for m in made):
            continue  # ar face ca acest bilet să aibă prea multe meciuri comune cu unul deja făcut
        lg = c.league_id if c.league_id is not None else f"m{c.match_id}"
        if leagues.get(lg, 0) >= league_cap:
            continue
        if is_intl(c) and sum(1 for x in legs if is_intl(x)) >= intl_cap:
            continue
        if cup_cap < 99 and is_cup(c) and sum(1 for x in legs if is_cup(x)) >= cup_cap:
            continue  # cupele: marja cea mai mare, cel mult câteva pe bilet
        if sum(1 for x in legs if x.selection == c.selection) >= sel_cap.get(c.selection, MAX_PER_SEL):
            continue
        if slot_cap < 99 and sum(1 for x in legs if slot(x) == slot(c)) >= slot_cap:
            continue  # prea multe meciuri care încep în aceleași 2 ore
        if total * c.odds * (mino ** max(0, legs_rng[0] - len(legs) - 1)) > target * span:
            continue  # ar sări peste fereastră (și cu selecțiile minime care mai trebuie, la cota cea mai mică): una mai mică
        if total * c.odds * (maxo ** (legs_rng[1] - len(legs) - 1)) < target:
            continue  # cu ea, selecțiile rămase n-ar mai ajunge la țintă: o selecție mică intră doar dacă mai e loc
        legs.append(c)
        leagues[lg] = leagues.get(lg, 0) + 1
        total *= c.odds
        if total >= target and len(legs) >= legs_rng[0]:
            return legs
        if len(legs) >= legs_rng[1]:
            return None
    return None


def load_stil(conn: sqlite3.Connection, now: datetime) -> List:
    """Selecțiile Stil din piețele care au ieșit pe plus, cu cotă Superbet reală (nu estimată), ca selecții de bilet."""
    from betpredict.builder.pool import Cand
    from betpredict.experimental import supersocial as SS

    lift = SS.key_lift(conn)
    out = []
    for c in SS.candidates(conn, now, HORIZON_H):
        k = c["key"]
        if k not in STIL_ROI or c.get("est") or not c.get("odds"):
            continue
        p = min(SS.realistic_p(c, lift), (1 + STIL_ROI[k]) / c["odds"])
        out.append(Cand(prediction_id=0, match_id=c["match_id"], league_id=c.get("league_id"), league=None,
                        kickoff_utc=c["kickoff_utc"], home=c.get("home"), away=c.get("away"), market="ss", line=0.0, selection=k,
                        odds=c["odds"], p=p, ev=p * c["odds"] - 1, grade="B", confidence=0, p_market=p, odds_source="superbet"))
    return out


# 27.11 (audit): la 0,98 regula scotea 84% din favoriții 1.2–1.8 (nivel A, SuperAvantaj); cei scoși au ieșit +0,1% ± 10,5% (175)
# la închiderea Superbet, cei păstrați −9% (33) — regula nu avea sprijin. Rămâne doar ca plasă pentru prețuri clar proaste.
PIN_MIN_RATIO = 0.92   # cota Superbet / prețul corect Pinnacle: sub atât selecția 1X2 nu intră
PIN_MAX_AGE_H = 3      # „preț corect sau peste” (intră și în afara ferestrelor) se spune doar pe o cotă Pinnacle proaspătă
PIN_FLOOR_AGE_H = 72   # plasa pentru prețuri proaste: Pinnacle se scrie doar când se schimbă, deci o cotă mai veche e încă valabilă
                       # (28.12: cu 3 h, 176 din 414 selecții 1X2 cu cotă Pinnacle treceau neverificate, 18 dintre ele sub 0,92)
PIN_VALUE_RATIO = 1.00 # la preț corect sau peste, un favorit 1.35–1.80 intră și în afara ferestrelor istorice
PIN_WINDOW = (1.35, 1.80)
OUT_1X2 = {"1": "HOME", "X": "DRAW", "2": "AWAY"}


def pin_fair(conn: sqlite3.Connection, match_ids: Sequence[int], now: datetime, max_age_h: float = PIN_MAX_AGE_H) -> Dict[Tuple[int, str], float]:
    """Șansa corectă (fără marjă) după ultima cotă Pinnacle 1X2 dinainte de acum, pe meci și ieșire (HOME/DRAW/AWAY)."""
    out: Dict[Tuple[int, str], float] = {}
    ids = list(set(match_ids))
    at = canon_utc(now.isoformat())
    old = canon_utc((now - timedelta(hours=max_age_h)).isoformat())
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        last: Dict[int, Dict[str, Tuple[str, float]]] = {}
        for mid, oc, dec, obs in conn.execute(
                f"""SELECT match_id, UPPER(outcome), decimal, observed_at FROM odds_snapshot WHERE source='bsd:pinnacle' AND market='1x2'
                    AND observed_at<=? AND observed_at>=? AND match_id IN ({",".join("?" * len(chunk))})""", (at, old, *chunk)):
            if dec and dec > 1 and (oc not in last.setdefault(mid, {}) or obs > last[mid][oc][0]):
                last[mid][oc] = (obs, float(dec))
        for mid, d in last.items():
            if {"HOME", "DRAW", "AWAY"} <= set(d):
                inv = sum(1 / d[k][1] for k in ("HOME", "DRAW", "AWAY"))
                for k in ("HOME", "DRAW", "AWAY"):
                    out[(mid, k)] = (1 / d[k][1]) / inv
    return out


# ------------------------------------------------------------------ calibrarea șansei pe selecție
# 19.11: vechea șansă (1 + ROI/2) / cotă a promis 71% pe selecțiile biletelor de ~10 și au intrat 49% (53 de selecții, multe
# noaptea și la internaționale). Acum șansa vine din cât au intrat de fapt selecțiile pieței la cotele de închidere Superbet
# (ultimele CAL_DAYS zile, doar meciuri deja jucate), pe segment (cluburi/internaționale × zi/noapte), micșorată Bayes spre
# „aproape de prețul corect” (CAL_Q0) cu CAL_K câștiguri virtuale la fiecare nivel: toate piețele → piața → piața pe segment.
# q = câte au intrat / Σ(1/cotă) (1 = exact la cotă); șansa = q / cotă × ajustarea pentru marja meciului.
CAL_DAYS = 45
CAL_K = 120.0          # replay 13–18.11 (471 selecții de zi): K mic (60) urmărește zgomotul primelor zile; 120 e mai aproape de rezultate
CAL_Q0 = 1.0           # fără date: exact la cotă (piețele recomandate au ieșit aproape de prețul de închidere; media generală e −6%)
CAL_Q_MAX = 1.0        # niciodată peste preț: oricât de bine ar fi ieșit pe puține zile, nu afișăm avantaj (marja e reală)
CAL_Q_MIN = 0.75
# Șansa AFIȘATĂ (pe bilet, pe selecție, în lista recomandată): audit 25.11 — selecțiile biletelor de la 19.11 au intrat
# 0,606 față de 0,654 promis (raport 0,93 ± 0,04; R1 sub 1.5 0,97, combinația cu cornere ~1,0). Clasarea rămâne pe
# p_honest; ce vede omul e micșorat cu marja casei, ca să nu promitem mai mult decât iese.
SHOW_Q = 0.95


def shown_p(p: float) -> float:
    return min(0.99, p) * SHOW_Q
# Marja pe meci față de media pieței NU intră în șansă: în replay (13–18.11, 465 de selecții pe treimi de marjă) intrarea față de
# cotă a fost 1.03 / 1.00 / 1.07 de la marja mică la cea mare — niciun semnal măsurabil. Rămâne doar ca departajare la clasare
# (la șanse egale, prețul mai puțin încărcat) și în explicații.
OVR_RANK_W = 1.0
SEGMENTS = ("club_day", "club_night", "intl_day", "intl_night")
# piața complementară din care se calculează marja Superbet pe meci (suma 1/cotă pe toate ieșirile)
COMPLEMENT: Dict[Tuple[str, str], Tuple[Tuple[str, str], ...]] = {
    ("Final", "1"): (("Final", "X"), ("Final", "2")),
    ("Final", "2"): (("Final", "X"), ("Final", "1")),
    ("Total goluri", "Peste 1.5"): (("Total goluri", "Sub 1.5"),),
    ("Prima repriză - Total goluri", "Sub 1.5"): (("Prima repriză - Total goluri", "Peste 1.5"),),
    ("Ambele echipe marchează (GG)", "Da"): (("Ambele echipe marchează (GG)", "Nu"),),
    ("A doua repriză - Interval goluri", "1-3"): (("A doua repriză - Total goluri", "Sub 0.5"), ("A doua repriză - Total goluri", "Peste 3.5")),
    ("A doua repriză - Interval goluri", "1-2"): (("A doua repriză - Total goluri", "Sub 0.5"), ("A doua repriză - Total goluri", "Peste 2.5")),
}
CAL_MARKETS = sorted({k[0] for k in COMPLEMENT} | {x[0] for v in COMPLEMENT.values() for x in v})


def segment(league: Optional[str], kickoff_utc: Optional[str]) -> str:
    from betpredict.builder.rec_monitor import is_intl_league, is_night

    return ("intl" if is_intl_league(league) else "club") + ("_night" if is_night(kickoff_utc) else "_day")


def overround(prices: Dict[Tuple[str, str], float], key: Tuple[str, str]) -> Optional[float]:
    """Marja Superbet pe meci pentru selecția ``key``: Σ 1/cotă pe ieșirea aleasă și complementul ei (None dacă lipsește)."""
    own = prices.get(key)
    comp = [prices.get(x) for x in COMPLEMENT.get(key, ())]
    if not own or own <= 1 or not comp or not all(x and x > 1 for x in comp):
        return None
    return 1 / own + sum(1 / x for x in comp)  # type: ignore[operator]


def _shrink(won: float, inv: float, parent: float, k: Optional[float] = None) -> float:
    k = CAL_K if k is None else k
    return (won + k * parent) / (inv + k)


def leg_calibration(conn: sqlite3.Connection, now: datetime, days: int = CAL_DAYS) -> Dict[str, Any]:
    """Cât au intrat piețele recomandate la cotele de închidere Superbet (meciuri jucate în ultimele ``days`` zile, până la
    acum − 3 h): q pe piață și segment, micșorat ierarhic. ``q[(key, seg)]`` = multiplicatorul față de 1/cotă."""
    from betpredict.builder.rec_monitor import settle

    lo = canon_utc((now - timedelta(days=days)).isoformat())
    hi = canon_utc((now - timedelta(hours=3)).isoformat())
    try:
        rows = conn.execute(
            f"""SELECT s.match_id, s.market_name, s.outcome, MAX(s.price), m.ft_home, m.ft_away, m.ht_home, m.ht_away, m.kickoff_utc, l.name
                FROM sb_offer_close s JOIN match m ON m.id=s.match_id LEFT JOIN league l ON l.id=m.league_id
                WHERE m.status='finished' AND m.ft_home IS NOT NULL AND m.kickoff_utc>=? AND m.kickoff_utc<?
                  AND s.market_name IN ({",".join("?" * len(CAL_MARKETS))})
                GROUP BY s.match_id, s.market_name, s.outcome""", (lo, hi, *CAL_MARKETS)).fetchall()
    except sqlite3.OperationalError:
        rows = []
    per: Dict[int, Dict[str, Any]] = {}
    for mid, mn, oc, pr, fh, fa, hh, ha, ko, lg in rows:
        d = per.setdefault(mid, {"p": {}, "r": (fh, fa, hh, ha), "seg": segment(lg, ko)})
        if pr:
            d["p"][(mn, oc)] = float(pr)
    acc: Dict[Any, List[float]] = {}

    def add(k, won, inv):
        a = acc.setdefault(k, [0, 0.0, 0.0])
        a[0] += 1; a[1] += won; a[2] += inv  # noqa: E702

    for d in per.values():
        for key, spec in REC.items():
            pr = d["p"].get(key)
            if not pr or not spec[2] <= pr <= spec[3]:
                continue
            won = settle(key[0], key[1], *d["r"])
            if won is None:
                continue
            for k in ("all", ("seg", d["seg"]), key, (key, d["seg"])):
                add(k, int(won), 1 / pr)
    get = lambda k: acc.get(k, [0, 0.0, 0.0])  # noqa: E731
    q_all = _shrink(get("all")[1], get("all")[2], CAL_Q0)
    g = {s: _shrink(get(("seg", s))[1], get(("seg", s))[2], q_all) / q_all for s in SEGMENTS}
    q: Dict[Any, float] = {}
    n: Dict[Any, Tuple[int, int]] = {}
    for key in REC:
        q_m = _shrink(get(key)[1], get(key)[2], q_all)
        for s in SEGMENTS:
            a = get((key, s))
            q[(key, s)] = max(CAL_Q_MIN, min(CAL_Q_MAX, _shrink(a[1], a[2], q_m * g[s])))
            n[(key, s)] = (int(a[0]), int(a[1]))
    return {"q": q, "n": n, "g": g, "q_all": q_all, "days": days, "selections": int(get("all")[0])}


DISC_KEYS: set = set()  # piețele găsite singur și trecute de probă (betpredict/builder/discovery.py)


LAST_MATCH_DAYS = 30


def last_margins(conn: sqlite3.Connection, wanted: Sequence[Tuple[Optional[int], Optional[str]]]) -> Dict[Tuple[int, str], int]:
    """(echipă, ora meciului) → diferența de goluri a echipei în ultimul ei meci terminat dinainte (orice competiție, din
    ultimele LAST_MATCH_DAYS zile). O singură citire pe intervalul de date (indexul pe ora de start), nu una pe echipă."""
    want = [(t, k) for t, k in wanted if t is not None and k]
    if not want:
        return {}
    try:
        since = canon_utc((datetime.fromisoformat(min(k for _, k in want).replace("Z", "+00:00")) - timedelta(days=LAST_MATCH_DAYS)).isoformat())
    except ValueError:
        return {}
    teams = {t for t, _ in want}
    hist: Dict[int, List[Tuple[str, int]]] = {}
    for ko, h, a, fh, fa in conn.execute("SELECT kickoff_utc, home_id, away_id, ft_home, ft_away FROM match WHERE kickoff_utc>=? AND kickoff_utc<? "
                                         "AND status='finished' AND ft_home IS NOT NULL AND ft_away IS NOT NULL ORDER BY kickoff_utc",
                                         (since, max(k for _, k in want))):
        if h in teams:
            hist.setdefault(h, []).append((ko, int(fh - fa)))
        if a in teams:
            hist.setdefault(a, []).append((ko, int(fa - fh)))
    out: Dict[Tuple[int, str], int] = {}
    for t, k in want:
        try:
            lo = canon_utc((datetime.fromisoformat(k.replace("Z", "+00:00")) - timedelta(days=LAST_MATCH_DAYS)).isoformat())
        except ValueError:
            continue
        prev = [m for ko, m in hist.get(t, []) if lo <= ko < k]
        if prev:
            out[(t, k)] = prev[-1]
    return out


def cold_form(conn: sqlite3.Connection, rows: Sequence) -> Dict[int, bool]:
    """Meciurile în care echipele au, în ultimele 6 meciuri terminate (cel puțin 5 fiecare), în medie mai puțin de
    OVER_COLD_FORM goluri pe meci (media celor două echipe)."""
    out: Dict[int, bool] = {}
    for r in rows:
        avgs = []
        for t in (r["home_id"], r["away_id"]):
            if t is None:
                break
            g = [x[0] for x in conn.execute(
                """SELECT ft_home+ft_away FROM match WHERE (home_id=? OR away_id=?) AND ft_home IS NOT NULL AND kickoff_utc<?
                   ORDER BY kickoff_utc DESC LIMIT 6""", (t, t, r["kickoff_utc"]))]
            if len(g) < 5:
                break
            avgs.append(sum(g) / len(g))
        out[r["match_id"]] = len(avgs) == 2 and sum(avgs) / 2 < OVER_COLD_FORM
    return out


def long_ok(c) -> bool:
    """Selecție bună pentru biletele de ~50 și lungi (piețele scoase de acolo, cu excepția „Peste 1.5” la cotă mare)."""
    return c.selection not in LONG_EXCLUDE or (c.selection == "OVER" and c.odds >= OVER_HI_MIN)


def load_recommended(conn: sqlite3.Connection, now: datetime) -> List:
    """Selecțiile din piețele recomandate, din oferta Superbet citită pentru următoarele ``HORIZON_H`` ore."""
    import re

    from betpredict.builder.pool import Cand
    from betpredict.ingest.superbet import SB_LIVE

    lo = canon_utc((now + timedelta(minutes=10)).isoformat())
    hi = canon_utc((now + timedelta(hours=LONG_HORIZON_H)).isoformat())
    rows = conn.execute(
        """SELECT o.match_id, o.market_name, o.outcome, MAX(o.price) AS price, m.kickoff_utc, m.home_name, m.away_name,
                  m.league_id, l.name AS league, m.home_id, m.away_id
           FROM sb_offer o """ + SB_LIVE + """ JOIN match m ON m.id=o.match_id LEFT JOIN league l ON l.id=m.league_id
           WHERE m.kickoff_utc>? AND m.kickoff_utc<=? GROUP BY o.match_id, o.market_name, o.outcome""", (lo, hi)).fetchall()
    out = []
    from betpredict.builder import discovery
    from betpredict.builder.rec_monitor import COMBO, market_stats

    from betpredict.builder import market_settle as MS

    disc = discovery.active_specs(conn)  # piețe noi, active după probă: intră ca piețele recomandate
    disc_sb = discovery.active_sb(conn)  # piețe generale (orice tip Superbet) active după probă
    sb_teams: Dict[int, Any] = {}
    DISC_KEYS.clear()
    DISC_KEYS.update(v[1] for v in disc.values())
    DISC_KEYS.update(disc_sb)
    rec_all = {**disc, **REC}

    live = market_stats(conn, REC, (1.40, 1.60), now)
    off = {k for k, v in live.items() if v.get("off")}  # piețe care pierd clar în ultimele 30 de zile: stau pe bară
    try:  # raportul de sănătate (08.12): scoate piețele care pierd sigur și micșorează șansa celor care promit prea mult
        from betpredict.builder import health_report as HR

        off |= HR.blocked_keys(conn, now)
        corr = HR.corrections(conn)
    except Exception as exc:  # noqa: BLE001
        _soft("raport sănătate", exc)
        corr = {}
    from betpredict.ingest.corners import blind_leagues

    no_corners = blind_leagues(conn, now)  # ligi fără cornere în BSD: combinația cu cornere nu s-ar mai deconta
    fids = [r["match_id"] for r in rows if r["market_name"] == "Final"]
    fair, floor = pin_fair(conn, fids, now), pin_fair(conn, fids, now, PIN_FLOOR_AGE_H)
    cal = leg_calibration(conn, now)
    prices: Dict[int, Dict[Tuple[str, str], float]] = {}
    for r in rows:
        if r["price"]:
            prices.setdefault(r["match_id"], {})[(r["market_name"] or "", r["outcome"] or "")] = float(r["price"])
    typ: Dict[Tuple[str, str], float] = {}  # marja obișnuită a pieței acum (mediana pe meciurile din ofertă)
    for key in COMPLEMENT:
        vals = sorted(o for o in (overround(d, key) for d in prices.values()) if o)
        if vals:
            typ[key] = vals[len(vals) // 2]

    cold = cold_form(conn, [r for r in rows if r["market_name"] == "Total goluri" and r["outcome"] == "Peste 1.5"
                            and float(r["price"] or 0) >= OVER_HI_MIN])
    margins = last_margins(conn, [(r[t], r["kickoff_utc"]) for r in rows if r["market_name"] == "Final" for t in ("home_id", "away_id")])
    try:  # meciurile cu SuperAvantaj Superbet (1/2 câștigă și dacă echipa conduce oricând cu 2 goluri)
        sa_ids = {r[0] for r in conn.execute("SELECT match_id FROM sb_flags WHERE sa=1")}
    except sqlite3.Error:
        sa_ids = set()

    def mk(r, market, sel, price, p, grade, line=0.0, key=None, seg=None, q=None, why=None):
        if sel in corr:  # piața promite constant mai mult decât intră pe biletele Robotului: șansa mai mică (doar în jos)
            p = p * corr[sel]
        ovr = overround(prices.get(r["match_id"], {}), key) if key else None
        c = Cand(prediction_id=0, match_id=r["match_id"], league_id=r["league_id"], league=r["league"], kickoff_utc=r["kickoff_utc"],
                 home=r["home_name"], away=r["away_name"], market=market, line=line, selection=sel, odds=price, p=p,
                 ev=p * price - 1, grade=grade, confidence=0, p_market=p, odds_source="superbet")
        if market == "1x2" and sel in ("HOME", "AWAY"):
            c.extra["last_margin"] = margins.get((r["home_id"] if sel == "HOME" else r["away_id"], r["kickoff_utc"]))
            c.extra["sa"] = r["match_id"] in sa_ids
        c.extra.update({"seg": seg, "q": q, "ovr": ovr, "ovr_typ": typ.get(key) if key else None, "cal_n": cal["n"].get((key, seg)) if key else None,
                        "cal_days": cal["days"], "why": why})
        return c

    for r in rows:
        mn, oc, price = r["market_name"] or "", r["outcome"] or "", float(r["price"] or 0)
        seg = segment(r["league"], r["kickoff_utc"])
        g = cal["g"].get(seg, 1.0)
        pf = fair.get((r["match_id"], OUT_1X2.get(oc, ""))) if mn == "Final" else None
        old = floor.get((r["match_id"], OUT_1X2.get(oc, ""))) if mn == "Final" else None
        if old is not None and price * old < PIN_MIN_RATIO:
            continue  # Superbet plătește vizibil sub prețul corect Pinnacle: marja ar mânca bonusul
        if pf is not None and price * pf >= PIN_VALUE_RATIO and OUT_1X2.get(oc) != "DRAW" and PIN_WINDOW[0] <= price <= PIN_WINDOW[1] \
                and (r["league_id"], oc) not in LEAGUE_REC:
            # favorit plătit la prețul corect Pinnacle sau peste: jumătate Pinnacle, jumătate cât au intrat selecțiile la cota lor
            p = min(0.97, (pf + min(CAL_Q_MAX, cal["q_all"] * g) / price) / 2)
            out.append(mk(r, "1x2", OUT_1X2[oc], price, p, "P", key=(mn, oc), seg=seg, why="pinnacle"))
            continue
        spec = rec_all.get((mn, oc))
        lspec = LEAGUE_REC.get((r["league_id"], oc)) if mn == "Final" else None
        grade = "B"
        if lspec:
            market, sel, a, b, roi, _why = lspec
            grade = LEAGUE_GRADE
            if not a <= price <= b and spec:  # în afara ferestrei tiparului: poate intra ca selecție generală
                market, sel, a, b, roi = spec[:5]
                grade = "B"
        elif spec:
            if (mn, oc) in off:
                continue
            market, sel, a, b, roi = spec[:5]
            if sel == "OVER" and price >= OVER_HI_MIN and not cold.get(r["match_id"]):
                continue  # „Peste 1.5” la cotă mare doar când echipele nu vin după meciuri cu multe goluri
        else:
            sbk = None
            if disc_sb:  # piață generală găsită de Robot (cheie canonică, echipele → {H}/{A})
                t = sb_teams.setdefault(r["match_id"], MS.teams(prices.get(r["match_id"], {}), r["home_name"]))
                k = MS.key_of(MS.canon(mn, t), MS.canon(oc, t))
                sbk = k if k in disc_sb else None
            if sbk:
                market, sel, (a, b), roi = "sb", sbk, disc_sb[sbk], 0.0
            else:
                text = mn if mn.strip().lower() == oc.strip().lower() else f"{mn} {oc}"
                if not re.fullmatch(r"peste 0\.5 goluri; peste 7\.5 cornere", re.sub(r"\s+", " ", text.lower().replace(",", ".").strip())):
                    continue
                if COMBO in off or r["league_id"] in no_corners:
                    continue
                market, sel, a, b, roi = "bb", f"{mn}|{oc}", 1.40, 1.60, REC_COMBO_ROI
        if not a <= price <= b:
            continue
        key = (mn, oc) if spec and grade == "B" else None
        if key:
            # cheile activate de discovery nu sunt în REC, deci leg_calibration nu le
            # populează q: fără istoric de calibrare intră cu șansa implicită, ca în
            # ramura fără cheie de mai jos (20.12.2026: KeyError pe H2O15 a oprit
            # super_refill, brief-ul și recomandatele)
            q = cal["q"].get((key, seg), min(CAL_Q_MAX, CAL_Q0 * g))
            p = min(0.97, q / price)
        elif grade == LEAGUE_GRADE:  # tipar pe ligă (7 sezoane): jumătate din plusul istoric, cu efectul segmentului
            q = min(CAL_Q_MAX, (1 + roi / 2) * g)
            p = min(0.97, q / price)
        else:
            q = min(CAL_Q_MAX, CAL_Q0 * g)
            p = min(0.97, q / price)
        if pf is not None:
            p = min(0.97, (p + pf) / 2)  # 1X2 cu Pinnacle: jumătate calibrarea, jumătate prețul corect al meciului
        out.append(mk(r, market, sel, price, p, grade, line=float(spec[5]) if spec and len(spec) > 5 and grade == "B" else 0.0,
                      key=key or ((mn, oc) if mn == "Final" else None), seg=seg, q=q, why="liga" if grade == LEAGUE_GRADE else "tipar"))
    return out


SHORT_FROM_HOUR_RO = 10  # biletele de ~10: doar meciuri de la ora 10 (ora României) până la miezul nopții
TICKETS_RESET_AT = "2026-11-19T06:45:00Z"  # nou început (cerut): biletele Robotului de dinainte nu mai apar și nu intră în statistică
SHORT_PER_DAY = 4     # biletele de ~10 ale zilei: până la 4 (cerut 23.11), meciuri diferite, doar din ziua curentă; mai puține dacă nu ajung meciurile
# 10.12 (cerut): fără „variante în plus” noi; cele deja în joc rămân până se termină.
# 26.11 (cerut): componența fixă a biletelor lungi în joc: 2 × 100+, 1 × 500+, 1 × 1.000+, 1 × 10.000+. Când se pierde
# (sau se termină) unul, la următoarea rulare vine altul pe aceeași țintă. „Variantele în plus” (buton în aplicație) sunt
# un al doilea set cu aceeași componență, marcat notes.extra, cu meciurile lui (se pot repeta față de setul principal).
# 28.12 (cerut): un singur bilet de 500+ în joc, pe toate seturile Robotului la un loc (înainte 3 principale + 10 de test). Se
# face cel de ~500, care iese cel mai des dintre ele; cele deja în joc rămân, iar altul nou vine abia după ce s-au terminat toate.
LONG_COMP = {"s100": 2, "s500": 1}
BIG = ("s500", "s1000", "s5000", "s10000")
BIG_MAX = 1
EXTRA_COMP: Dict[str, int] = {}
# 13.12 (cerut): subcategoria „Test” — doar cote 100+, ~15 în joc, complet separată de setul principal și de
# „variante în plus” (notes.test), cu urmărirea ei în stats_doc. Când se termină unul, la următoarea rulare vine
# altul pe aceeași țintă. Scopul e doar măsurarea: efectul jucării mai multor variante constant, fără să
# amestece cifrele principale.
TEST_COMP = {"s100": 5}  # 28.12: fără 500+ (182 de bilete terminate pe toate seturile, 0 câștigate, așteptat sub 0,1: nu măsoară nimic)
# 14.12 (decizie Alin + analiza completă): varianta de test „R4-3” — 3 selecții din piețele măsurate cel mai bine în
# fereastra curată (șansă dublă 1X, pariul fără egal pe gazdă, Sub 3,5/4,5; fără 1X2 gazdă), cote 1,25–1,80, alese
# după probabilitatea calibrată a modelului (NU după EV), cel mult 6 bilete pe zi, meciuri disjuncte între biletele
# zilei. Stă în subcategoria Test (notes.test + notes.variant="r4-3"), cu statistici separate de Test-ul 100+.
# Replay 24.11–11.12: 49,0% intrate, ROI +7,2% — IN-SAMPLE; citirea se face după 100 de bilete decontate,
# promovare doar cu ROI ≥ 0 și limita de jos a intervalului peste −10%. Nicio schimbare de regulă în fereastră.
# 28.12 (cerut de Alin): oprită, fără progres — 17 câștigate din 68 față de ~21 așteptate, −45% la miză egală.
# Nu se mai construiesc bilete; cele vechi rămân în bază și în statistici.
R43_ON = False
R43_VARIANT = "r43"
R43_NOTE = "r4-3"
R43_PER_DAY = 6
R43_LEGS = 3
R43_BAND = (1.25, 1.80)
R43_PER_LEAGUE = 2
LONG_ACTIVE = 5       # biletele lungi: mereu cel mult 5 în joc; când se pierde/termină unul, vine altul în loc
LONG_CYCLE = ("s100", "s500", "s1000", "s5000", "s10000")  # cerut 21.11: și 100 și 500, în același număr de bilete în joc
LONG_MAX = 10          # în zilele bogate (weekend / multe meciuri bune) până la 10 bilete lungi în joc
RICH_MATCHES = 120     # câte meciuri cu selecții potrivite pentru biletele lungi fac o zi „bogată”
PREVIEW_KEY = "super.preview.2511"  # biletele lungi „de probă” cu regulile din 25.11 (o singură dată)
LONG_MATCHES_PER = 22  # un bilet lung în plus doar dacă rămân ~22 de meciuri nefolosite pe celelalte bilete lungi


def _ticket_matches(conn: sqlite3.Connection, ids: Sequence[int]) -> Tuple[Dict[int, int], List[set]]:
    used: Dict[int, int] = {}
    sets: List[set] = []
    for tid in ids:
        ms = {r[0] for r in conn.execute("SELECT match_id FROM ticket_leg WHERE ticket_id=?", (tid,))}
        sets.append(ms)
        for m in ms:
            used[m] = used.get(m, 0) + 1
    return used, sets


# 03.12 (analiza pe meciurile de după 25.11): R1 sub 1.5 (+1,8% → −12,2%) și combinația cu cornere (+7,8% → −8,1%) n-au ținut;
# stabile în ambele perioade: favoriții (cu SuperAvantaj −2,9% / −2,7%) și selecțiile la cote mici 1.20–1.35 (−1,5% / −1,8%),
# unde marja Superbet e cea mai mică. Biletul de ~10 întâi din acestea: 12,0% / 17,2% câștigate față de 9,5% / 5,0% cu nivelul
# A vechi (cotele de închidere Superbet, 13–24.11 și 25.11–2.12, separat).
SHORT_TIER_A_MAX_ODDS = 1.35
SHORT_TIER_A_SB_MAX = 1.45


def tier_a(cands: Sequence) -> List:
    """Selecțiile de nivel A pentru biletul de ~10: favorit gazdă/oaspete sau orice selecție recomandată la cel mult 1.35."""
    return [c for c in cands if (c.market == "1x2" and c.selection in ("HOME", "AWAY")) or c.odds <= SHORT_TIER_A_MAX_ODDS
            # piețele găsite singur de Robot și confirmate pe meciuri noi (06.12: „Total goluri asiatice: Sub 3.75”, +0,9% pe 223, la ~1.33)
            or (c.market == "sb" and c.odds <= SHORT_TIER_A_SB_MAX)]


def build(conn: sqlite3.Connection, today: date, now: Optional[datetime] = None, pool: Optional[Sequence] = None) -> Dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    given_pool = pool  # bazinul primit explicit (teste); în producție R4-3 își ia bazinul de predicții separat
    try:  # o dată pe săptămână: regulile de clasare contrazise clar de meciurile noi se opresc singure
        from betpredict.builder import rule_check

        upd = rule_check.weekly_update(conn, now)
        if upd:
            print(f"verificarea regulilor {upd['week']}: oprite {upd['off'] or 'niciuna'}")
        RULES_OFF.clear()
        RULES_OFF.update(rule_check.off_rules(conn))
    except Exception as exc:  # noqa: BLE001 — verificarea nu oprește biletele
        _soft("verificarea regulilor", exc)
    start = canon_utc(now.isoformat())
    with conn:
        # nou început: biletele de dinainte de reset ies din joc (rămân în bază, nu mai apar și nu se numără)
        if start >= TICKETS_RESET_AT:
            conn.execute("UPDATE ticket SET status='replaced' WHERE kind=? AND status='pending' AND created_at<?", (KIND, TICKETS_RESET_AT))
        # 10.12 (cerut, o singură dată): toate biletele mari neîncepute (și variantele în plus) se refac cu regulile noi
        if not repo.get_state(conn, REGEN_KEY):
            n = regen_big(conn, KIND, start, DAILY)
            repo.set_state(conn, REGEN_KEY, json.dumps({"at": start, "replaced": n}))
        # biletele făcute cu reguli mai vechi se refac, dacă niciun meci de pe ele n-a început
        for t in conn.execute("SELECT id, notes FROM ticket WHERE kind=? AND status='pending'", (KIND,)).fetchall():
            if json.loads(t[1] or "{}").get("rules") == RULES_V:
                continue
            first = conn.execute("SELECT MIN(m.kickoff_utc) FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE l.ticket_id=?", (t[0],)).fetchone()[0]
            if first and first > start:
                conn.execute("UPDATE ticket SET status='replaced' WHERE id=?", (t[0],))
    cur_rules = lambda n: json.loads(n or "{}").get("rules") == RULES_V  # noqa: E731
    daily_rows = [r for r in conn.execute("SELECT id, notes, variant FROM ticket WHERE kind=? AND day=? AND variant IN ({}) AND status!='replaced'".format(
        ",".join("?" * len(DAILY))), (KIND, today.isoformat(), *sorted(DAILY))).fetchall() if cur_rules(r[1])]
    short_today = [r[0] for r in daily_rows if r[2] in SHORT]
    mid_today = [r[0] for r in daily_rows if r[2] in MID]
    # biletele de ~50 încă în joc (și cele de ieri, pe 48 de ore): cele noi au alte selecții
    mid_live = sorted(set(mid_today) | {r[0] for r in conn.execute("SELECT id FROM ticket WHERE kind=? AND status='pending' AND variant IN ({})".format(
        ",".join("?" * len(MID))), (KIND, *sorted(MID))).fetchall()})
    long_rows = conn.execute("SELECT id, notes, variant FROM ticket WHERE kind=? AND status='pending' AND variant NOT IN ({})".format(
        ",".join("?" * len(DAILY))), (KIND, *sorted(DAILY))).fetchall()
    is_extra = lambda n: bool(json.loads(n or "{}").get("extra"))  # noqa: E731
    is_test = lambda n: bool(json.loads(n or "{}").get("test"))  # noqa: E731
    long_active = [(r[0], r[2]) for r in long_rows if not is_extra(r[1]) and not is_test(r[1])]
    extra_active = [(r[0], r[2]) for r in long_rows if is_extra(r[1])]
    test_active = [(r[0], r[2]) for r in long_rows if is_test(r[1])]
    need_short = max(0, SHORT_PER_DAY - len(short_today))
    need_mid = max(0, MID_PER_DAY - len(mid_today))
    have_main = [v for _, v in long_active]
    have_extra = [v for _, v in extra_active]
    have_test = [v for _, v in test_active]
    plan_long: List[Tuple[str, str]] = [(v, "") for v, n in LONG_COMP.items() for _ in range(max(0, n - have_main.count(v)))]
    plan_long += [(v, "extra") for v, n in EXTRA_COMP.items() for _ in range(max(0, n - have_extra.count(v)))]
    plan_long += [(v, "test") for v, n in TEST_COMP.items() for _ in range(max(0, n - have_test.count(v)))]
    room = max(0, BIG_MAX - sum(v in BIG for v in have_main + have_extra + have_test))
    for item in [x for x in plan_long if x[0] in BIG][room:]:
        plan_long.remove(item)
    need_long = len(plan_long)
    r43_today = conn.execute("SELECT COUNT(*) FROM ticket WHERE kind=? AND variant=? AND day=? AND status!='replaced'",
                             (KIND, R43_VARIANT, today.isoformat())).fetchone()[0]
    need_r43 = max(0, R43_PER_DAY - r43_today) if R43_ON else 0
    if not need_short and not need_mid and not need_long and not need_r43:
        return {"skipped_existing": len(short_today) + len(mid_today) + len(long_active) + len(extra_active)}
    if pool is None and REC_ONLY:
        try:  # o dată pe zi: caută piețe noi (probă → activă), vezi discovery.py
            from betpredict.builder.discovery import update_daily

            ch = update_daily(conn, now)
            if ch and any(ch.values()):
                print(f"piețe noi: {ch}")
        except Exception as exc:  # noqa: BLE001 — scanarea nu oprește biletele
            _soft("piețe noi", exc)
        pool = load_recommended(conn, now)
    if pool is None:
        from betpredict.builder.pool import load_pool

        pool = load_pool(conn, today, now) + load_pool(conn, today + timedelta(days=1), now)
    pool = [c for c in pool if robot_ok(c)]
    # biletele de ~10: doar meciurile zilei (ora României), ca să se încheie azi (piramidă cu reinvestire în 2 pași)
    from betpredict.timeutil import ro_day_bounds_utc

    day_start, day_end = ro_day_bounds_utc(today)
    # fără meciurile de noapte (00–10 ora României): biletul zilei se joacă ziua, nu se pierde cât dormi
    from_utc = canon_utc((datetime.fromisoformat(day_start.replace("Z", "+00:00")) + timedelta(hours=SHORT_FROM_HOUR_RO)).isoformat())
    cands_by = {"short": candidates([c for c in pool if getattr(c, "grade", None) != LEAGUE_GRADE and (c.kickoff_utc or "") >= from_utc
                                     and c.odds <= SHORT_MAX_ODDS and (c.market != "bb" or not is_intl(c)) and c.selection not in SHORT_EXCLUDE
                                     and not (c.selection == "H1U15" and c.odds < H1U15_MIN_ODDS)],
                                    now, until_utc=day_end, per_match=False),
                "mid": candidates([c for c in pool if LONG_MIN_ODDS <= c.odds <= LONG_MAX_ODDS and day_hours_ok(c)
                                   and long_ok(c) and (c.market != "bb" or not is_intl(c))
                                   and not (c.selection == "H1U15" and c.odds < H1U15_MIN_ODDS)],
                                  now, MID_HORIZON_H),
                "long": candidates([c for c in pool if LONG_MIN_ODDS <= c.odds <= LONG_MAX_ODDS and day_hours_ok(c)
                                    and long_ok(c)
                                    and (c.market != "bb" or not is_intl(c))],
                                   now, LONG_HORIZON_H)}
    # 22.11: „0.5 goluri + 7.5 cornere” intră și pe biletele lungi (doar cluburi, ziua): arhivă +6.7% (354), Superbet 30 de zile
    # +7.7% la cluburi (113), pe biletele de cornere 75% intrate (+9.7%, 87) — trei eșantioane separate pe plus
    # meciurile de pe biletele încă în joc nu se repetă pe cele noi
    u_s, s_s = _ticket_matches(conn, short_today)
    u_m, s_m = _ticket_matches(conn, mid_live)
    u_l, s_l = _ticket_matches(conn, [t for t, _ in long_active])
    u_x, s_x = _ticket_matches(conn, [t for t, _ in extra_active])
    u_t, s_t = _ticket_matches(conn, [t for t, _ in test_active])
    used_by = {"short": u_s, "mid": u_m, "long": u_l, "extra": u_x, "test": u_t}
    sets_by: Dict[str, List[set]] = {"short": s_s, "mid": s_m, "long": s_l, "extra": s_x, "test": s_t}
    free = len({c.match_id for c in cands_by["long"]} - set(u_l))
    plan: List[Tuple[str, str]] = [("s10", "")] * need_short + [("s50", "")] * need_mid + plan_long
    spec = {v: (t, rng) for v, t, _, rng in TIERS}
    cap, cap10 = match_cap.load(conn, today), match_cap.load(conn, today, small=True)  # cele de ~10 au limita lor
    seen = match_cap.everywhere(conn, today)
    # întâi biletele de azi, apoi setul principal, apoi variantele în plus; în fiecare, cele mai grele întâi
    # (biletul de 10.000 are nevoie de selecțiile cu cotă mai mare, cel de 100 se face din orice)
    plan.sort(key=lambda x: (x[0] not in SHORT, x[0] not in MID, {"": 0, "extra": 1, "test": 2}[x[1]], -spec[x[0]][0] if x[0] not in DAILY else 0))
    made: List[Dict[str, Any]] = []
    created = repo.now_iso()
    from betpredict.builder import best_price as BP

    mid_end, priced = canon_utc((now + timedelta(hours=MID_HORIZON_H)).isoformat()), None
    if given_pool is None and any(not b for _, b in plan):
        try:
            priced = BP.pool(conn, now, LONG_HORIZON_H, corners=False)
        except Exception as exc:  # noqa: BLE001 — fără prețuri rămân regulile vechi
            _soft("cel mai bun preț", exc)
    with conn:
        for i, (variant, bucket) in enumerate(plan):
            target, rng = spec[variant]
            fam = "short" if variant in SHORT else "mid" if variant in MID else "long"
            used, made_sets = used_by[bucket or fam], sets_by[bucket or fam]
            legs = None
            # limita pe meci (match_cap): cele de test nu iau ultimul loc liber
            free_c = (cap10 if fam == "short" else cap).keep(cands_by[fam], reserve=1 if bucket == "test" else 0)
            # biletul de ~10: întâi doar din piețele de nivel A, apoi din toate
            # biletele lungi: întâi cât mai aproape de țintă (LONG_SPANS), apoi cu fereastra mai largă
            # în fiecare pas, întâi meciurile care nu sunt deja pe alte bilete în joc (match_cap.fresh_first)
            if not bucket and priced is not None:  # 2.01.2027: cel mai bine plătit pariu al fiecărui meci (best_price); regulile vechi doar dacă nu ajung meciurile
                rows = [x for x in (cap10 if fam == "short" else cap).keep(priced) if x["match_id"] not in used
                        and (fam == "long" or x["kickoff"] <= (day_end if fam == "short" else mid_end)) and (fam != "short" or x["kickoff"] >= from_utc)]
                got = match_cap.pick_fresh(rows, seen, lambda x: x["match_id"], lambda part: BP.choose(part, target), BP.value)
                legs = [_priced(x) for x in got] if got else None
            tries = [] if legs else [(cs, sp, lcap, scap) for rows in match_cap.fresh_first(free_c, seen, lambda c: c.match_id)
                     for cs in ([tier_a(rows), rows] if fam == "short" else [rows])
                     for sp in ((SPAN,) if fam == "short" else MID_SPANS if fam == "mid" else LONG_SPANS)
                     for lcap, scap in (DIVERSITY_SHORT if fam == "short" else DIVERSITY_LONG) if cs]
            # întâi cât mai variat (ligi diferite, ore diferite), apoi, în zilele cu puține meciuri, cu limite mai largi;
            # din câteva porniri diferite în listă, biletul cu cea mai mare șansă onestă care trece pragul de EV (nu primul găsit)
            for cands, sp, lcap, scap in tries:
                best_p = -1.0
                for k in range(6):
                    st = (k * max(1, len(cands) // 6) + i) % max(1, len(cands))
                    cand_legs = build_one(cands, target, rng, st, used, made_sets, sp, lcap, INTL_CAP[fam], SHORT_SEL_CAP if fam == "short" else None, scap,
                                          CUP_CAP[fam])
                    if not cand_legs:
                        continue
                    total = math.prod(c.odds for c in cand_legs)
                    # Poarta folosește p_honest, NU shown_p (decis 11.12 pe date): pe biletele de ~10 de la 24.11 au intrat 7 din 55
                    # față de 3,26 așteptate cu shown_p (×0,95 pe fiecare selecție se compune: 0,95^8 = 0,66; selecțiile din aceeași
                    # seară sunt și corelate). Cu poarta pe shown_p ar fi trecut 7 bilete de ~10 din 58. Pragul e un filtru relativ
                    # (ce structură de bilet alegem), nu o promisiune de EV; EV-ul afișat rămâne cel prudent, din shown_p.
                    p_t = math.prod(min(0.99, c.p_honest) for c in cand_legs)
                    if p_t * (total + (total - 1) * superbonus(cand_legs)) - 1 >= MIN_TICKET_EV and p_t > best_p:
                        legs, best_p = cand_legs, p_t
                if legs:
                    break
            if not legs:
                continue
            for c in legs:
                used[c.match_id] = used.get(c.match_id, 0) + 1
            made_sets.append({c.match_id for c in legs})
            if not bucket:
                seen.update({c.match_id for c in legs})
            cap.add(c.match_id for c in legs)
            if fam == "short":
                cap10.add(c.match_id for c in legs)
            made.append({"variant": variant, "extra": bucket == "extra", "test": bucket == "test",
                         **_insert(conn, variant, target, legs, today, created, bucket == "extra", bucket == "test")})
    if need_r43:
        # R4-3 se construiește din bazinul de predicții al zilei (piețele lui nu sunt în bazinul recomandat)
        if given_pool is not None:
            pred_pool = given_pool
        else:
            from betpredict.builder.pool import load_pool

            pred_pool = load_pool(conn, today, now)
        with conn:
            made += build_r43(conn, today, now, pred_pool)
    short_now = len(short_today) + sum(1 for m in made if m["variant"] in SHORT)
    try:
        repo.set_state(conn, f"super.short.{today.isoformat()}", json.dumps(
            {"made": short_now, "matches": len({c.match_id for c in cands_by["short"]}), "at": start}))
    except sqlite3.Error:
        pass
    return {"pool": len(cands_by["long"]), "tickets": len(made), "made": made,
            "short_today": len(short_today) + sum(1 for m in made if m["variant"] in SHORT),
            "mid_today": len(mid_today) + sum(1 for m in made if m["variant"] in MID),
            "long_active": len(long_active) + sum(1 for m in made if m["variant"] not in DAILY and not m["extra"] and not m["test"]),
            "extra_active": len(extra_active) + sum(1 for m in made if m["extra"]),
            "test_active": len(test_active) + sum(1 for m in made if m["test"]),
            "r43_today": r43_today + sum(1 for m in made if m["variant"] == R43_VARIANT), "long_free_matches": free}


REGEN_KEY = "super.regen.1012"


def regen_big(conn: sqlite3.Connection, kind: str, start: str, daily: set) -> int:
    """Biletele mari în joc (nu ale zilei) la care niciun meci n-a început trec în „replaced”; vin altele la aceeași rulare."""
    n = 0
    for (tid, variant) in conn.execute("SELECT id, variant FROM ticket WHERE kind=? AND status='pending'", (kind,)).fetchall():
        if variant in daily:
            continue
        first = conn.execute("SELECT MIN(m.kickoff_utc) FROM ticket_leg l JOIN match m ON m.id=l.match_id WHERE l.ticket_id=?", (tid,)).fetchone()[0]
        if first and first > start:
            conn.execute("UPDATE ticket SET status='replaced' WHERE id=?", (tid,))
            n += 1
    return n


def _priced(x: Dict[str, Any]):
    """Un pariu din ``best_price`` ca selecție a Robotului."""
    from betpredict.builder.best_price import native, why
    from betpredict.builder.pool import Cand

    market, line, sel = native(x["market"], x["outcome"]) or ("sb", 0.0, x["key"])
    c = Cand(prediction_id=0, match_id=x["match_id"], league_id=x["league_id"], league=x["league"], kickoff_utc=x["kickoff"], home=x["home"], away=x["away"],
             market=market, line=line, selection=sel, odds=x["odds"], p=x["p"], ev=x["q"] - 1, grade="B", confidence=0, p_market=x["p"], odds_source="superbet")
    c.extra.update({"fair_q": x["q"], "fair_why": why(x)})
    return c


def leg_p(c) -> float:
    """Șansa arătată: la selecțiile din ``best_price`` cea din prețul corect, la celelalte cea prudentă."""
    q = (getattr(c, "extra", None) or {}).get("fair_q")
    return q / c.odds if q else shown_p(c.p_honest)


def superbonus(legs: Sequence) -> float:
    from betpredict.builder.calea100 import bonus_on

    return round(bonus_on([c.odds for c in legs], [str(getattr(c, "market", "")).startswith("boost") for c in legs]), 4)


SEG_RO = {"club_day": "cluburi, ziua", "club_night": "cluburi, noaptea", "intl_day": "internaționale, ziua",
          "intl_night": "internaționale, noaptea"}


def _pct(x: float) -> str:
    return f"{x * 100:.1f}".replace(".", ",") + "%"


def leg_reasons(c) -> List[str]:
    """De ce e selecția pe bilet, în română: șansa onestă față de cotă, marja Superbet la meci față de media pieței și
    cât a intrat piața la cotele de închidere, pe segmentul meciului."""
    ex = getattr(c, "extra", None) or {}
    if ex.get("fair_why"):
        return [ex["fair_why"]]
    p = shown_p(c.p_honest)
    out = [f"Cota {c.odds:.2f}: șansă estimată {p:.0%} (cota cu marjă spune {1 / c.odds:.0%}); "
           + ("aproape de prețul corect." if c.ev_honest >= -0.01 else f"marja casei rămâne ~{-c.ev_honest:.0%} pe selecție.")]
    bits = []
    o, t = ex.get("ovr"), ex.get("ovr_typ")
    if o and t:
        gap = (o - t) / t
        bits.append(f"marja Superbet aici {_pct(o - 1)} (media pieței {_pct(t - 1)}"
                    + ("; mai ieftină decât de obicei)" if gap < -0.005 else "; mai scumpă decât de obicei)" if gap > 0.005 else ")"))
    if ex.get("why") == "pinnacle":
        bits.append("Superbet plătește cel puțin prețul corect Pinnacle")
    elif getattr(c, "grade", None) == LEAGUE_GRADE:
        why = next((v[5] for (lg, oc), v in LEAGUE_REC.items() if lg == c.league_id and OUT_1X2.get(oc) == c.selection), "")
        if why:
            bits.append(why)
    if is_corner_2nd(c):
        bits.append("ligă secundă: aici cornerele au ieșit mai des decât spunea cota Superbet")
    n = ex.get("cal_n")
    if n and n[0]:
        bits.append(f"ultimele {ex.get('cal_days', CAL_DAYS)} de zile ({SEG_RO.get(ex.get('seg'), '')}): {n[1]} din {n[0]} intrate la închidere")
    elif ex.get("seg"):
        bits.append(f"încă puține rezultate pe {SEG_RO.get(ex.get('seg'), 'segment')}: șansa stă aproape de cotă")
    if bits:
        out.append(bits[0][:1].upper() + "; ".join(bits)[1:] + ".")
    if ex.get("sa"):
        out.append("SuperAvantaj: pe Superbet pariul câștigă și dacă echipa conduce oricând cu 2 goluri (chiar dacă nu mai câștigă meciul).")
    return out


def _mc(legs: Sequence, bonus: float) -> Dict[str, Any]:
    """Șansa Monte Carlo, doar afișată (p_ticket rămâne produsul folosit la alegere)."""
    from betpredict.builder.optimizer import mc_display
    try:
        return mc_display([leg_p(c) for c in legs], [c.odds for c in legs],
                          [getattr(c, "league_id", None) for c in legs], [c.kickoff_utc for c in legs], bonus)
    except Exception:  # afișarea nu are voie să oprească biletele
        return {}


def _insert(conn: sqlite3.Connection, variant: str, target: float, legs: Sequence, day: date, created: str,
            extra: bool = False, test: bool = False, label: Optional[str] = None,
            variant_note: Optional[str] = None, reasons: Optional[List[str]] = None) -> Dict[str, Any]:
    total = math.prod(c.odds for c in legs)
    p = math.prod(leg_p(c) for c in legs)
    over = sum(1 for c in legs if c.ev_honest > 0)
    bonus = superbonus(legs)
    ev = p * (total + (total - 1) * bonus) - 1
    by_price = all((getattr(c, "extra", None) or {}).get("fair_q") for c in legs)
    if by_price and reasons is None:
        reasons = [f"La fiecare meci e luat pariul pe goluri cel mai bine plătit de Superbet față de prețul corect al pieței. {len(legs)} meciuri, toate de la cota 1,42 în sus, ca să prindă SuperBonus.",
                   f"Șansa biletului: ~1 la {max(1, round(1 / p)):,}".replace(",", ".") + f". Din 100 de lei se întorc în medie cam {(1 + ev) * 100:.0f}, cu tot cu SuperBonus."]
    stil = sum(1 for c in legs if c.market == "ss" and c.selection in STIL_ROI and c.selection not in {v[1] for v in REC.values()})
    leagues = len({c.league_id if c.league_id is not None else f"m{c.match_id}" for c in legs})
    cheap = sum(1 for c in legs if ovr_gap(c) < -0.005)
    notes = {"label": label or (f"Test {int(target):,}+".replace(",", ".") if test else f"Robot {int(target):,}+".replace(",", ".")), "super": True, "paper": True, "risk_acknowledged": True,
             **({"extra": True} if extra else {}), **({"test": True} if test else {}),
             **({"variant": variant_note} if variant_note else {}),
             "rules": RULES_V, **({"rule": "price"} if by_price else {}), "superbonus": bonus, "payout_bonus": round(total + (total - 1) * bonus, 2),
             **_mc(legs, bonus),
             "leg_p": {f"{c.match_id}|{c.selection}": round(leg_p(c), 4) for c in legs},
             "leg_reasons": [{"m": c.match_id, "s": c.selection, "r": leg_reasons(c)} for c in legs],
             "reasons": [f"{len(legs)} selecții din piețele recomandate, din {leagues} ligi, " + ("din meciurile de azi (10–24)" if variant in SHORT else f"din meciurile următoarelor {MID_HORIZON_H} de ore, altele decât pe celelalte bilete de ~50" if variant in MID else f"din meciurile următoarelor {LONG_HORIZON_H // 24} zile")
                         + (f"; {stil} din piețele Stil care au ieșit pe plus." if stil else ".")
                         + (f" La {cheap} dintre ele marja Superbet pe meci e sub media pieței." if cheap else ""),
                         "Șansa fiecărei selecții vine din cât au intrat de fapt piețele la cotele de închidere Superbet "
                         f"(ultimele {CAL_DAYS} de zile, cluburi/internaționale, zi/noapte), micșorată spre cotă când sunt puține rezultate.",
                         f"{over} din {len(legs)} selecții sunt estimate peste prețul corect. SuperBonus Superbet: +{bonus:.0%} din profit "
                         f"(câștig la 1 leu: {total + (total - 1) * bonus:,.0f} în loc de {total:,.0f}).".replace(",", "."),
                         f"Șansa onestă a biletului: ~1 la {max(1, round(1 / p)):,}".replace(",", ".") + f" · cotă {total:,.0f}".replace(",", ".")
                         + f" · valoare așteptată cu bonus {ev:+.0%}. Miză mică (~2 lei); se urmărește câte bilete ies din multe."] if reasons is None else reasons}
    cur = conn.execute(
        """INSERT INTO ticket (kind, variant, created_by, target_odds, total_odds, p_ticket, ev, stake, status, created_at, notes, day)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (KIND, variant, "robot", target, round(total, 2), round(p, 8), round(p * (total + (total - 1) * bonus) - 1, 4), STAKE_U, "pending", created,
         json.dumps(notes, ensure_ascii=False), day.isoformat()))
    tid = cur.lastrowid
    for c in sorted(legs, key=lambda c: c.kickoff_utc):
        pid = c.prediction_id if c.prediction_id and c.prediction_id > 0 else None
        conn.execute("INSERT INTO ticket_leg (ticket_id, prediction_id, match_id, market, selection, odds, odds_source) VALUES (?,?,?,?,?,?,?)",
                     (tid, pid, c.match_id, "bb" if c.market == "bb" else f"{c.market}|{(c.line or 0):g}", c.selection, c.odds, c.odds_source))
    return {"legs": len(legs), "odds": round(total, 2), "p": p, "bonus": bonus, "ev": round(p * (total + (total - 1) * bonus) - 1, 4)}


def r43_ok(c) -> bool:
    """Selecție pentru varianta R4-3: doar piețele măsurate cel mai bine (analiza din 14.12), în banda 1,25–1,80."""
    if not (R43_BAND[0] <= c.odds <= R43_BAND[1]):
        return False
    if c.market == "double_chance":
        return c.selection == "1X"
    if c.market == "draw_no_bet":
        return c.selection == "HOME"
    if c.market == "over_under":
        return c.selection == "UNDER" and (c.line or 0) in (3.5, 4.5)
    return False


def build_r43(conn: sqlite3.Connection, today: date, now: datetime, pool: Sequence) -> List[Dict[str, Any]]:
    """Biletele R4-3 ale zilei: 3 selecții după probabilitatea calibrată (c.p), una pe meci, cel mult 2 din aceeași
    ligă pe bilet, meciuri disjuncte între biletele zilei, cel mult R43_PER_DAY pe zi. Doar meciurile zilei
    (ora României), ca în replay-ul care a măsurat regula."""
    from betpredict.timeutil import ro_day_bounds_utc

    _, day_end = ro_day_bounds_utc(today)
    soon = canon_utc((now + timedelta(minutes=10)).isoformat())
    existing = conn.execute("SELECT id FROM ticket WHERE kind=? AND variant=? AND day=? AND status!='replaced'",
                            (KIND, R43_VARIANT, today.isoformat())).fetchall()
    need = R43_PER_DAY - len(existing)
    if need <= 0:
        return []
    used = {r[0] for r in conn.execute(
        "SELECT l.match_id FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id "
        "WHERE t.kind=? AND t.variant=? AND t.day=? AND t.status!='replaced'",
        (KIND, R43_VARIANT, today.isoformat()))}
    cands = sorted((c for c in pool if r43_ok(c) and soon < (c.kickoff_utc or "") <= day_end and c.match_id not in used),
                   key=lambda c: (-c.p, c.kickoff_utc or "", c.match_id))
    made: List[Dict[str, Any]] = []
    created = repo.now_iso()
    legs: List = []
    leagues: Dict[Any, int] = {}

    def flush() -> None:
        if len(legs) == R43_LEGS:
            total = math.prod(c.odds for c in legs)
            made.append({"variant": R43_VARIANT, "extra": False, "test": True,
                         **_insert(conn, R43_VARIANT, round(total, 2), list(legs), today, created, test=True,
                                   label="Test R4-3", variant_note=R43_NOTE,
                                   reasons=["Variantă de test R4-3: 3 selecții din piețele măsurate cel mai bine în analiza din 14.12 "
                                            "(șansă dublă 1X, pariul fără egal pe gazdă, Sub 3,5/4,5), cote 1,25–1,80, alese după "
                                            "probabilitatea calibrată a modelului, nu după EV.",
                                            "Replay pe 24.11–11.12: ~49% intrate, ROI +7% — cifre in-sample; citirea se face după "
                                            "100 de bilete decontate, fără schimbări de regulă între timp."])})
            for c in legs:
                used.add(c.match_id)
        legs.clear()
        leagues.clear()

    for c in cands:
        if len(made) >= need:
            break
        if c.match_id in used or any(x.match_id == c.match_id for x in legs):
            continue
        lg = c.league_id if c.league_id is not None else f"m{c.match_id}"
        if leagues.get(lg, 0) >= R43_PER_LEAGUE:
            continue
        legs.append(c)
        leagues[lg] = leagues.get(lg, 0) + 1
        if len(legs) == R43_LEGS:
            flush()
    return made


def stats_doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Urmărirea biletelor Robotului de la noul început: pe țintă și total — jucate, câștigate, în joc, ROI la miză egală
    (plata cu SuperBonus), cel mai bun câștig, selecții intrate și ultimele rezultate."""
    now = now or datetime.now(timezone.utc)
    since = TICKETS_RESET_AT if canon_utc(now.isoformat()) >= TICKETS_RESET_AT else ""
    rows = conn.execute("SELECT id, variant, status, total_odds, p_ticket, notes, day FROM ticket WHERE kind=? AND status!='replaced' "
                        "AND created_at>=? ORDER BY created_at", (KIND, since)).fetchall()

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

    xtra = lambda r: bool(json.loads(r[5] or "{}").get("extra"))  # noqa: E731
    ttest = lambda r: bool(json.loads(r[5] or "{}").get("test"))  # noqa: E731
    test_rows = [r for r in rows if ttest(r)]
    rows = [r for r in rows if not ttest(r)]  # subcategoria Test are urmărirea ei, separată de cifrele principale
    vnote = lambda r: json.loads(r[5] or "{}").get("variant")  # noqa: E731
    r43_rows = [r for r in test_rows if vnote(r) == R43_NOTE]
    test_rows = [r for r in test_rows if vnote(r) != R43_NOTE]  # R4-3 are urmărirea lui, separată de Test-ul 100+
    extra_rows = [r for r in rows if xtra(r)]
    rows = [r for r in rows if not xtra(r)]  # variantele în plus au urmărirea lor („extra”)
    tiers = [{"variant": v, "target": t, **agg([r for r in rows if r[1] == v])} for v, t, *_ in TIERS]
    short = [r for r in rows if r[1] in SHORT]
    mid = [r for r in rows if r[1] in MID]
    long_ = [r for r in rows if r[1] not in DAILY]
    test_ids = [r[0] for r in test_rows]
    excl = f" AND t.id NOT IN ({','.join('?' * len(test_ids))})" if test_ids else ""
    legs = conn.execute(f"""SELECT SUM(l.result IN ('won','half_won')), SUM(l.result IN ('won','lost','half_won','half_lost')) FROM ticket_leg l JOIN ticket t ON t.id=l.ticket_id
                           WHERE t.kind=? AND t.status!='replaced' AND t.created_at>=?{excl}""", (KIND, since, *test_ids)).fetchone()
    last = [{"variant": r[1], "status": r[2], "odds": round(r[3] or 0, 2), "day": r[6]} for r in rows if r[2] in ("won", "lost")][-12:]
    from betpredict.timeutil import ro_today

    try:
        today_short = json.loads(repo.get_state(conn, f"super.short.{ro_today(now).isoformat()}") or "null")
    except (sqlite3.Error, ValueError):
        today_short = None
    return {"generated_at": canon_utc(now.isoformat()), "since": since or None, "tiers": tiers, "today_short": today_short,
            "short": agg(short), "mid": agg(mid), "long": agg(long_), "all": agg(rows),
            "leg_hit": round(legs[0] / legs[1], 4) if legs and legs[1] else None, "legs": (legs[1] or 0) if legs else 0, "last": last,
            "near": near_miss(conn, KIND, since), "extra": agg(extra_rows),
            "test": agg(test_rows), "test_r43": agg(r43_rows), "test_near": near_miss(conn, KIND, since, test=True),
            "comp": LONG_COMP}


def near_miss(conn: sqlite3.Connection, kind: str, since: str, test: bool = False) -> Dict[str, Any]:
    """Biletele pierdute la limită (de la noul început): câte au căzut la o singură selecție / la două și pe ce piață
    a căzut selecția unică. Arată ce „strică” biletele aproape câștigate.

    Doar biletele ÎNCHEIATE complet intră aici (toate selecțiile decontate): un bilet marcat pierdut la prima
    selecție picată, dar cu selecții încă neîncepute, nu e „pierdut la limită” — numărul de selecții picate mai
    poate crește. Selecție picată = 'lost' sau 'half_lost' (jumătatea pierdută la asiatice pică biletul la fel);
    selecție intrată = 'won' sau 'half_won'; 'void' nu intră nici la picate, nici la intrate."""
    rows = conn.execute("""SELECT t.id, l.market, l.selection, l.result, t.variant, t.total_odds, COALESCE(t.settled_at, t.created_at), t.notes
                           FROM ticket t JOIN ticket_leg l ON l.ticket_id=t.id
                           WHERE t.kind=? AND t.status='lost' AND t.created_at>=?""", (kind, since)).fetchall()
    per: Dict[int, List[Tuple[str, str, Optional[str]]]] = {}
    meta: Dict[int, Tuple[Any, Any, str]] = {}
    for tid, mk, sel, res, var, odds, at, notes in rows:
        try:
            ndoc = json.loads(notes or "{}")
        except ValueError:
            ndoc = {}
        is_test = bool(ndoc.get("test"))
        if is_test != test:
            continue  # subcategoria Test are numărătoarea ei; restul biletelor nu o amestecă
        if test and ndoc.get("variant") == R43_NOTE:
            continue  # R4-3 (3 selecții) nu intră la „pierdute la limită” ale Test-ului 100+: altă structură, altă citire
        per.setdefault(tid, []).append((mk or "", sel or "", res))
        meta[tid] = (var, odds, at or "")
    one = two = 0
    decided = 0
    by: Dict[str, int] = {}
    near: List[Dict[str, Any]] = []
    for tid, legs in per.items():
        if any(x[2] is None for x in legs):
            continue  # bilet încă în joc: selecțiile neîncepute nu sunt nici intrate, nici picate
        decided += 1
        lost = [x for x in legs if x[2] in ("lost", "half_lost")]
        won = sum(1 for x in legs if x[2] in ("won", "half_won"))
        if len(lost) == 1:
            one += 1
            lab = leg_market_label(*lost[0][:2])
            by[lab] = by.get(lab, 0) + 1
        elif len(lost) == 2:
            two += 1
        if 1 <= len(lost) <= 2:
            var, odds, at = meta[tid]
            near.append({"id": tid, "variant": var, "odds": round(float(odds), 2) if odds else None, "day": at[:10],
                         "missed": len(lost), "legs": won + len(lost), "won": won,
                         "by": [leg_market_label(*x[:2]) for x in lost]})
    near.sort(key=lambda x: (x["day"], x["id"]), reverse=True)
    return {"lost": decided, "one": one, "two": two,
            "by_market": [{"label": k, "n": v} for k, v in sorted(by.items(), key=lambda kv: -kv[1])][:6],
            "tickets": near[:60]}


def leg_market_label(market: str, selection: str) -> str:
    """Eticheta scurtă a pieței unei selecții de pe bilet (pentru statistici)."""
    if market == "bb" or "cornere" in selection.lower():
        m = re.search(r"peste (\d)[.,]5 goluri; peste (\d+)[.,]5 cornere", selection.lower())
        return f"{m.group(1)}.5 goluri + {m.group(2)}.5 cornere" if m else "combinație Bet Builder"
    return SEL_LABEL.get(selection, selection[:30] or market)


SEL_LABEL = {"H2G12": "Repriza 2: 1–2 goluri", "OVER": "Peste 1.5 goluri", "H2G13": "Repriza 2: 1–3 goluri", "H1U15": "Repriza 1: sub 1.5 goluri", "YES": "Ambele marchează (GG)",
             "HOME": "1 · câștigă gazda", "AWAY": "2 · câștigă oaspeții", "DRAW": "X · egal"}
SEL_WHY = {"H2G12": "Repriza 2: 1–2 goluri la 1.45–1.65: Superbet +6.6% (119 selecții), pe plus în ambele părți ale perioadei.",
           "OVER": "Peste 1.5 goluri la 1.30–1.50: +5% în istoricul Robotului (127 selecții, 78% intrate).",
           "H2G13": "Superbet: +5% în octombrie (459 selecții), R2 peste 0.5 +3% în istoricul Robotului.",
           "H1U15": "Superbet, cote 1.45–1.65: +2.6% (182 selecții). De urmărit: puține zile.",
           "YES": "GG: la 1.85–2.10 arhivă +20% / +2% și Superbet +1.6% (185); la 1.50–1.80 Robot +2.5% (125).",
           "HOME": "Gazdă favorită 1.35–1.45: aproape de prețul corect în arhivă (+0.1% / +0.5% pe 48.800 de meciuri).",
           "AWAY": "Oaspete favorit 1.35–1.60: arhivă +1.9% (2020–24) și +2.5% (2024–26).",
           "COMBO": "Peste 0.5 goluri + peste 7.5 cornere la 1.40–1.60: arhivă +6.7% (354), cam la prețul corect acum."}


def _ss_label(key: str) -> str:
    if key.startswith("SB:"):
        from betpredict.builder.market_settle import label as sb_label

        return sb_label(key)
    try:
        from betpredict.experimental.supersocial import label

        return label(key)
    except Exception:  # noqa: BLE001
        return key


def recommended_doc(conn: sqlite3.Connection, now: Optional[datetime] = None) -> Dict[str, Any]:
    """Selecțiile recomandate (cele din care Robotul face biletele), pe următoarele zile, cu motivul din istoric."""
    from betpredict.timeutil import ro_date_of as ro_day

    now = now or datetime.now(timezone.utc)
    from betpredict.builder.rec_monitor import COMBO, market_stats

    live = market_stats(conn, REC, (1.40, 1.60), now)
    key_of = {v[1]: k for k, v in REC.items()}
    rows = []
    league_why = {(lg, OUT_1X2[oc]): v[5] for (lg, oc), v in LEAGUE_REC.items()}
    soon = canon_utc((now + timedelta(minutes=5)).isoformat())
    for c in load_recommended(conn, now):
        if (c.kickoff_utc or "") <= soon or not leg_ok(c):
            continue
        combo = c.market == "bb"
        if c.grade == LEAGUE_GRADE:
            why, kind = league_why.get((c.league_id, c.selection), "Tipar pe ligă din arhivă."), "liga"
        elif c.grade == "P":
            why, kind = "Superbet plătește cel puțin prețul corect Pinnacle pentru acest meci.", "pinnacle"
        else:
            why, kind = SEL_WHY.get("COMBO" if combo else c.selection, ""), "tipar"
            if c.selection in DISC_KEYS:
                why, kind = "Piață găsită de Robot: pe plus în ultimele 60 de zile și confirmată în probă pe meciuri noi.", "nou"
            st = live.get(COMBO if combo else key_of.get(c.selection))
            if st and st["n"] >= 30:
                why += f" Ultimele {st['days']} de zile pe Superbet: {st['roi']:+.0%} pe {st['n']} selecții."
        rows.append({"match_id": c.match_id, "kickoff_utc": c.kickoff_utc, "day": ro_day(c.kickoff_utc).isoformat() if ro_day(c.kickoff_utc) else None,
                     "home": c.home, "away": c.away, "league": c.league,
                     "label": "Peste 0.5 goluri + peste 7.5 cornere" if combo else SEL_LABEL.get(c.selection) or _ss_label(c.selection),
                     "odds": round(c.odds, 2), "p": round(shown_p(c.p_honest), 4), "bonus_ok": c.odds >= BONUS_MIN, "kind": kind, "why": why,
                     # piața internă, ca generatorul manual să facă bilete care se decontează (ss / 1x2 / over_under / btts)
                     "market": c.market, "sel": c.selection, "line": c.line or None,
                     "intl": is_intl(c), "night": not day_hours_ok(c)})
    rows.sort(key=lambda r: (r["kickoff_utc"], -r["p"]))
    ids = {r["match_id"] for r in rows}  # siglele echipelor în aplicație
    team = {m[0]: (m[1], m[2]) for m in conn.execute(f"SELECT id, home_id, away_id FROM match WHERE id IN ({','.join('?' * len(ids))})", tuple(ids))} if ids else {}
    for r in rows:
        r["home_id"], r["away_id"] = team.get(r["match_id"], (None, None))
    markets = [{"label": "Peste 0.5 goluri + peste 7.5 cornere" if k == COMBO else SEL_LABEL.get(REC[k][1], k[1]), **v}
               for k, v in live.items()]
    try:
        from betpredict.builder.discovery import doc as disc_doc

        discovered = disc_doc(conn)
    except Exception:  # noqa: BLE001
        discovered = []
    return {"generated_at": canon_utc(now.isoformat()), "count": len(rows), "rows": rows, "markets": markets, "discovery": discovered,
            "note": "Selecțiile din care Robotul face biletele: piețe care au ieșit aproape de prețul corect sau peste, în istoric. "
                    "Nu sunt sigure una câte una; pe biletele lungi, SuperBonusul (de la 1.40) face diferența."}
